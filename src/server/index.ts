/**
 * ============================================================================
 *  API server.
 * ============================================================================
 *
 *  Thin by design. All it does is: figure out who is asking, unwrap the
 *  request, and hand off to applyBatch (writes) or the loaders (reads). Any
 *  logic that lives here instead of in apply.ts/reads.ts is a bug waiting to
 *  happen, because the offline path will never run it.
 */

import { serve } from '@hono/node-server';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { bodyLimit } from 'hono/body-limit';
import pg from 'pg';
import { DESTRUCTIVE_MUTATIONS, Mutation, MutationRequest } from '../contract/mutations.js';
import { captureFor, MAX_CAPTURE_ROWS } from './capture.js';
import { StreamEvent, toMutationEvent } from '../contract/events.js';
import { applyBatch, compareTargetOfBacklink, MutationError, type Actor } from './apply.js';
import type { Context } from 'hono';
import {
  AUTH_DISABLED, accountBlockedFor, addressAttempt, authenticate, authenticateHelper, clientAddr, createHelperToken,
  createSession, crossOrigin, destroySession, hashPassword, LoginBusy, loginBlockedFor, noteAccountFailure, noteAccountSuccess,
  noteLoginFailure, noteLoginSuccess, passwordProblem, verifyPassword, type AuthUser, type Helper,
} from './auth.js';
import {
  INCOMING_DAYS, INCOMING_MAX_ITEMS, IncomingItem, IncomingProgressUpdate, IncomingRow, type HelperRow, type IncomingEvent,
} from '../contract/incoming.js';
import { migrationGate } from './migrations.js';
import { failureOf } from './failures.js';
import { parseScope } from '../contract/scope.js';
import { appVersion, serveFrontend } from './web.js';
import { AudioLayout, diffLayouts } from '../contract/shapes.js';
import { compareOf, compareRecords } from '../contract/compare.js';
import type { z } from 'zod';
import { AssetError, findAsset, openAsset, storeAsset } from './assets.js';
import { Readable } from 'node:stream';
import {
  loadSchema, loadScene, loadRecords, loadUnplaced, loadHead, mutationsSince,
  loadUndo, loadUndoable, BadCursor, searchRecords,
} from './reads.js';

const DB_URL = process.env.DB_URL;
if (!DB_URL) {
  console.error('DB_URL is not set. Run inside `nix develop`, or: export DB_URL="$(./scripts/db.sh url)"');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: DB_URL });
const app = new Hono();

// Dev only: the Vite client runs on a different port.
// No wildcard CORS. It dated from before the dev proxy, when the browser talked to
// :8787 directly; now everything is same-origin, and identity travels in a cookie,
// so "any site may call this API" is the wrong default. CORS_ORIGINS (comma-
// separated) names the exceptions — the Tauri client's origin, when it exists.
const corsOrigins = (process.env.CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
if (corsOrigins.length) app.use('/api/*', cors({ origin: corsOrigins, credentials: true }));

// Refuse to half-work against a database that is behind this code — see
// migrations.ts. Logged once per distinct set, not once per request.
const pendingNow = migrationGate(pool);
let warnedFor = '';
app.use('/api/*', async (c, next) => {
  const pending = await pendingNow();
  if (!pending.length) return next();
  if (warnedFor !== pending.join()) {
    warnedFor = pending.join();
    console.error(`\nThe database is BEHIND this code — not applied: ${pending.join(', ')}\n  fix:  ./scripts/db.sh migrate\n`);
  }
  return c.json({
    error: `The database is behind the code. Run ./scripts/db.sh migrate (not applied: ${pending.join(', ')}). Nothing is lost — queued changes go through once it has run.`,
    pending,
  }, 503);
});

/* ────────────────────────────────────────────────────────────────────────────
 *  Identity — src/server/auth.ts decides who a request is; this enforces it.
 *
 *  EVERYTHING under /api needs a signed-in user except: logging in, asking who
 *  you are, and the health check. That includes the event stream and uploaded
 *  files — an asset URL used to be readable by anyone who had it.
 * ──────────────────────────────────────────────────────────────────────────*/
type Vars = { Variables: { user: AuthUser; helper?: Helper } };
const OPEN = new Set(['/api/auth/login', '/api/auth/helper', '/api/auth/me', '/api/auth/logout', '/api/health']);
/**
 * The two routes a HELPER may call (auth.ts "helpers", HELPER-BRIEF.md) — and the
 * only two a helper's token opens. They are the reverse of every other route: a
 * helper token is required, and a signed-in session is NOT enough, so that an item
 * in a tray always came from a helper its owner signed in.
 */
const HELPER_ONLY = new Set(['/api/helper/incoming', '/api/helper/progress']);

app.use('/api/*', async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && crossOrigin(c)) {
    return c.json({ error: 'cross-origin request refused' }, 403);
  }
  if (OPEN.has(c.req.path)) return next();
  if (HELPER_ONLY.has(c.req.path)) {
    const helper = await authenticateHelper(pool, c);
    if (!helper) return c.json({ error: 'this helper is not signed in — sign in again from the helper window' }, 401);
    (c as unknown as Context<Vars>).set('user', helper.user);
    (c as unknown as Context<Vars>).set('helper', helper);
    return next();
  }
  const user = await authenticate(pool, c);
  if (!user && AUTH_DISABLED) {
    // Sign-in is off and there is still nobody to be: the database has no users at
    // all. 503, not 401 — the server is unconfigured, and no login form will fix it.
    return c.json({ error: 'no users exist — run: ./scripts/db.sh bootstrap' }, 503);
  }
  if (!user) {
    // Distinguish "nobody can log in yet" from "you are not logged in": the first
    // is fixed at a terminal, not at the login form.
    const any = await pool.query(`select 1 from users where password_hash is not null and not disabled limit 1`);
    return c.json(any.rowCount
      ? { error: 'sign in required' }
      : { error: 'no user can sign in yet — create one: ./scripts/user.sh add <email> <name> admin', setup: true }, 401);
  }
  (c as unknown as Context<Vars>).set('user', user);
  return next();
});

/* ────────────────────────────────────────────────────────────────────────────
 *  Request size — every route that reads a body has a ceiling (SECURITY-BRIEF S1).
 *
 *  Without one, `c.req.json()` reads whatever it is sent: the 2026-11 audit POSTed
 *  200 MB to the login route, with no session, and the process went past 1 GB.
 *
 *  Mounted AFTER the identity check on purpose. The open routes (login, logout, me)
 *  are let through that check before any database work and meet the 64 KB limit
 *  here; every other route has already answered 401 to an anonymous caller, without
 *  reading a byte. Mounted before it, an anonymous chunked body to /api/mutate would
 *  be buffered up to the mutate limit before anyone asked who was sending it.
 *
 *  Hono's own `bodyLimit`: it refuses on Content-Length up front, and counts a
 *  chunked body as it arrives.
 * ──────────────────────────────────────────────────────────────────────────*/
const KB = 1024, MB = 1024 * KB;
/** Signing in and managing users: an email, a name, a password. */
const AUTH_BODY_MAX = 64 * KB;
/**
 * A batch of mutations. Generous because a `restore` carries every row its delete
 * captured (up to MAX_CAPTURE_ROWS), and one record may hold a 1 MB note.
 */
const MUTATE_BODY_MAX = Math.max(1, Number(process.env.MUTATE_MAX_MB) || 64) * MB;
/** Anything else that reads a body: the QC diff, the compare endpoint. */
const OTHER_BODY_MAX = 1 * MB;
/**
 * One item from a helper (contract/incoming.ts). Mostly small; an image sequence
 * lists every frame's path and a bundle carries its manifest, so not 1 MB.
 */
const INCOMING_BODY_MAX = 8 * MB;

const tooLarge = (limit: number) => (c: Context) =>
  c.json({ error: `that request is larger than the ${limit >= MB ? `${limit / MB} MB` : `${limit / KB} KB`} limit` }, 413);
const limitAuth = bodyLimit({ maxSize: AUTH_BODY_MAX, onError: tooLarge(AUTH_BODY_MAX) });
const limitMutate = bodyLimit({ maxSize: MUTATE_BODY_MAX, onError: tooLarge(MUTATE_BODY_MAX) });
const limitOther = bodyLimit({ maxSize: OTHER_BODY_MAX, onError: tooLarge(OTHER_BODY_MAX) });
const limitIncoming = bodyLimit({ maxSize: INCOMING_BODY_MAX, onError: tooLarge(INCOMING_BODY_MAX) });

app.use('/api/*', async (c, next) => {
  const p = c.req.path;
  // Uploads stream to disk and enforce ASSET_MAX_MB themselves (assets.ts). A
  // bodyLimit here would buffer a chunked upload in memory — the one thing
  // storeAsset exists not to do.
  if (p === '/api/assets') return next();
  if (p.startsWith('/api/auth/') || p === '/api/users' || p.startsWith('/api/users/')) return limitAuth(c, next);
  if (p === '/api/mutate' || p === '/api/capture-preview') return limitMutate(c, next);
  if (p === '/api/helper/incoming') return limitIncoming(c, next);
  return limitOther(c, next);
});

const userOf = (c: Context): AuthUser => (c as unknown as Context<Vars>).get('user');
const currentActor = (c: Context): Actor => { const u = userOf(c); return { id: u.id, role: u.role, name: u.name }; };

/* ────────────────────────────────────────────────────────────────────────────
 *  Writes — the single entry point
 * ──────────────────────────────────────────────────────────────────────────*/

app.post('/api/mutate', async (c) => {
  const raw = await c.req.json().catch(() => null);
  const parsed = MutationRequest.safeParse(raw);
  if (!parsed.success) {
    // Name the entry that does not parse, when it is ONE entry (`mutations.<n>.…`):
    // the client then drops that action and re-sends the rest, rather than losing
    // every edit that was queued beside a single malformed one.
    const at = parsed.error.issues[0]?.path;
    const n = at?.[0] === 'mutations' && typeof at[1] === 'number' ? at[1] : -1;
    const failed = n >= 0 ? (raw as { mutations?: Array<{ id?: unknown }> } | null)?.mutations?.[n]?.id : undefined;
    return c.json({ error: 'invalid mutation batch', detail: parsed.error.issues, ...(typeof failed === 'string' ? { failed } : {}) }, 400);
  }

  let db;
  try { db = await pool.connect(); }
  catch (err) {
    // No connection to be had: Postgres is down or restarting. Temporary by nature.
    const f = failureOf(err);
    return c.json(f.body, 503);
  }
  try {
    // INSIDE the try. This used to sit above it, so the one error written
    // specifically to tell you what was wrong — "no users exist" — was the one
    // error you could never see: it escaped to Hono's default handler and came
    // back as a bare "Internal Server Error". An unconfigured database looked
    // exactly like a crash.
    const actor = currentActor(c);
    const { events, ...result } = await applyBatch(db, parsed.data, actor);

    // One event per applied mutation, already in the canonical shape. This
    // handler no longer decides what an event looks like — that lives in
    // contract/events.ts, which is also what catch-up goes through. There is
    // deliberately nothing to get creative with here.
    for (const event of events) broadcast(event);

    return c.json(result);
  } catch (err) {
    // The status decides what the sender's queue does next — drop (4xx) or retry
    // (5xx) — so it is worked out in one place: server/failures.ts. `failed` names
    // the mutation the batch died on. `detail` says what went wrong in the server's
    // own words ("column \"config\" does not exist"): everyone who can reach this
    // is signed in and trusted with its schema.
    const f = failureOf(err);
    if (f.status >= 500) console.error(err);
    return c.json(f.body, f.status as ContentfulStatusCode);
  } finally {
    db.release();
  }
});

/* ────────────────────────────────────────────────────────────────────────────
 *  Reads
 * ──────────────────────────────────────────────────────────────────────────*/

app.get('/api/schema', async (c) => {
  const db = await pool.connect();
  try { return c.json(await loadSchema(db)); } finally { db.release(); }
});

app.get('/api/canvases/:id/scene', async (c) => {
  const db = await pool.connect();
  try {
    const scene = await loadScene(db, c.req.param('id'));
    return scene ? c.json(scene) : c.json({ error: 'no such canvas' }, 404);
  } finally { db.release(); }
});

app.get('/api/canvases/:id/unplaced', async (c) => {
  const db = await pool.connect();
  try {
    return c.json(await loadUnplaced(db, c.req.param('id'), c.req.query('tableId'), {
      limit: Number(c.req.query('limit') ?? 200),
      offset: Number(c.req.query('offset') ?? 0),
    }));
  } finally { db.release(); }
});

app.get('/api/tables/:id/records', async (c) => {
  const db = await pool.connect();
  try {
    return c.json(await loadRecords(db, c.req.param('id'), {
      limit: Number(c.req.query('limit') ?? 200),
      offset: Number(c.req.query('offset') ?? 0),
      after: c.req.query('after') || undefined,
    }));
  } catch (e) {
    // A mangled cursor is the caller's bug. Restarting from page one instead
    // would look like success and quietly re-serve the whole table.
    if (e instanceof BadCursor) return c.json({ error: e.message }, 400);
    throw e;
  } finally { db.release(); }
});

/* ────────────────────────────────────────────────────────────────────────────
 *  Assets — see assets.ts. NOT mutations: an upload writes a file and an index
 *  row and produces no log entry and no stream event. What travels through
 *  /api/mutate afterwards is a value that mentions the returned id.
 * ──────────────────────────────────────────────────────────────────────────*/

app.post('/api/assets', async (c) => {
  try {
    const actor = currentActor(c);
    if (actor.role === 'viewer') return c.json({ error: 'viewers cannot upload' }, 403);
    // The name rides in the query string (URL-encoded), so the BODY is nothing
    // but the file — no multipart parsing, and it can be streamed straight to
    // disk. Only the last path segment is kept: a name is a label, never a path.
    const name = (c.req.query('name') ?? '').split(/[\\/]/).pop() ?? '';
    const { asset, created } = await storeAsset(pool, c.req.raw.body, name, actor.id);
    // 200 for a file already held (same bytes → same asset), 201 for a new one.
    return c.json(asset, created ? 201 : 200);
  } catch (e) {
    if (e instanceof AssetError) return c.json({ error: e.message }, e.status);
    if (e instanceof MutationError) return c.json({ error: e.message }, e.status as ContentfulStatusCode);
    console.error(e);
    return c.json({ error: 'upload failed', detail: String((e as Error)?.message ?? e) }, 500);
  }
});

app.get('/api/assets/:id/meta', async (c) => {
  const a = await findAsset(pool, c.req.param('id'));
  return a ? c.json(a) : c.json({ error: 'no such asset' }, 404);
});

app.get('/api/assets/:id', async (c) => {
  const a = await findAsset(pool, c.req.param('id'));
  if (!a) return c.json({ error: 'no such asset' }, 404);
  const etag = `"${a.sha256}"`;
  // IMMUTABLE, and that is a promise the storage keeps: the bytes behind an id
  // are addressed by their own hash and are never rewritten. So a browser may
  // cache them for a year and never ask again — which is what makes a canvas of
  // image-bearing cards cheap to reopen.
  const headers: Record<string, string> = {
    'Content-Type': a.mime,
    'Content-Length': String(a.bytes),
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(a.name || a.id)}`,
  };
  if (c.req.header('if-none-match') === etag) return c.body(null, 304, headers);
  const stream = await openAsset(a);
  if (!stream) {
    // The row exists and the file does not: a restore that brought back the
    // database but not the assets directory. Say so; do not pretend it is absent.
    console.error(`asset ${a.id}: file missing on disk (${a.sha256}) — was the assets directory restored?`);
    return c.json({ error: 'the asset is indexed but its file is missing from the assets directory' }, 404);
  }
  return c.body(Readable.toWeb(stream) as ReadableStream, 200, headers);
});

/** Sections — the app's navigation. Small, and every client needs all of them. */
app.get('/api/sections', async (c) => {
  const { rows } = await pool.query(
    `select id, name, description, icon, color, table_ids, scope_table_id, archived_field_id, position
       from sections order by position, name`);
  return c.json(rows);
});

/** Search every table — see searchRecords in reads.ts. `tables` is a comma list of ids. */
app.get('/api/search', async (c) => {
  const db = await pool.connect();
  try {
    const scopeTableId = c.req.query('scopeTable') ?? '';
    const within = /^[0-9a-f-]{36}$/i.test(scopeTableId) ? {
      scopeTableId, scope: parseScope(c.req.query('scope')),
      archived: (c.req.query('archived') ?? '').split(',').filter((x) => /^[0-9a-f-]{36}$/i.test(x)),
      showArchived: c.req.query('showArchived') === '1',
    } : undefined;
    return c.json(await searchRecords(db, c.req.query('q') ?? '',
      (c.req.query('tables') ?? '').split(',').filter(Boolean), Number(c.req.query('limit') ?? 30), within));
  } finally { db.release(); }
});

/** The current log head — a watermark for clients that haven't loaded a scene. */
app.get('/api/head', async (c) => {
  const db = await pool.connect();
  try { return c.json({ seq: await loadHead(db) }); } finally { db.release(); }
});

/* ────────────────────────────────────────────────────────────────────────────
 *  Undo
 *
 *  Read-only. Undo is performed by POSTing a `restore` mutation like any other
 *  write — there is deliberately no POST /api/undo. An endpoint that mutated
 *  directly would bypass the mutation boundary, and then undo would not stream to
 *  peers, would not replay on reconnect, and would not work offline.
 * ──────────────────────────────────────────────────────────────────────────*/

/** What is there to undo — the recent destructive tail of the log. */
app.get('/api/undoable', async (c) => {
  const db = await pool.connect();
  try {
    return c.json(await loadUndoable(db, Number(c.req.query('limit') ?? 50)));
  } finally { db.release(); }
});

/** The captured rows for one mutation, for building a `restore` from. */
app.get('/api/mutations/:id/undo', async (c) => {
  const db = await pool.connect();
  try {
    const undo = await loadUndo(db, c.req.param('id'));
    if (!undo) {
      return c.json({ error: 'no undo capture for that mutation' }, 404);
    }
    if (undo.truncated) {
      // 409, not 200-with-a-flag: the client asked for something that does not
      // exist, and a caller that ignores the flag would send an empty restore and
      // believe it worked.
      return c.json({
        error: 'cascade was too large to capture — restore from a backup instead',
        counts: undo.counts, total: undo.total,
      }, 409);
    }
    return c.json(undo);
  } finally { db.release(); }
});

/**
 * What WOULD this delete destroy? The same capture the delete itself takes
 * (capture.ts — cascades included), read-only, returning the counts and whether it
 * is over the cap. It exists so a confirmation can tell the truth: the dialog used
 * to count the records the BROWSER had loaded and promise an undo the server might
 * not be able to keep. Counts only, never rows.
 */
app.post('/api/capture-preview', async (c) => {
  const parsed = Mutation.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || !DESTRUCTIVE_MUTATIONS.has(parsed.data.type)) {
    return c.json({ error: 'send one destructive mutation (table.delete, field.delete, record.delete, …)' }, 400);
  }
  const db = await pool.connect();
  try {
    await db.query('begin isolation level repeatable read read only');
    const cap = await captureFor(db, parsed.data);
    await db.query('commit');
    return c.json({
      exists: cap !== null,
      counts: cap?.counts ?? {}, total: cap?.total ?? 0, truncated: cap?.truncated ?? false,
      limit: MAX_CAPTURE_ROWS,
    });
  } catch (e) {
    await db.query('rollback').catch(() => {});
    throw e;
  } finally { db.release(); }
});

app.get('/api/canvases', async (c) => {
  // Every BOARD: the records of every table of kind 'canvas' — and of every ordinary
  // table ticked "records have a canvas" (sql/022) — each with its state
  // if it has any yet. The client needs them all up front — the canvas picker
  // lists boards by name, and a name is a record's primary field — and there are
  // few of them (boards are made by hand).
  const { rows } = await pool.query(
    `select r.id, r.table_id, r.data, r.created_at, u.name as created_by_name,
            coalesce(c.config, '{}'::jsonb) as config, coalesce(c.viewport, '{}'::jsonb) as viewport
       from records r
       join tables t on t.id = r.table_id and (t.kind = 'canvas' or t.record_canvases)
       left join canvases c on c.id = r.id
       left join users u on u.id = r.created_by
      order by r.created_at, r.id`);
  return c.json(rows);
});

/* ────────────────────────────────────────────────────────────────────────────
 *  Realtime
 *
 *  In-process fan-out, which is correct for a single server process. If this
 *  ever runs more than one instance, swap this for Postgres LISTEN/NOTIFY —
 *  the wire format doesn't change, so clients won't notice.
 * ──────────────────────────────────────────────────────────────────────────*/

type Subscriber = (event: StreamEvent) => void;
const subscribers = new Set<Subscriber>();
/**
 * The same subscribers, by the user whose stream each one is — for the one kind of
 * event that is NOT everybody's: a person's Incoming tray (contract/incoming.ts).
 * A mutation is broadcast; a tray event goes through `sendToUser` and nowhere else.
 */
const subscribersOf = new Map<string, Set<Subscriber>>();
function sendToUser(userId: string, event: IncomingEvent) {
  const checked = StreamEvent.parse(event);
  for (const send of subscribersOf.get(userId) ?? []) {
    try { send(checked); } catch { /* a dead connection cleans itself up */ }
  }
}

/**
 * Every event leaving this process goes through here, and every one is parsed
 * against the contract on the way out.
 *
 * The parse is not defensive programming for its own sake. The shape divergence
 * this whole change exists to fix was invisible precisely because the old
 * `broadcast(payload: unknown)` accepted anything and `tsc` had nothing to say
 * about it. Now a malformed event throws at the point it is produced, in dev,
 * with a stack trace — rather than showing up as a duplicated card on someone's
 * canvas a week later.
 */
function broadcast(event: StreamEvent) {
  const checked = StreamEvent.parse(event);
  for (const send of subscribers) {
    try { send(checked); } catch { /* a dead connection cleans itself up */ }
  }
}

app.get('/api/stream', async (c) => {
  // A junk query string used to become NaN, and `seq > NaN` silently matches
  // nothing — a client with a corrupt watermark got an empty catch-up and
  // believed it was current. Treat anything unparseable as "from the start".
  const raw = Number(c.req.query('since'));
  const since = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
  const me = userOf(c).id;

  return c.newResponse(
    new ReadableStream({
      async start(controller) {
        const enc = new TextEncoder();
        const write = (data: unknown) => {
          try { controller.enqueue(enc.encode(`data: ${JSON.stringify(data)}\n\n`)); }
          catch { /* closed underneath us */ }
        };

        // Say something IMMEDIATELY. Proxies (Vite's dev proxy, and nginx by
        // default) do not forward response headers until the first body byte, and
        // a client that is already up to date has nothing to replay — so the
        // first byte used to be the 25-second keepalive below. `fetch` does not
        // resolve without headers, so the UI sat on "connecting" for exactly one
        // keepalive interval, on precisely the quietest databases: a fresh one,
        // or any client that was current. Direct connections flushed at once,
        // which is why no test saw it. A comment frame is ignored by every SSE
        // parser, including ours (store.ts skips anything not starting `data: `).
        controller.enqueue(enc.encode(': open\n\n'));

        /**
         * Subscribe BEFORE catching up, and hold live events in a buffer until
         * catch-up finishes.
         *
         * The old order was catch-up first, then subscribe. Anything that
         * committed in the window between those two steps was broadcast to a
         * subscriber list this client wasn't on yet, and had a seq past the
         * watermark the client just adopted — so it was never delivered by
         * either path. Small window, silent, permanent.
         *
         * Buffering closes it. Overlap is fine because every event carries its
         * own seq, so anything catch-up already sent is dropped on flush.
         */
        let buffer: StreamEvent[] | null = [];
        let highest = since;

        const send: Subscriber = (event) => {
          if (buffer) { buffer.push(event); return; }
          if (event.kind === 'mutation') {
            if (event.seq <= highest) return;   // already delivered by catch-up
            highest = event.seq;
          }
          write(event);
        };
        subscribers.add(send);
        let mine = subscribersOf.get(me);
        if (!mine) subscribersOf.set(me, mine = new Set());
        mine.add(send);

        const keepalive = setInterval(() => {
          try { controller.enqueue(enc.encode(': ping\n\n')); } catch { /* closed */ }
        }, 25_000);

        c.req.raw.signal.addEventListener('abort', () => {
          clearInterval(keepalive);
          subscribers.delete(send);
          mine.delete(send);
          if (!mine.size && subscribersOf.get(me) === mine) subscribersOf.delete(me);
          try { controller.close(); } catch { /* already closed */ }
        });

        // Catch-up: everything the client missed while it was away, in the same
        // shape as everything that follows it.
        const db = await pool.connect();
        try {
          const { rows, truncated, ahead, head } = await mutationsSince(db, since);
          if (truncated || ahead) {
            // Say so, loudly, in both cases. A truncated prefix or a silent open
            // connection both leave the client believing it is current.
            write(StreamEvent.parse({
              kind: 'resync',
              reason: truncated ? 'too-far-behind' : 'ahead-of-head',
              head,
              since,
            }));
            highest = head;
          } else {
            for (const row of rows) {
              const event = toMutationEvent(row, true);
              highest = event.seq;
              write(event);
            }
          }
        } finally { db.release(); }

        // Drain anything that arrived during catch-up, then go direct.
        const queued = buffer;
        buffer = null;
        for (const event of queued) send(event);
      },
    }),
    {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    },
  );
});

/**
 * The first QC primitive: compare two audio layouts. The comparison itself is a
 * pure function in the shared contract (`diffLayouts`), which the web app calls
 * directly; this endpoint exists for callers that cannot import TypeScript — the
 * Python QC tools. `a` is what is EXPECTED (a deliverable's spec), `b` what was
 * FOUND (a file, as probed). Stateless: nothing is read from or written to the DB.
 */
app.post('/api/qc/audio-layout-diff', async (c) => {
  const body = await c.req.json().catch(() => ({})) as { a?: unknown; b?: unknown; labels?: unknown };
  const a = AudioLayout.safeParse(body.a), b = AudioLayout.safeParse(body.b);
  if (!a.success || !b.success) {
    const bad = !a.success ? ['a', a.error] as const : ['b', (b as { error: z.ZodError }).error] as const;
    return c.json({ error: `'${bad[0]}' is not an audio layout — ${bad[1].issues[0]?.path.join('.')}: ${bad[1].issues[0]?.message}` }, 400);
  }
  // `labels: true` compares track names and languages too; off by default (shapes.ts).
  return c.json(diffLayouts(a.data, b.data, body.labels === true));
});

/**
 * The comparison engine's verdict for one pair of records, for scripts (the web app
 * calls `compareRecords` directly). Stateless; reads the two records and the link
 * field's pairs; writes nothing. The caller must be able to read both tables.
 */
app.post('/api/compare', async (c) => {
  const body = await c.req.json().catch(() => ({})) as { linkFieldId?: string; ownerId?: string; targetId?: string };
  if (![body.linkFieldId, body.ownerId, body.targetId].every((x) => typeof x === 'string')) return c.json({ error: 'linkFieldId, ownerId and targetId are required' }, 400);
  const link = (await pool.query(`select * from fields where id = $1 and type in ('link', 'backlink')`, [body.linkFieldId])).rows[0];
  const pairs = link ? compareOf(link)?.pairs : undefined;
  if (!link || !pairs) return c.json({ error: 'not a comparing link field' }, 400);
  // A JUNCTION column (sql/016) compares against the other end's table.
  const target = link.type === 'backlink' ? (await compareTargetOfBacklink(pool, link.options)) ?? '' : String(link.options?.target_table_id ?? '');
  const fields = (await pool.query(`select * from fields where table_id = $1 or table_id = $2`, [link.table_id, target])).rows;
  const [owner, tgt] = (await Promise.all([body.ownerId, body.targetId].map((id) => pool.query(`select id, table_id, data from records where id = $1`, [id])))).map((r) => r.rows[0]);
  if (!owner || owner.table_id !== link.table_id) return c.json({ error: 'ownerId is not a record of the link\'s table' }, 400);
  if (!tgt || tgt.table_id !== target) return c.json({ error: 'targetId is not a record of the link\'s target table' }, 400);
  const links = (await pool.query(`select field_id, from_record, to_record from links where from_record = $1 or from_record = $2`, [owner.id, tgt.id])).rows;
  const linksFrom = (rid: string, fid: string) => links.filter((l) => l.from_record === rid && l.field_id === fid).map((l) => l.to_record as string);
  return c.json(compareRecords(pairs, new Map(fields.map((f) => [f.id, f])), owner, tgt, linksFrom));
});

/* ────────────────────────────────────────────────────────────────────────────
 *  Signing in, and managing users.
 *
 *  NOT mutations. The mutation log is kept forever and streamed to every client;
 *  a password — even hashed — belongs in neither. So none of this is undoable or
 *  live: a role change takes effect on that person's next request, and the user
 *  list is fetched when Settings opens.
 * ──────────────────────────────────────────────────────────────────────────*/
/** Every refusal to try a sign-in says when to come back, in the header as well as the sentence. */
const tooMany = (c: Context, seconds: number, error: string) => {
  c.header('Retry-After', String(seconds));
  return c.json({ error }, 429);
};

/**
 * The ONE place an email and a password are checked — for the login form and for a
 * helper signing in (`/api/auth/helper`). Either the user, or the refusal to send.
 */
type Credentials = { email?: unknown; password?: unknown };
async function checkCredentials(c: Context, body: Credentials): Promise<{ user: AuthUser } | { refused: Response }> {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const addr = clientAddr(c);
  const key = `${addr}|${email}`;
  // Cheapest checks first, and all of them before the database or scrypt (auth.ts,
  // "guessing"): this address's budget, this address+email's back-off, this
  // account's pause.
  const fromHere = addressAttempt(addr);
  if (fromHere) return { refused: tooMany(c, fromHere, `too many sign-in attempts from here — try again in ${fromHere}s`) };
  const wait = loginBlockedFor(key);
  if (wait) return { refused: tooMany(c, wait, `too many attempts — try again in ${wait}s`) };
  const paused = accountBlockedFor(email);
  if (paused) return { refused: tooMany(c, paused, `too many failed sign-ins for this account — try again in ${paused}s`) };

  const { rows } = await pool.query(
    `select id, email, name, role, password_hash from users where lower(email) = $1 and not disabled`, [email]);
  const u = rows[0];
  let ok: boolean;
  // verifyPassword runs the full computation even when `u` is undefined.
  try { ok = await verifyPassword(password, u?.password_hash ?? null); }
  catch (e) { if (e instanceof LoginBusy) return { refused: tooMany(c, 2, e.message) }; throw e; }
  if (!ok || !u) {
    noteLoginFailure(key);
    noteAccountFailure(email);
    return { refused: c.json({ error: 'wrong email or password' }, 401) };       // never says WHICH
  }
  noteLoginSuccess(key);
  noteAccountSuccess(email);
  return { user: { id: u.id, email: u.email, name: u.name, role: u.role } };
}

app.post('/api/auth/login', async (c) => {
  const body = await c.req.json().catch(() => ({})) as Credentials;
  const r = await checkCredentials(c, body);
  if ('refused' in r) return r.refused;
  const token = await createSession(pool, c, r.user.id);
  // The token is also returned, for clients that cannot hold a cookie (Tauri): they
  // send it back as `Authorization: Bearer`. Browsers ignore it; theirs is HttpOnly.
  return c.json({ user: r.user, token });
});

/**
 * A HELPER signs in (HELPER-BRIEF.md): the same email, password and flood control
 * as the form above, and a different answer — NOT a session and no cookie, but a
 * helper token (auth.ts "helpers") that can add to this person's Incoming tray and
 * do nothing else. A viewer cannot create records, so a viewer has no tray to fill.
 */
app.post('/api/auth/helper', async (c) => {
  const body = await c.req.json().catch(() => ({})) as Credentials & { host?: unknown };
  const r = await checkCredentials(c, body);
  if ('refused' in r) return r.refused;
  if (r.user.role === 'viewer') return c.json({ error: 'a viewer cannot add files — ask an admin for the editor role' }, 403);
  const token = await createHelperToken(pool, r.user.id, typeof body.host === 'string' ? body.host : '');
  return c.json({ user: { name: r.user.name, email: r.user.email }, token });
});

app.post('/api/auth/logout', async (c) => { await destroySession(pool, c); return c.json({ ok: true }); });

app.get('/api/auth/me', async (c) => {
  const user = await authenticate(pool, c);
  if (user) return c.json({ user, authDisabled: AUTH_DISABLED });
  const any = await pool.query(`select 1 from users where password_hash is not null and not disabled limit 1`);
  return c.json({ user: null, setup: !any.rowCount && !AUTH_DISABLED }, 401);
});

app.post('/api/auth/password', async (c) => {
  const me = userOf(c);
  const body = await c.req.json().catch(() => ({})) as { current?: unknown; next?: unknown };
  const problem = passwordProblem(body.next);
  if (problem) return c.json({ error: problem }, 400);
  const { rows } = await pool.query(`select password_hash from users where id = $1`, [me.id]);
  let right: boolean;
  try { right = await verifyPassword(String(body.current ?? ''), rows[0]?.password_hash ?? null); }
  catch (e) { if (e instanceof LoginBusy) return tooMany(c, 2, e.message); throw e; }
  if (!right) {
    return c.json({ error: 'your current password is not right' }, 403);
  }
  await pool.query(`update users set password_hash = $2 where id = $1`, [me.id, await hashPassword(body.next as string)]);
  // Every OTHER session of yours ends: changing a password is what you do when you
  // think someone else has it.
  await pool.query(`delete from sessions where user_id = $1`, [me.id]);
  await createSession(pool, c, me.id);
  return c.json({ ok: true });
});

const adminOnly = (c: Context) => (userOf(c).role === 'admin' ? null : c.json({ error: 'admins only' }, 403));
const ROLES = ['admin', 'editor', 'viewer'];

app.get('/api/users', async (c) => {
  const no = adminOnly(c); if (no) return no;
  const { rows } = await pool.query(
    `select u.id, u.email, u.name, u.role, u.disabled, u.created_at, (u.password_hash is not null) as has_password,
            (select max(s.last_seen_at) from sessions s where s.user_id = u.id) as last_seen
       from users u order by u.disabled, lower(u.name), lower(u.email)`);
  return c.json(rows);
});

app.post('/api/users', async (c) => {
  const no = adminOnly(c); if (no) return no;
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return c.json({ error: 'that is not an email address' }, 400);
  if (!ROLES.includes(b.role as string)) return c.json({ error: 'role must be admin, editor or viewer' }, 400);
  const problem = passwordProblem(b.password);
  if (problem) return c.json({ error: problem }, 400);
  try {
    const { rows } = await pool.query(
      `insert into users (email, name, role, password_hash) values ($1,$2,$3,$4) returning id, email, name, role`,
      [email, String(b.name ?? '').trim(), b.role, await hashPassword(b.password as string)]);
    return c.json(rows[0]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') return c.json({ error: 'someone already has that email' }, 409);
    throw e;
  }
});

app.patch('/api/users/:id', async (c) => {
  const no = adminOnly(c); if (no) return no;
  const id = c.req.param('id');
  const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  if (b.role !== undefined && !ROLES.includes(b.role as string)) return c.json({ error: 'role must be admin, editor or viewer' }, 400);
  if (b.password !== undefined) { const p = passwordProblem(b.password); if (p) return c.json({ error: p }, 400); }

  // Never leave the app with nobody who can administer it.
  const losingAdmin = (b.role !== undefined && b.role !== 'admin') || b.disabled === true;
  if (losingAdmin) {
    const others = await pool.query(`select 1 from users where role = 'admin' and not disabled and id <> $1 limit 1`, [id]);
    const target = await pool.query(`select role from users where id = $1`, [id]);
    if (target.rows[0]?.role === 'admin' && !others.rowCount) return c.json({ error: 'this is the last admin — make someone else an admin first' }, 409);
  }
  const { rows } = await pool.query(
    `update users set
       name = coalesce($2, name), role = coalesce($3, role), disabled = coalesce($4, disabled),
       password_hash = coalesce($5, password_hash)
     where id = $1 returning id, email, name, role, disabled`,
    [id, typeof b.name === 'string' ? b.name.trim() : null, b.role ?? null, typeof b.disabled === 'boolean' ? b.disabled : null,
     b.password !== undefined ? await hashPassword(b.password as string) : null]);
  if (!rows.length) return c.json({ error: 'no such user' }, 404);
  // Disabled, or given a new password by an admin: whoever was signed in as them is out.
  if (b.disabled === true || b.password !== undefined) await pool.query(`delete from sessions where user_id = $1`, [id]);
  return c.json(rows[0]);
});

// `version` is how a client (the desktop app especially) can tell which build it is
// talking to. Open, like the rest of /api/health: it says nothing about the data.
const VERSION = appVersion();
/* ────────────────────────────────────────────────────────────────────────────
 *  Helpers and the Incoming tray — contract/incoming.ts, HELPER-BRIEF.md
 *
 *  A helper PUSHES what it read; a person's browsers show it and, when it is
 *  dropped somewhere, delete it. Nothing here is a mutation: no log row, no undo,
 *  nothing replayed. And nothing here answers a helper with work: the helper's two
 *  routes return `{ ok: true }` or an error sentence, and that is all it reads.
 * ──────────────────────────────────────────────────────────────────────────*/

const helperOf = (c: Context): Helper | undefined => (c as unknown as Context<Vars>).get('helper');
const notAHelper = (c: Context) => c.json({ error: 'this helper is not signed in — sign in again from the helper window' }, 401);
const incomingRow = (r: { payload: unknown; created_at: Date }): IncomingRow =>
  IncomingRow.parse({ ...(r.payload as object), createdAt: r.created_at.toISOString() });

/** Add an item to the helper's owner's tray, or replace the one with the same id. */
app.post('/api/helper/incoming', async (c) => {
  const helper = helperOf(c);
  if (!helper) return notAHelper(c);   // only reachable past the guard with a helper token; said again here
  const parsed = IncomingItem.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'not an incoming item', issues: parsed.error.issues.slice(0, 5) }, 400);
  const item = parsed.data;
  // An id is its owner's for good: a helper cannot replace, or learn about, an
  // item in somebody else's tray by naming its id.
  const { rows: held } = await pool.query(`select user_id from incoming where id = $1`, [item.id]);
  if (held[0] && held[0].user_id !== helper.user.id) return c.json({ error: 'that item id is already in use' }, 409);
  if (!held[0]) {
    const { rows: n } = await pool.query(`select count(*)::int as n from incoming where user_id = $1`, [helper.user.id]);
    if (n[0].n >= INCOMING_MAX_ITEMS) {
      return c.json({ error: `the Incoming tray is full (${INCOMING_MAX_ITEMS} items) — place or dismiss some in spatialdb first` }, 409);
    }
  }
  const { rows } = await pool.query(
    `insert into incoming (id, user_id, payload) values ($1, $2, $3)
     on conflict (id) do update set payload = excluded.payload where incoming.user_id = excluded.user_id
     returning payload, created_at`, [item.id, helper.user.id, JSON.stringify(item)]);
  if (rows[0]) sendToUser(helper.user.id, { kind: 'incoming', op: 'put', item: incomingRow(rows[0]) });
  return c.json({ ok: true });
});

/** Move one item's progress bar. An item that is gone (placed or dismissed meanwhile) is not an error. */
app.post('/api/helper/progress', async (c) => {
  const helper = helperOf(c);
  if (!helper) return notAHelper(c);
  const parsed = IncomingProgressUpdate.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'not a progress update' }, 400);
  const { id, progress } = parsed.data;
  const { rowCount } = await pool.query(
    `update incoming set payload = jsonb_set(payload, '{progress}', $3::jsonb) where id = $1 and user_id = $2`,
    [id, helper.user.id, JSON.stringify(progress)]);
  if (rowCount) sendToUser(helper.user.id, { kind: 'incoming', op: 'progress', id, progress });
  return c.json({ ok: true });
});

/** My tray, oldest first — the order things were dropped on the helper. */
app.get('/api/incoming', async (c) => {
  const { rows } = await pool.query(`select payload, created_at from incoming where user_id = $1 order by created_at, id`, [userOf(c).id]);
  return c.json({ items: rows.map(incomingRow) });
});

/** Empty my tray (the "dismiss all" of the tray; the page asks first). */
app.delete('/api/incoming', async (c) => {
  const { rows } = await pool.query(`delete from incoming where user_id = $1 returning id`, [userOf(c).id]);
  if (rows.length) sendToUser(userOf(c).id, { kind: 'incoming', op: 'remove', ids: rows.map((r) => r.id) });
  return c.json({ ok: true, removed: rows.length });
});

/** One item leaves my tray: it was dropped somewhere, or dismissed. Somebody else's item is simply not found. */
app.delete('/api/incoming/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ error: 'no such item' }, 404);
  const { rowCount } = await pool.query(`delete from incoming where id = $1 and user_id = $2`, [id, userOf(c).id]);
  if (!rowCount) return c.json({ error: 'no such item' }, 404);
  sendToUser(userOf(c).id, { kind: 'incoming', op: 'remove', ids: [id] });
  return c.json({ ok: true });
});

/** The helpers I have signed in, for Settings: where, since when, last heard from. Never a token. */
app.get('/api/helpers', async (c) => {
  const { rows } = await pool.query(
    `select id, host, created_at, last_seen_at from helper_tokens where user_id = $1 order by created_at`, [userOf(c).id]);
  const helpers: HelperRow[] = rows.map((r) => ({ id: r.id, host: r.host, createdAt: r.created_at.toISOString(), lastSeenAt: r.last_seen_at.toISOString() }));
  return c.json({ helpers });
});

/** Revoke one of my helpers: its token stops working at once. What it already sent stays in the tray. */
app.delete('/api/helpers/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ error: 'no such helper' }, 404);
  const { rowCount } = await pool.query(`delete from helper_tokens where id = $1 and user_id = $2`, [id, userOf(c).id]);
  return rowCount ? c.json({ ok: true }) : c.json({ error: 'no such helper' }, 404);
});

/**
 * Items nobody placed or dismissed for INCOMING_DAYS are cleared: at startup, then
 * hourly. Their owners' open trays are told, like any other removal.
 */
async function expireIncoming() {
  try {
    const { rows } = await pool.query(
      `delete from incoming where created_at < now() - make_interval(days => $1) returning id, user_id`, [INCOMING_DAYS]);
    const byUser = new Map<string, string[]>();
    for (const r of rows) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r.id]);
    for (const [user, ids] of byUser) sendToUser(user, { kind: 'incoming', op: 'remove', ids });
  } catch { /* the database is behind the code, or away: the next hour tries again */ }
}
void expireIncoming();
setInterval(expireIncoming, 3600_000).unref();

app.get('/api/health', (c) => c.json({ ok: true, version: VERSION }));

// LAST, after every /api route: the built frontend, if there is one (production).
const servingFrontend = serveFrontend(app);

const port = Number(process.env.PORT ?? 8787);
/**
 * LOOPBACK ONLY, by default. This server trusts three things a reverse proxy tells
 * it — X-Forwarded-Proto (is the cookie Secure?), X-Forwarded-For (whose login
 * attempts are these?) and, if configured, the SSO user header. That is only sound
 * if the proxy is the ONLY way in: reachable directly, anyone can type those headers
 * themselves. So it listens on 127.0.0.1 and the proxy (Caddy; Vite in development)
 * is what the network talks to. HOST=0.0.0.0 exists for containers and the like —
 * set it knowing what it means.
 */
const hostname = process.env.HOST ?? '127.0.0.1';
const PRODUCTION = process.env.NODE_ENV === 'production';
if (PRODUCTION && AUTH_DISABLED) {
  console.error('\nRefusing to start: AUTH_DISABLED=1 with NODE_ENV=production. Sign-in cannot be switched off on a real deployment.\n');
  process.exit(1);
}
if (PRODUCTION && !servingFrontend) {
  console.error('\nRefusing to start: NODE_ENV=production but there is no dist/index.html. Run `npm run build` first.\n');
  process.exit(1);
}
if (AUTH_DISABLED) {
  console.warn('\n  ⚠  AUTH_DISABLED=1 — nobody has to sign in; every request is the first admin.\n     For development and tests ONLY. Never on a machine others can reach.\n');
}
// Expired sessions are already refused; this only stops them accumulating.
const sweep = () => void pool.query(`delete from sessions where expires_at < now()`).catch(() => {});
sweep();
setInterval(sweep, 3_600_000).unref();

// Announce from the listen CALLBACK, and handle the one failure everyone hits.
// This used to log "api listening" on the line after serve() — i.e. before the
// port was bound — so a taken port printed the success message and THEN a
// stack trace. A taken port almost always means a previous dev server is still
// running (see scripts/dev.sh for how that used to happen on every Ctrl-C).
const server = serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`api listening on http://${hostname === '127.0.0.1' ? 'localhost' : hostname}:${port}  (v${VERSION}${servingFrontend ? ', serving the built frontend' : ''})`);
});
server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(
    `\nPort ${port} is already in use — most likely an API server left over from an earlier run.\n` +
    `  find it:  ss -ltnp | grep ${port}\n` +
    `  stop it:  pkill -f src/server/index.ts\n` +
    `or run this one elsewhere with PORT=… (and point vite.config.ts at it).\n`);
  process.exit(1);
});

/* ── shutdown ────────────────────────────────────────────────────────────────
   Without a handler Node dies on SIGTERM wherever it happens to be — mid-query,
   pool open. Usually harmless, but it also meant `tsx watch` could not tell the
   server had stopped deliberately. Close the pool, then go. Open SSE streams are
   NOT waited for: `server.close()` would block on them forever (a stream is a
   response that never ends), and the process exiting closes the sockets anyway —
   clients see a dropped connection and reconnect from their watermark, which is
   exactly the path they take for any other outage. The timer is a backstop for a
   query that will not finish. */
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(0), 1500).unref();
  void pool.end().catch(() => {}).finally(() => process.exit(0));
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
