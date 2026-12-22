/**
 * Helpers and the Incoming tray — against a server with sign-in ON.
 * HELPER-BRIEF.md H1, src/contract/incoming.ts.
 *
 *   I1  signing in      the login's own checks; a token that is NOT a login
 *   I2  the tray        a helper adds and replaces; only its owner reads
 *   I3  whose it is     ids, removal, and another person's items
 *   I4  the stream      a tray's events reach its owner's streams and nobody else's
 *   I5  revoking        a helper removed, an account disabled or made a viewer
 *   I6  limits          a full tray, an oversized item, a stale one
 */

import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { hashPassword } from '../src/server/auth.js';
import { INCOMING_MAX_ITEMS, IncomingItem } from '../src/contract/incoming.js';
import { StreamEvent } from '../src/contract/events.js';
import { bootServer } from './harness.js';

let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 3000) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await sleep(20); return f(); };

const PORT = Number(process.env.TEST_PORT ?? 8837);
const API = `http://localhost:${PORT}`;
const PW = { ann: 'ann-password-1', bob: 'bob-password-1', vic: 'vic-password-1' };

let nextIp = 1;
const ip = () => `10.9.${Math.floor(nextIp / 250)}.${(nextIp++ % 250) + 1}`;

async function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(API + path, { method, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers } });
  return { status: res.status, body: await res.json().catch(() => ({})) as any, setCookie: res.headers.get('set-cookie') };
}
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
/** A browser session: its cookie header. */
async function session(email: string, password: string): Promise<Record<string, string>> {
  const r = await req('POST', '/api/auth/login', { email, password }, { 'X-Forwarded-For': ip() });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status}`);
  return { Cookie: (r.setCookie ?? '').split(';')[0] };
}
const helperLogin = (email: string, password: string, host = 'color01') => req('POST', '/api/auth/helper', { email, password, host }, { 'X-Forwarded-For': ip() });

const item = (over: Partial<IncomingItem> = {}, name = 'mix_51.wav'): IncomingItem => ({
  id: randomUUID(), kind: 'file',
  unit: { kind: 'file', path: `/Volumes/san/show/${name}`, name, extension: 'wav', media: 'audio',
          manifest: { kind: 'file', stat: { bytes: 1234, modified: 1766000000 } }, file_count: 1, total_size: 1234,
          modified: '2026-12-17T20:00:00Z', mtime: 1766000000, probe_target: `/Volumes/san/show/${name}`, members: [], bundle_type: null, cpl_title: null },
  outputs: {}, errors: {}, progress: { label: 'ffprobe', fraction: null }, host: 'color01', helper: '0.1.0', ...over,
});

/** An open stream: every event it has been sent, parsed against the contract. */
function listen(headers: Record<string, string>) {
  const events: StreamEvent[] = [];
  const ac = new AbortController();
  let open = false;
  void (async () => {
    try {
      const res = await fetch(`${API}/api/stream?since=0`, { headers, signal: ac.signal });
      const reader = res.body!.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        open = true;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, i); buf = buf.slice(i + 2);
          if (frame.startsWith('data: ')) events.push(StreamEvent.parse(JSON.parse(frame.slice(6))));
        }
      }
    } catch { /* closed */ }
  })();
  return { events, incoming: () => events.filter((e) => e.kind === 'incoming'), isOpen: () => open, close: () => ac.abort() };
}

async function main() {
  const pool = new pg.Pool({ connectionString: process.env.DB_URL });
  await pool.query(`truncate tables, canvases, mutations, sections, sessions, helper_tokens, incoming cascade`);
  await pool.query(`delete from users`);
  for (const [email, name, role, pw] of [['ann@test.local', 'Ann', 'admin', PW.ann], ['bob@test.local', 'Bob', 'editor', PW.bob], ['vic@test.local', 'Vic', 'viewer', PW.vic]] as const) {
    await pool.query(`insert into users (email, name, role, password_hash) values ($1,$2,$3,$4)`, [email, name, role, await hashPassword(pw)]);
  }
  const uid = async (email: string) => (await pool.query(`select id from users where email = $1`, [email])).rows[0].id as string;
  // I6: an item nobody touched for longer than the tray keeps things — put there BEFORE the server starts, which clears it on its way up.
  const stale = item({}, 'stale.mov');
  await pool.query(`insert into incoming (id, user_id, payload, created_at) values ($1, $2, $3, now() - interval '8 days')`, [stale.id, await uid('ann@test.local'), JSON.stringify(stale)]);

  const server = await bootServer(PORT, { AUTH_DISABLED: '0' });
  try {
    console.log('\nI1. A helper signs in');
    const bad = await helperLogin('ann@test.local', 'not-the-password');
    check('a wrong password is refused exactly as the login form refuses it', bad.status === 401 && bad.body.error === 'wrong email or password' && !bad.body.token);
    const vic = await helperLogin('vic@test.local', PW.vic);
    check('a viewer is refused: a viewer creates nothing, so has no tray to fill', vic.status === 403 && !vic.body.token, JSON.stringify(vic.body));
    const signed = await helperLogin('Ann@Test.Local', PW.ann, 'color01');
    const annHelper: string = signed.body.token ?? '';
    check('the right one answers with a helper token and who it is for', signed.status === 200 && annHelper.startsWith('sdh_') && annHelper.length > 40 && signed.body.user.email === 'ann@test.local');
    check('…and sets NO cookie: a helper is not a browser session', !signed.setCookie, String(signed.setCookie));
    const stored = (await pool.query(`select token_hash, host from helper_tokens`)).rows;
    check('only the token\'s hash is stored, with the host it named', stored.length === 1 && stored[0].token_hash !== annHelper && !annHelper.includes(stored[0].token_hash) && stored[0].host === 'color01');
    check('no session was made for it', (await pool.query(`select 1 from sessions`)).rowCount === 0);

    const as = bearer(annHelper);
    const tries = await Promise.all([
      req('GET', '/api/schema', undefined, as), req('GET', '/api/incoming', undefined, as), req('GET', '/api/helpers', undefined, as),
      req('GET', '/api/users', undefined, as), req('GET', '/api/stream', undefined, as), req('GET', '/api/search?q=a', undefined, as),
      req('POST', '/api/mutate', { clientId: randomUUID(), mutations: [] }, as), req('DELETE', '/api/incoming', undefined, as),
      req('POST', '/api/auth/password', { current: PW.ann, next: 'another-password-9' }, as),
    ]);
    check('the helper token is NOT a login: every session route answers 401 to it', tries.every((t) => t.status === 401), tries.map((t) => t.status).join(' '));
    check('…asked who it is, the server says nobody', (await req('GET', '/api/auth/me', undefined, as)).body.user === null);
    check('…and as a COOKIE it is nobody too', (await req('GET', '/api/schema', undefined, { Cookie: `spatialdb_session=${annHelper}` })).status === 401);

    console.log('\nI2. The tray');
    const ann = await session('ann@test.local', PW.ann);
    const bob = await session('bob@test.local', PW.bob);
    check('the stale item from before the server started was cleared on its way up', (await req('GET', '/api/incoming', undefined, ann)).body.items.length === 0);
    const a = item();
    check('with no token a helper route is a 401', (await req('POST', '/api/helper/incoming', a)).status === 401);
    check('a signed-in SESSION cannot post as a helper either (cookie, or its token as a Bearer)',
      (await req('POST', '/api/helper/incoming', a, ann)).status === 401 && (await req('POST', '/api/helper/incoming', a, bearer(ann.Cookie.split('=')[1]))).status === 401);
    check('nothing arrived from any of that', (await req('GET', '/api/incoming', undefined, ann)).body.items.length === 0);
    const put = await req('POST', '/api/helper/incoming', a, as);
    check('the helper adds an item — and is answered with ok and nothing else', put.status === 200 && JSON.stringify(put.body) === '{"ok":true}', JSON.stringify(put.body));
    const mine = (await req('GET', '/api/incoming', undefined, ann)).body.items;
    check('its owner reads it back whole, with when it arrived', mine.length === 1 && mine[0].id === a.id && mine[0].unit.path === a.unit.path && mine[0].progress.label === 'ffprobe' && typeof mine[0].createdAt === 'string');
    check('nobody else does', (await req('GET', '/api/incoming', undefined, bob)).body.items.length === 0);
    check('it is not a record and not in the log', (await pool.query(`select 1 from mutations`)).rowCount === 0);

    const done = { ...a, outputs: { ffprobe: { container: 'wav', duration: 61.5 } }, progress: null };
    await req('POST', '/api/helper/incoming', done, as);
    const again = (await req('GET', '/api/incoming', undefined, ann)).body.items;
    check('the same id again REPLACES it (the details came in): one item, now whole, same arrival time',
      again.length === 1 && again[0].outputs.ffprobe.container === 'wav' && again[0].progress === null && again[0].createdAt === mine[0].createdAt);
    const bars = await req('POST', '/api/helper/progress', { id: a.id, progress: { label: 'md5', fraction: 0.4 } }, as);
    const barred = (await req('GET', '/api/incoming', undefined, ann)).body.items[0];
    check('a progress update moves the bar and leaves the rest', bars.status === 200 && barred.progress.fraction === 0.4 && barred.progress.label === 'md5' && barred.outputs.ffprobe.duration === 61.5);
    check('a progress update for an item that is gone is not an error', (await req('POST', '/api/helper/progress', { id: randomUUID(), progress: null }, as)).status === 200);
    const junk = await Promise.all([
      req('POST', '/api/helper/incoming', { id: 'nope' }, as), req('POST', '/api/helper/incoming', 'not json', as),
      req('POST', '/api/helper/incoming', { ...item(), kind: 'command' }, as), req('POST', '/api/helper/incoming', { ...item(), unit: { path: '/etc/passwd' } }, as),
      req('POST', '/api/helper/progress', { id: a.id, progress: { label: 'x', fraction: 7 } }, as),
    ]);
    check('anything that is not an item of the contract is a 400', junk.every((j) => j.status === 400), junk.map((j) => j.status).join(' '));

    console.log('\nI3. Whose it is');
    const bobHelper: string = (await helperLogin('bob@test.local', PW.bob, 'color02')).body.token;
    const stolen = await req('POST', '/api/helper/incoming', { ...item({}, 'evil.mov'), id: a.id }, bearer(bobHelper));
    const kept = (await req('GET', '/api/incoming', undefined, ann)).body.items;
    check('another person\'s helper cannot replace an item by naming its id', stolen.status === 409 && kept.length === 1 && kept[0].unit.name === 'mix_51.wav', `${stolen.status}`);
    await req('POST', '/api/helper/progress', { id: a.id, progress: null }, bearer(bobHelper));
    check('…nor move its bar', (await req('GET', '/api/incoming', undefined, ann)).body.items[0].progress?.fraction === 0.4);
    const b = item({ host: 'color02' }, 'bobs.mov');
    await req('POST', '/api/helper/incoming', b, bearer(bobHelper));
    check('each person sees their own tray only',
      (await req('GET', '/api/incoming', undefined, ann)).body.items.map((i: any) => i.id).join() === a.id && (await req('GET', '/api/incoming', undefined, bob)).body.items.map((i: any) => i.id).join() === b.id);
    check('removing somebody else\'s item: not found, and it stays', (await req('DELETE', `/api/incoming/${a.id}`, undefined, bob)).status === 404 && (await req('GET', '/api/incoming', undefined, ann)).body.items.length === 1);
    check('…and "empty my tray" empties mine only', (await req('DELETE', '/api/incoming', undefined, bob)).body.removed === 1 && (await req('GET', '/api/incoming', undefined, ann)).body.items.length === 1);
    check('a malformed id is a 404, not a crash', (await req('DELETE', '/api/incoming/not-an-id', undefined, ann)).status === 404);

    console.log('\nI4. The stream');
    const annStream = listen(ann), annSecond = listen(ann), bobStream = listen(bob);
    await until(() => annStream.isOpen() && annSecond.isOpen() && bobStream.isOpen());
    const c = item({}, 'reel1.mov');
    await req('POST', '/api/helper/incoming', c, as);
    await req('POST', '/api/helper/progress', { id: c.id, progress: { label: 'md5', fraction: 0.5 } }, as);
    await req('DELETE', `/api/incoming/${c.id}`, undefined, ann);
    await until(() => annStream.incoming().length >= 3 && annSecond.incoming().length >= 3);
    const got = annStream.incoming() as any[];
    check('the owner\'s stream is told: put (the whole item), progress, remove — in order',
      got.length === 3 && got[0].op === 'put' && got[0].item.id === c.id && got[0].item.unit.name === 'reel1.mov' && got[1].op === 'progress' && got[1].progress.fraction === 0.5 && got[2].op === 'remove' && got[2].ids[0] === c.id,
      JSON.stringify(got.map((g) => g.op)));
    check('…every stream of theirs (a second browser)', annSecond.incoming().length === 3);
    await sleep(150);
    check('nobody else\'s stream hears any of it', bobStream.incoming().length === 0, String(bobStream.incoming().length));
    annStream.close(); annSecond.close(); bobStream.close();

    console.log('\nI5. Revoking');
    const listed = (await req('GET', '/api/helpers', undefined, ann)).body.helpers;
    check('Settings lists my helpers — where and since when, never a token', listed.length === 1 && listed[0].host === 'color01' && typeof listed[0].lastSeenAt === 'string' && !JSON.stringify(listed).includes('sdh_') && !('token_hash' in listed[0]));
    check('I cannot revoke somebody else\'s', (await req('DELETE', `/api/helpers/${listed[0].id}`, undefined, bob)).status === 404 && (await req('POST', '/api/helper/progress', { id: a.id, progress: null }, as)).status === 200);
    check('revoked, its token stops at once', (await req('DELETE', `/api/helpers/${listed[0].id}`, undefined, ann)).status === 200 && (await req('POST', '/api/helper/incoming', item(), as)).status === 401);
    check('…and what it already sent stays in the tray', (await req('GET', '/api/incoming', undefined, ann)).body.items.length === 1);
    await pool.query(`update users set role = 'viewer' where email = 'bob@test.local'`);
    check('a helper whose owner became a viewer is refused', (await req('POST', '/api/helper/incoming', item(), bearer(bobHelper))).status === 401);
    await pool.query(`update users set role = 'editor', disabled = true where email = 'bob@test.local'`);
    check('…and one whose owner was disabled', (await req('POST', '/api/helper/incoming', item(), bearer(bobHelper))).status === 401);
    await pool.query(`update users set disabled = false where email = 'bob@test.local'`);

    console.log('\nI6. Limits');
    const big = item(); big.unit.members = Array.from({ length: 150_000 }, (_, i) => `/Volumes/san/show/plates/a_very_long_shot_name_for_the_sake_of_it/plate.${String(i).padStart(7, '0')}.exr`);
    const tooBig = await req('POST', '/api/helper/incoming', big, bearer(bobHelper));
    check('an item over the 8 MB limit is a 413 that says so', tooBig.status === 413 && /8 MB/.test(tooBig.body.error ?? ''), `${tooBig.status} ${JSON.stringify(tooBig.body)}`);
    const seq = item(); seq.unit.kind = 'sequence'; seq.unit.members = Array.from({ length: 20_000 }, (_, i) => `/Volumes/san/show/plates/plate.${String(i).padStart(7, '0')}.exr`);
    check('a 20,000-frame sequence fits', (await req('POST', '/api/helper/incoming', seq, bearer(bobHelper))).status === 200);
    const bobId = await uid('bob@test.local');
    await pool.query(`insert into incoming (id, user_id, payload) select gen_random_uuid(), $1, $2 from generate_series(1, $3)`, [bobId, JSON.stringify(item()), INCOMING_MAX_ITEMS - 1]);
    const full = await req('POST', '/api/helper/incoming', item(), bearer(bobHelper));
    check('a full tray refuses a NEW item, in a sentence the helper can show', full.status === 409 && /full/.test(full.body.error ?? ''), `${full.status}`);
    check('…but still takes an update to one already in it', (await req('POST', '/api/helper/incoming', { ...seq, progress: null }, bearer(bobHelper))).status === 200);
  } finally { await server.stop(); await pool.end(); }

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); console.log('\nSUITE ABORTED — an exception ended it early; the tally above is incomplete\n'); process.exit(1); });
