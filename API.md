# API surface

Six endpoints. Writes go through exactly one of them.

## Writes

### `POST /api/mutate`

The entire write surface. Body is a `MutationRequest` (see `src/contract/mutations.ts`);
the batch is applied in **one transaction** — all or nothing.

```jsonc
{
  "clientId": "…",            // so you can ignore the echo of your own writes
  "mutations": [
    { "id": "…",              // idempotency key, client-generated
      "mutation": { "type": "record.create", "id": "…", "tableId": "…", "data": {…} } },
    { "id": "…",
      "mutation": { "type": "placement.add", "id": "…", "canvasId": "…",
                    "recordId": "…", "x": 100, "y": 200 } }
  ]
}
```

**Unknown keys are a 400, at every depth** — the envelope, each mutation, and
nested objects such as `moves[]`. The schemas are `z.strictObject`. They used to
strip unknown keys instead, which made a misspelt mutation a *successful no-op*:
`record.update` with `data:` in place of `set:` returned 200 and logged a row that
changed nothing. The trade-off is version skew — an older client throws on a
stream event carrying a field it does not know rather than half-applying it, so
client and server ship together. `MutationResponse` alone stays loose.

Response:

```jsonc
{ "seq": 1043, "applied": ["…"], "skipped": ["…"], "serverTime": "2026-…" }
```

`skipped` holds mutation ids that were already applied. Replaying a batch after
a dropped connection is therefore safe and cheap — which is the property that
makes an offline queue a small change later rather than a rewrite.

`seq` is the highest log position after the batch, and is **never 0**. A fully
skipped replay applied nothing, so it reports the current head — because the
client stores this as its stream watermark, and reporting 0 rewound that
watermark to the beginning of time on exactly the operation idempotency exists to
make safe.

Each applied mutation is broadcast as its own stream event. Skipped ids are
broadcast as nothing at all: they are not new changes, and re-broadcasting them
told every peer to re-apply old work.

**There is no generic table-CRUD endpoint, and PostgREST/Supabase auto-CRUD is
not exposed.** Both would let the UI bypass invariants the server enforces:
role gating on schema changes, **both** of a link's endpoints matching their
tables (source in the table that owns the field, target in the field's configured
target table), and record keys naming real fields — on create as well as update.

Field **values** are type-checked against their field's type — the rule lives in
`src/contract/values.ts`, shared with the client so a bad value is refused at the
cell before it is ever queued, and enforced in apply so the contract file is not
the only line of defence. The rules, and the decisions inside them:

- `text` / `long_text` / `file_path`: string. `number`: finite number.
  `checkbox`: boolean. `date`: a real `YYYY-MM-DD` calendar date as a string —
  no times, no timezones; a moment-in-time is a different field type, added when
  something needs it. `select`: one of `options.choices` when choices are
  configured. `multi_select`: an array of them, each at most once — it is a set
  stored as an array. `dimensions` (Oct 17): a frame size as ONE value, stored
  as its canonical text `"1920×1080"` (U+00D7, two positive integers); the editor
  and a plain-text paste read "1920x1080", "1920 x 1080", "1920 1080" and write
  that one spelling — sanitising is parsing, not a list of every resolution
  (`contract/dimensions.ts`). It sorts naturally, filters as text and compares
  to a spec's by `equals`; the ffprobe analyzer's `dimensions` output fills it.
- `link` and `lookup` reject any value: relations are rows in `links`, and
  lookups are computed at read time. A value under either key is always a
  mistake, usually an import that flattened links into cells.
- **Nulls are rejected.** "Empty" has one representation — the key is absent,
  cleared via `record.update`'s `unset`. Two spellings of empty would make every
  read site check both forever.
- **Write-time only.** Rows that predate a rule (or arrived by SQL) are left
  alone and stay readable; a bad old value fails validation on the next edit of
  that field, which is the moment someone can actually fix it. A batch that
  fails validation is rejected as a whole (one transaction); the answer names
  the mutation that failed, and the client gives up that action and re-sends the
  rest (see Client write path).
- Text may not contain U+0000: Postgres's jsonb cannot hold it.

## Reads

| Endpoint | Returns | Notes |
|---|---|---|
| `GET /api/schema` | tables, each with its `fields` and `views` | Small, rarely changes. Cache hard; invalidate on any `table.*`/`field.*` from the stream. |
| `GET /api/canvases/:id/scene` | placements, records, drawable links, annotations, **`seq`** | **One round trip, one consistent snapshot.** ~2ms on the sample canvas. |
| `GET /api/tables/:id/records` | `{ records, hasMore, nextCursor, seq, links, labels }` | `limit` (default 200, clamped to 500). Walk with `after=<nextCursor>`; `offset` still works but is wrong for a walk — see below. |
| `GET /api/canvases/:id/unplaced` | `{ records, hasMore }` | The tray you drag from. Optional `tableId` filter. Same paging. |
| `GET /api/head` | `{ seq }` | Current log head, for a client that wants a watermark without loading a scene. |

`records` returns **links and labels alongside the rows**. A link is a row in
`links`, not a value in `records.data`, so a grid rendering `record.data[key]`
finds nothing for a link field and shows the column blank — while the canvas,
which reads the links table, draws the same relation as an arrow. `labels` carries
display names for far-end records in tables the client has not loaded, which would
otherwise render as raw UUIDs.

### Walking a whole table

The grid sorts and filters **on the client**, over the whole table (the reasoning
is at the top of `src/contract/views.ts`), so the client walks `records` to the
end: request, then pass `nextCursor` back as `after` until it is `null`.
50,000 rows is ~100 requests and ~3 s locally; the grid is usable from page one.

- **The cursor is opaque and server-minted.** It encodes the last row's
  `(created_at, id)`, with the timestamp taken as text in SQL. node-pg parses
  `timestamptz` into a JS `Date`, which drops microseconds — a client building a
  cursor from the `created_at` it was sent would skip or repeat rows that differ
  only below the millisecond. A cursor that does not decode is a **400**, not a
  silent restart from page one.
- **Do not walk with `offset`.** A row deleted from an already-served page shifts
  every later row up one, so the row that slid across the boundary is never
  served — and the stream cannot repair that, because nothing happened to it.
  `test/grid.ts` runs the same scenario both ways and asserts offset loses a row.
- **Each page reports the `seq` it was read at**, inside one `repeatable read`
  snapshot with its links and labels. A page is fetched while the stream is live,
  so an event can overtake the response: the client applies a delete at seq 900,
  then ingests a page read at 899 and resurrects the row permanently (the delete
  is now behind the watermark). Likewise a page can revert an edit the user typed
  mid-walk, whose echo is then skipped for being their own. The store tracks what
  it touched during a walk and `ingestPage` skips any row it knows something newer
  about than `page.seq`; unsent local writes count as newer than everything.
- **Creation order is total**, including within one batch, since
  `004_record_order.sql`. `now()` is per-transaction, so a batch of N creates used
  to share one timestamp and come back in uuid order.

### What a record is called: the primary field

`labels` in `GET …/records` (far ends of links to tables the client may not have
loaded) and every label the client computes itself follow ONE rule, in the fifth
shared contract file, **`src/contract/labels.ts`**:

> A record is named by its table's **primary field** — the first field, by
> `position`, of a plain-valued type (`text long_text number date select
> file_path`). Ties on position break by field name, compared by code point.

There is no `primary_field_id`. "Make this the primary field" is "move it first",
so it needs no migration, no new mutation, no undo capture, and cannot dangle. It
replaced "`data.name`, else the first string in `data`", which depended on jsonb
key order — not preserved — so an unnamed record could change label on reload.
**`name` is no longer special.** A record whose primary cell is empty is labelled
`(untitled)` by the server and by a short id on the client.

**A note can be the primary field** (Dec 21 2026): `rich_text` — a canvas note is one —
counts too (`PRIMARY_TYPES`). Its records are named by the note's first line that has
text, cut at 80 characters, computed on read and never stored. For tables of things
with no name to type: a Notes table is only its note.

### Assets: files the database refers to

Screenshots in notes, attached PDFs, later waveform and QC images. **Not
mutations.** An upload writes a file and an index row; it produces no log entry
and no stream event. What goes through `/api/mutate` afterwards is a value that
mentions the returned `id`.

| | |
|---|---|
| `POST /api/assets?name=<url-encoded>` | Body is the raw file — no multipart. **201** `{ id, sha256, mime, bytes, width, height, name }` for a new file, **200** with the EXISTING asset for bytes already held. |
| `GET /api/assets/:id` | The bytes. `Cache-Control: public, max-age=31536000, immutable`, `ETag` (the hash; `If-None-Match` → 304), `nosniff`, `Content-Disposition: inline` with the name. |
| `GET /api/assets/:id/meta` | The row, without the bytes. |

- **Content-addressed.** One row and one file per distinct content, at
  `<assets dir>/ab/cd/<sha256>`. Same bytes → same `id`, whatever name they arrive
  under (the first name is kept; a name is a label). That is what makes
  `immutable` a promise the storage keeps.
- **The type is sniffed from the bytes**, never taken from `Content-Type`.
  Accepted: PNG, JPEG, GIF, WebP, PDF. **SVG is refused on purpose** — it can
  carry script and these are served from the app's own origin. Anything else: 415.
- **Streamed to disk**, hashed on the way; nothing is buffered in memory. The cap
  is `ASSET_MAX_MB` (default **500**). Over it is a **413** — sent after draining
  the rest of the upload, because resetting the connection mid-upload reaches a
  browser as a generic network error and the explanation is lost.
- **Location:** `SPATIALDB_ASSETS_DIR`, default `.pg/assets` — beside the Postgres
  data directory. `backup.sh` reads the same variable.
- `width`/`height` are read from the image header (no decoding, no dependency);
  null for PDFs and for anything unusual. A layout hint, not a fact to rely on.
- A row whose file is missing (a database restored without its assets directory)
  is a 404 that says so; re-uploading the same bytes heals it, same `id`.
- **Nothing deletes assets.** Values are the only record of what is in use, and a
  deleted record's undo capture may still name an asset. A sweep shares the
  log-retention decision (PLAN.md).
- Viewers cannot upload; reads are open to anyone who can reach the server.

### When the database is behind the code: 503

If `sql/` contains migrations that `_migrations` does not list, **every `/api`
call returns 503** with `{ error, pending: ["005_…sql"] }`, the error naming the
files and the fix (`./scripts/db.sh migrate`). It is a 503, not a 500, because it
is temporary and clients must treat it so: the store keeps the batch queued and
retries, and the server re-checks every 2 s, so applying the migration un-sticks
everything with no restart. Unexpected failures in `POST /api/mutate` are still
500, now with the underlying message in `detail`.

### Canvas config: what a canvas's cards show

`canvas.update` takes an optional `config`, validated against **`CanvasConfig`**
in `src/contract/canvasConfig.ts` on both sides and returned with the canvas list
and the scene:

```jsonc
{ "cardFields": { "<tableId>": ["<fieldId>", "…"] } }   // order = order on the card
```

Per canvas, per TABLE — "File cards on this board show codec and width" — not per
card. A table with no entry gets the default (first five fields, minus the
primary, which is the card's title). Replaced whole on update, like a view's
config; ids that no longer resolve are skipped at render time. Per-card things
(`collapsed`, size, z) stay on the placement.

Two more, optional, beside it (the same send-the-whole-config rule as `defaults`):

```jsonc
{ "hideEmpty": true,                                    // cards leave out rows with no value
  "pinnedFields": { "<tableId>": ["<fieldId>", "…"] } }  // …except these, shown as a gap
```

`hideEmpty` is per canvas, for everyone; which fields it may hide is still
`cardFields` (what a card COULD show). A pin is kept while the switch is off. Both are
set from the canvas: the switch in its toolbar, the pins in the card menu's "Fields on
… cards…". Neither needs a migration.

**Shared by default (sql/023, Nov 14 2026).** The keys above, with `rules` and
`glow` — the canvas's LOOK — are read from the canvas's config only when it says
`"ownLook": true`. Otherwise the canvas wears its HOME TABLE's look: the table of
the record that is the canvas (Boards, or Works for a Work's canvas), set with

```jsonc
{ "type": "table.update", "id": "<tableId>", "canvasLook": { "cardFields": { … }, "hideEmpty": true } }  // null clears it
```

So a script writing card settings onto one canvas must send `ownLook: true` with
them, or they are kept but not shown. `defaults` and `stacks` are never part of a
look. Rules: `lookOf` in `src/contract/canvasConfig.ts`.

### Lookup fields

A `lookup` field has no value of its own. It follows one of its table's link
fields — or one of its **backlinks** — and shows one field from the records at the
far end:

```jsonc
{ "type": "field.create", "fieldType": "lookup",
  "options": { "via_field_id": "<a link OR backlink field on THIS table>",
               "target_field_id": "<a field on the table it leads to>" } }
```

Through a link the far end is what the record links TO (the file's deliverable);
through a backlink it is what links to IT (the deliverable's files) — the same
links, read from the other end. The table a field leads to is `leadsTo` in
`src/contract/backlinks.ts`: a link's target, a backlink's source table. For a
junction's column that is the junction table: the lookup reads the PAIR rows (their
status, their notes), not the record at the other end of them.

The rule is the sixth shared contract file, **`src/contract/lookups.ts`**.

- **Configuration is validated on write**, by the same function the field form
  runs: `via` must be a link or backlink field on the lookup's own table (a
  backlink whose own link field is gone cannot be followed); `target` must be on
  the table it leads to, and must not itself be a `link`, `backlink` or `lookup` —
  ONE hop, in either direction, no chains. Applies to `field.create` and to
  `field.update` with `options`. Works in the same batch as the field it follows.
- **Values are computed on the client**, which holds whole tables. Nothing is
  stored in `records.data` under a lookup's key, and writing to it is a 400.
  A lookup yields a LIST (one value per linked record, in link order, empty far
  cells skipped); the grid shows it comma-separated and sorts/filters by that
  text. Rollups (sum/min/max) are deliberately not an option on this type.
- **A lookup can BREAK and that is not an error.** Deleting the link field or the
  far field — or, through a backlink, the link that backlink mirrors — does not
  rewrite or delete lookups that depend on it; they resolve to
  "broken" until the delete is undone or the lookup is removed. Same reasoning as
  view configs.
- **Loading.** The far table has to be on the client for values to show. The grid,
  the record tray, canvas cards and report levels each load what their shown
  lookups (and backlinks) read — `derived.tablesNeededBy`.
- `resolveLookup` in `reads.ts` predates client-side tables, is link-only, and is unused.

### Health, version, and how the app is served

`GET /api/health` → `{ ok: true, version: "1.0.0+a1b2c3d" }` — open (no login). The
version is `package.json`'s plus the git commit when run from a checkout (or
`SPATIALDB_COMMIT`). It is how a client — the desktop app especially — knows which
build it is talking to.

In production (`NODE_ENV=production`, `npm start`) the SAME process serves the built
frontend: `/assets/*` immutable, everything else `index.html` with `no-cache`; every
non-API response carries a Content-Security-Policy whose `connect-src` deliberately
allows `ipc:` and `http://ipc.localhost` for the Tauri client. The server listens on
`127.0.0.1` unless `HOST` says otherwise, because it trusts proxy headers
(`X-Forwarded-Proto`, `X-Forwarded-For`, the optional SSO header). Production refuses
to start with `AUTH_DISABLED=1` or without a `dist/`. See `DEPLOY.md`.

### Signing in, users, and what this does NOT make safe

`sql/011_auth.sql`, `src/server/auth.ts`, `test/auth.ts`. **Everything under `/api`
needs a signed-in user** — reads, writes, the stream, uploaded files — except
`/api/auth/login`, `/api/auth/helper`, `/api/auth/me`, `/api/auth/logout` and `/api/health`.
A helper's two routes are the other exception: they need a HELPER's token, not a session ("Helpers and the Incoming tray", below). 401 =
not signed in (`{ setup: true }` when nobody CAN sign in yet).

| | |
|---|---|
| `POST /api/auth/login` `{ email, password }` | sets the session cookie; returns `{ user, token }`. 401 never says whether the email exists. 429, always with `Retry-After`, when: an address has made 10 attempts in a minute (any emails); 5 failures per address+email (doubling back-off to 15 min); 20 failures for one email within 15 min from any addresses (that account paused 1 min, doubling to 15); or sign-in is saturated (at most 2 password checks run at once, 16 wait, the rest are told to come back). Bodies over 64 KB are 413. |
| `POST /api/auth/logout` | deletes the session on the server |
| `GET /api/auth/me` | `{ user }`, or 401 |
| `POST /api/auth/password` `{ current, next }` | your own; ends your other sessions |
| `GET /api/users` · `POST /api/users` · `PATCH /api/users/:id` | **admin.** `{ email, name, role, password }`; patch `name role disabled password`. Users are never deleted — disabled (signed out at once; the row stays because the log points at it). The last admin cannot be demoted or disabled. |

- **Identity** is decided in one place, `authenticate()`, in order: a trusted
  proxy header (`AUTH_TRUSTED_HEADER=X-Remote-User` — the SSO seam; the user must
  already exist here; enable it ONLY if the app is reachable solely through that
  proxy), `Authorization: Bearer <token>` (the login response's `token`; for the
  Tauri client), the session cookie, and `AUTH_DISABLED=1` (everyone is the first
  admin — development and the older test suites; the server warns loudly).
- **Passwords**: Node's scrypt, N=2¹⁷ r=8 p=1, 16-byte salt, constant-time compare,
  ≥10 characters, stored as `scrypt$N$r$p$salt$hash` so the cost or the algorithm
  can change by re-hashing at login. (argon2id is OWASP's first choice; it needs a
  native add-on, which is a recurring problem on NixOS. scrypt is their second.)
- **Sessions**: 256 random bits; the database holds only the SHA-256. Cookie is
  `HttpOnly; SameSite=Lax`, and `Secure` **only when the request arrived over
  HTTPS** (directly or `X-Forwarded-Proto`) — unconditionally Secure would make
  login fail silently on a plain-HTTP LAN. 30 days, sliding.
- **CSRF**: SameSite, plus any non-GET whose `Origin` names another host is 403.
  **No wildcard CORS** any more; `CORS_ORIGINS` lists exceptions.
- **None of this is a mutation.** The log is kept forever and streamed to every
  client; credentials must be in neither. Verified by test.
- **Roles** (unchanged, but now real): admin = schema, sections, users; editor =
  data; viewer = read. The mutation log's `actor_id` is the person who did it.

**What this does not do:** make the app fit for the public internet. It is custom,
unaudited software with file upload and a write API; there is no two-factor; nobody
is watching it. LAN or VPN (Tailscale/WireGuard). If it must be public, put an
identity-aware proxy with 2FA in front and use the trusted-header seam. Over plain
HTTP the password and session cross the network unencrypted — on NixOS, Caddy with
its internal CA is a few lines.

### Helpers and the Incoming tray (Dec 21)

`src/contract/incoming.ts`, `sql/026_incoming.sql`, `test/incoming.ts`, HELPER-BRIEF.md.

A browser cannot learn a dropped file's path. A **helper** is a small native window
on a workstation: files dropped on it are read THERE (classify, ffprobe, a hash when
asked) and what it found is pushed to the server, where it waits in that person's
**Incoming tray** until they drop it onto a canvas, a grid or a record in the web
app. Then the page does what a native file drop does (`client/tools/fileDrop.ts`).

**Three rules.**

1. **One direction.** The helper sends. No route, event or response body asks a
   helper to do anything: its two routes answer `{ ok: true }` or `{ error }`.
2. **An item is not a record.** Nothing here is a mutation: no log row, no undo, no
   replay. An item becomes or updates a record only when a person drops it.
3. **A helper token is not a login.** It lives in its own table, which
   `authenticate()` never reads; it opens the two `/api/helper/*` routes for one
   user and is a 401 everywhere else. `test/guard.ts` G2 sends it to every route
   under every path spelling.

| | who | |
|---|---|---|
| `POST /api/auth/helper` `{ email, password, host }` | open | The login's own checks and flood control. Answers `{ user: { name, email }, token }` and sets NO cookie. 403 for a viewer. The token (`sdh_…`) is shown this once; only its SHA-256 is stored. |
| `POST /api/helper/incoming` `IncomingItem` | helper token | Add an item to the owner's tray, or REPLACE the one with the same `id` (sent once when classified, again when the details are in). 400 not an item; 409 the id is somebody else's, or the tray holds `INCOMING_MAX_ITEMS` (2000); 413 over 8 MB. A session is a 401 here. |
| `POST /api/helper/progress` `{ id, progress }` | helper token | Move one item's bar. An item that is gone is not an error. |
| `GET /api/incoming` | session | `{ items: IncomingRow[] }`: the caller's own, oldest first. |
| `DELETE /api/incoming/:id` | session | It was dropped somewhere, or dismissed. Somebody else's is a 404. |
| `DELETE /api/incoming` | session | Empty my tray. `{ removed }`. |
| `GET /api/helpers` | session | `{ helpers: [{ id, host, createdAt, lastSeenAt }] }`: mine. Never a token. |
| `DELETE /api/helpers/:id` | session | Revoke: the token stops at once; what it sent stays. |

**An item** (`IncomingItem`): `id` (the helper's), `kind: "file"`, `unit` (the
classifier's unit, exactly what the desktop client's `classify` returns), `outputs`
(analyzer id → raw outputs, for analyzers that run a program: `ffprobe`), `errors`
(analyzer id → sentence), `progress` (`{ label, fraction }`, `fraction` null when it
cannot be measured; the whole thing **null when the item is finished** and may be
dropped), `host`, `helper` (its version). Read back with `createdAt`.

The helper knows no table: the recipe, the vocabulary and the field mapping are
applied by the page at the drop.

**On the stream**, a tray change is `{ kind: "incoming", op: "put", item }`,
`{ …, op: "progress", id, progress }` or `{ …, op: "remove", ids }`. It has no
`seq`, is never replayed, and is delivered ONLY to the streams of the tray's owner.
A client reads `GET /api/incoming` when it connects (`store.onIncoming` hands the
events on; the store itself ignores them).

Items nobody places or dismisses for `INCOMING_DAYS` (7) are cleared, at startup and
hourly. A helper whose owner is disabled or made a viewer is refused.

**In the web app** (`client/incoming.ts`, `components/IncomingTray.vue`,
`test/incomingtray.ts`): the tray is a column at the far right of the window, there
only while something is waiting. A placeholder dragged onto a table, a canvas or a
record goes through `runIncomingDrop` (`client/tools/fileDrop.ts`), which is
`runFileDrop` with a different SOURCE: the units and each analyzer's outputs come
from the item instead of a shell. Every rule of a drop is shared (`runUnits`). An
item is deleted when the drop is finished with it (it became a record, updated one,
or was the record it was dropped on); skipped, refused or cancelled, it stays.
While an item's `progress` is not null it shows a bar and cannot be dragged.
Settings › Helpers lists and revokes.

### `structured` values: shapes, manifests, audio and video layouts

`sql/012`, rules in the tenth shared contract file, **`src/contract/shapes.ts`**.
A `structured` field holds a JSON **object** whose SHAPE is named in the field's
options: `field.create { fieldType: 'structured', options: { shape } }`.

- `shape` must be one of **`manifest` · `audio_layout` · `video_layout` · `timeline_audio` · `waveform` · `json` · `report`** (the last only in a table of reports, below). An unknown name is a
  400 at field creation (not "generic JSON": a typo must not switch validation off —
  generic is spelled `json`). **A field's shape cannot be changed afterwards**; every
  stored value was validated against it.
- Every shape: strict objects (an unknown key is refused), at most **256 KB**.

```ts
type Hash = string;   // "<algo>:<hex>" — "sha256:…", "xxh3:…", "md5:…". The algorithm is IN the value.

type Manifest =
  // every kind also takes  stat?: { files: number; bytes: number; modified?: number }  — the fingerprint (below)
  | { kind: 'file';        size: number; hash?: Hash }
  | { kind: 'bundle';      members: { path: string; size: number; hash?: Hash }[]; source?: string }   // IMF / DCP; ≤ 2000 members
  | { kind: 'sequence';    pattern: string; first: number; last: number; count: number; gaps: [number, number][] }   // NEVER the file list
  | { kind: 'channel_set'; members: { path: string; channel: string; size?: number; hash?: Hash }[] };  // multi-mono mix

type AudioLayout = { tracks: { name: string; channels: string[]; language?: string }[] };

type VideoLayout = {                      // contract/videoLayout.ts, over contract/timecode.ts
  rate: 23.976 | 24 | 25 | 29.97 | 30 | 47.952 | 48 | 50 | 59.94 | 60;
  drop: boolean;                          // true only at 29.97 / 59.94
  items: {                                // in FILE ORDER; ≤ 200
    label: string;
    kind?: 'black' | 'bars' | 'slate' | 'picture' | 'textless' | 'other';   // the block's colour; nothing else
    start?: string;                       // "HH:MM:SS:FF" (";" before the frames at a drop base). Absent: starts where the block before it ends
    duration?: string;                    // "HH:MM:SS:FF" a length · "open" length unknown (the program) · absent: a MARKER
  }[];
};

type TimelineAudio = {                    // a Resolve timeline's audio tracks, as the Resolve tool reads them (RESOLVE-BRIEF.md)
  tracks: {                               // ≤ 128
    index: number;                        // Resolve's track index, from 1 (A1)
    name: string;                         // "A1", "Mix", "M&E"
    format: string;                       // Resolve's word: mono · stereo · 5.1 · 5.1film · 7.1 · 7.1film · adaptive1…36
    clips: {                              // ≤ 500 per track
      name: string;
      path?: string;                      // the media file, absolute; absent when there is none (a generator, tone)
      start: string; end: string;         // timecode labels; end EXCLUSIVE. Checked for form only — the base is another field
      frames: number;
    }[];
  }[];                                    // NO mute flag: what is muted is ephemeral (the owner, Oct 26)
};
```

- A **timeline audio** value is what is ON a timeline, not what a file carries: a
  track is a lane with clips, where an audio layout's track is a container with
  channels. `layoutFromTimeline` derives the layout it renders to (one track per
  Resolve track, channels by format — `RESOLVE_TRACK_CHANNELS`; an unknown format
  is one `?` channel and a problem), so `diffLayouts` can compare it. Summary:
  `A1 stereo · A2 5.1 · A3 stereo (3)` — the clip count only when it is not 1.
  The tray shows it READ-ONLY (TimelineAudioView.vue) — the one shape with no
  "edit as JSON": Resolve is the source of truth.

- **Member paths are relative to the record's own path** (a `file_path` field): no
  leading `/`, no `..`, no drive letter. Absolute paths are refused.
- An audio layout's TRACKS are the containers a vendor sees; 12 mono tracks and
  "5.1 + 3× stereo" are the same channels and a different layout. `diffLayouts`'
  base check is that structure only (channel count, then channels per track in
  track order); channel labels, track names and languages are compared only when a
  pair asks for labels, and a placeholder label (`ch1`, `M`, `?`) never differs.
  Channel labels are free text (vendors vary); `LAYOUT_PRESETS` supplies mono / 2.0 / 5.1 / 7.1. An empty
  layout is stored as NO value, not `{ tracks: [] }`.
- A **video layout** is a mini EDL of what is on a file — "3s black from 00:59:27:00,
  bars, slate, picture at 01:00:00:00". Three kinds of item, told apart by `duration`
  alone: a length (a block), `"open"` (a block whose length is not known — a spec's
  program), absent (a marker: 2-pop, FFOA). A `start` is either TYPED (pinned) or
  absent, meaning "where the block before it ends"; `resolveLayout` walks the list and
  works the rest out, and where a pinned block follows a chain it says whether the
  chain LANDS on it, falls short (`gap`) or runs past (`overlap`) — those are reported,
  never refused: a layout that does not add up is still what the spec says. A start
  after an open block is unknown (`follows` names the block it comes after) until the
  next pinned block, which is also where the open one stops. Markers never move the
  chain. Every timecode must exist at the base: frame 24 at 23.976 and a label
  drop-frame skips (`00:59:00;00`) are 400s naming the item (`items.3.start: …`); a
  zero duration is refused (that is a marker). An empty layout is NO value.
- **Timecode arithmetic is in LABEL frames** (`contract/timecode.ts`): hh:mm:ss:ff
  counted at the nominal rate, which is how a spec is written. A minute of bars from
  `00:58:30;00` ends at `00:59:30;00`, not `;02`; a sum landing on a skipped drop-frame
  label moves to the next that exists. Lengths are stored as timecode text with `:`
  (a length is a count, not a drop-frame label). Real frame counts (`tcToFrames`,
  `framesToTc`: 01:00:00;00 = 107,892) are there for whatever needs them.
- Sort, filter ("contains") and quick search use the value's one-line **summary**
  (`summarise`): `"4 tracks / 12 ch (5.1, 2.0, 2.0, 2.0)"`, `"86,395 frames 1001–87400,
  5 missing in 1 gap"`, `"23.976 · file 00:59:27:00 · picture 01:00:00:00 · 8 items"`.
  Structured fields cannot be grouped by, or looked up.
- The Files CONVENTION (`FILES_STANDARD_FIELDS`: kind, path, manifest, file_count,
  total_size, hash, audio_layout, parent) is a convenience offered in Table settings,
  not a rule — nothing reads those keys. A number field with `options.format = 'bytes'`
  DISPLAYS as "120 GB"; the stored value is still a number.

**`POST /api/qc/audio-layout-diff`** `{ a, b }` → `LayoutDiff`. (The web app has NO
compare UI at present — it was removed from the layout editor pending a proper
validation feature; this endpoint and `diffLayouts` are what that will be built on.) `a` = expected (a
spec), `b` = found (a file). Stateless; a thin wrapper over `diffLayouts` for callers
that cannot import TypeScript. 400 names which side is not a layout.

```ts
type LayoutDiff = { same: boolean; channelCount: [number, number];
  issues: { kind: 'count' | 'order' | 'grouping' | 'name' | 'language'; track?: number; detail: string }[] };
```
Reported most-serious first, each kind only when the ones above it are clean: `count`
(then nothing else), `order`, `grouping` (same channels, same order, contained
differently), and — only when the grouping matches — `name` / `language` per track.

### Tools: how the desktop client derives data from files

`sql/014` + `sql/015`, rules in the twelfth shared contract file,
**`src/contract/tools.ts`**, and `test/tools.ts`. A TOOL is code compiled into the
desktop client: `file_drop`, and `resolve` (the Resolve timeline tool, below; later
QC). **The server
never runs one and never sends anything to execute.** Its whole knowledge of a
tool is that file plus one column, `tables.tools`, which for File drop holds a
RECIPE:

```jsonc
// tables.tools — written by table.update { tools }, replaced WHOLE, admin-only
{ "file_drop": { "steps": [
    { "analyzer": "filesystem",                                        "map": { "path": "<fieldId>", "name": "<fieldId>" } },
    { "analyzer": "filesystem", ...                                    "map": { "manifest": "<fieldId>" } },   // required, with path
    { "analyzer": "ffprobe",   "runs_on": { "media": ["video", "audio"] }, "map": { "width": "<fieldId>" } } ] } }
```

- An **analyzer** is one compiled unit of derivation, declared in `tools.ts` with
  the program it runs (or built in), a one-line `how`, a default `runs_on`, and its
  outputs: `filesystem`, `sequence`, `imf`, `ffprobe`. A step may say
  `when: "manual"`: it is skipped at the drop and run from the record (▶ in the
  tray; `runManualStep` → `analyze_path`) as one undoable `record.update`.
- **Hashes are NOT recipe steps** (Nov 10; sql/021 took them out of stored recipes,
  `toolsProblem` refuses one). There is nothing to enable or map. Every hash lives
  in the record's MANIFEST, per file — `hashes.<algo>` on a single file, on each
  member of a bundle or channel set; a sequence is not hashed — written through
  the Manifest field the filesystem step maps, which File drop therefore REQUIRES
  beside Path (`REQUIRED_BY_TOOL`; enabling the tool creates both fields). No hash
  has a column. **Nothing is hashed at a drop** (Nov 23 — a hash of a large file
  off the NAS is ten minutes of reading, whatever the algorithm): md5, xxh3 and
  sha256 (`CHECKSUMS`) run by hand from any record of a File-drop table — ▶ on its
  Manifest field, `runChecksum` — as one undoable `record.update`.
- **The fingerprint is size + modified date** (Nov 23; `contract/fingerprint.ts`).
  The desktop's classifier writes a `stat` into every manifest — `{ files, bytes,
  modified }`: the file count, the total bytes, the NEWEST modification time (unix
  seconds; modified, not created — creation time is unreliable over NFS/SMB and a
  copy gets a new one). A file dropped ONTO a record is compared by it
  (`compareFingerprints`, 2 s of tolerance on the date) and the result is always
  put to the person in a before/after dialog: looks the same at another path →
  "Update path?" (name and path only; details and hashes kept); differs, or cannot
  be told → "Replace file info?" (the recipe runs again; the manifest is the new
  file's, so the old hashes go). Same path, size and date → "nothing to update",
  no dialog. A manifest from before Nov 23 has no stat: it compares on size alone
  and the dialog says so.
- **A stored hash always describes the recorded file**: a checksum is refused when
  the file at the path no longer has the record's size / date / count — by the
  shell before it reads (`analyze_path`'s `expect`), and again by the page on what
  came back (`changedSinceRecorded`).
- **Order at a drop**: file by file, the recipe's steps in order (`followUp`).
  Nothing reads a whole file, so nothing waits behind one.
  Each that runs a program offers its version as an output (`ffprobe.version`) —
  provenance a table may keep per record. The desktop's handshake reports which
  analyzers a build has and their versions.
- A **recipe** is an ordered list of steps. `runs_on` (media class and/or kind;
  absent = the analyzer's default; `{}` = everything; `other` is the media class
  everything unrecognised falls into, so nothing is unreachable) says what a step
  applies to. `map` is output key → field id. Steps run in order and do not feed
  each other: a list, not a DAG, and DATA, not a script.
- **Validated on write** (`toolsProblem`, the same function the editor runs before
  queueing): each step's analyzer and each mapped output must exist by name; each
  mapped field must be on THIS table and of a type that accepts the output (`text` →
  text or long_text; `number`, `date`, `checkbox`, `file_path`, `dimensions` → the same; `select` →
  select or text; `structured:<shape>` → a structured field of that shape); `path`
  on a `filesystem` step must be mapped; two DIFFERENT outputs may not share a
  field. Strict objects — an unknown key is a 400. `{}` disables everything.
- **No foreign keys**, by the precedent of views and sections: `field.delete` does
  not rewrite the recipe, `resolveMap` skips an id that no longer resolves when the
  recipe runs, and undoing the delete heals it. `table.delete` captures the column
  like any other; restore brings it back.
- `GET /api/schema` returns `tools` on every table. An older client ignores it.
- `describe(recipe, fields, versions)` renders a recipe as sentences ("If video or
  audio: ffprobe 7.1 → Width → Width…") — the Summary view of the editor.
- **Tools write ORDINARY mutations** — `record.create`, `record.update`, `link.add`
  in the same `POST /api/mutate` batches the web app sends — so undo, the stream,
  History, scope and validation apply to tool-written data unchanged, and a script
  with a login token can do the same job.

**The Resolve timeline tool** (`resolve`, Oct 26; RESOLVE-BRIEF.md; `test/resolve.ts`).
Run by hand from ONE record ("Ingest info from Resolve…"), it writes what the
running Resolve says about one timeline onto that record. Its recipe is a single
step, `{ "resolve": { "steps": [{ "analyzer": "resolve", "map": { … } }] } }`:
exactly one step, no `runs_on` / `when`, nothing required.
Every analyzer belongs to one tool (`Analyzer.tool`); naming another tool's
analyzer is a 400. Outputs: `resolve.version`, `project`, `timeline_name`,
`dimensions` / `width` / `height`, `frame_rate`, `drop_frame` (→ checkbox),
`start_timecode`, `end_timecode` (exclusive), `duration`, `duration_frames`,
`audio_tracks` (→ a `timeline_audio` field), `audio_layout` (derived, → an
`audio_layout` field), and `audio_files` — the first output of type **`link`**: the
clips' paths, linked to records of the field's target table whose path matches
EXACTLY; never creates a row, and never REMOVES a link (the field is the owner's
general Inputs; a link made by hand survives an ingest). A `link` output may go
into any link field and nothing else. Two tools may map the same field (each runs
by a separate act). **`contract/resolveLinks.ts`** holds the two rules around it:
`inputWarnings` — which linked files to mark ⚠ (audio by the target's Media column
else the extension, and not among the record's `timeline_audio` clip paths; no
tracks value → no marks), surfaced through `derived.fieldVerdicts` / `pillWarning`
as the compare engine's mark — and `conflicts`, the overwrite dialog's list (a
field that is empty or already equal is not a conflict).

**`raw_dump`** (Oct 17): an ffprobe output carrying the whole of
`-show_format -show_streams` as pretty-printed JSON, for a `long_text` field
(`+ field` makes one) — the fallback for anything the named outputs do not carry.
SINGLE FILES ONLY: a sequence's first frame or a channel set's members get none
(probe.rs). A desktop rebuild is needed to produce it.

### Vocabularies: choices that live in the code

`src/contract/vocab.ts`, `test/tools.ts` T1b/T2d/T5c. A select field may bind to a
built-in list instead of storing choices: `options.vocabulary = "video_codec"`
(`field.create` / `field.update`; an unknown list, or a bound select that also
carries `choices`, is a 400). Bound, its choices are READ FROM THE CODE each time
(`choicesOf` in values.ts — the one place choices are read, used by validation, the
grid editor, filters, reports and the compare engine), so every bound select — on
Files, on Deliverables — agrees and grows with the list, and nobody can add a
near-duplicate through the UI. Values are validated against the list at write.

Six vocabularies (Oct 15), one machine (`lookup(vocabulary, raw)`): an entry names
the RAW keys it constrains with the spellings it accepts for each (case-insensitive;
a trailing `*` matches a prefix, `""` matches the key being absent); an unlisted key
is a wildcard; the MOST SPECIFIC match (most listed keys) wins — so `{ codec: 'h264'
}` gathers every H.264 profile while `{ codec: 'prores', profile: '4444 XQ' }` keeps
ProRes profiles apart. No match → nothing, never a guess. `ambiguities()` must be
empty across every list (tested).

| vocabulary | raw keys (ffprobe) | e.g. |
|---|---|---|
| `video_codec` | `codec_name`, `profile` | prores / 4444 XQ → "ProRes 4444 XQ" |
| `audio_codec` | `codec_name` of the first audio stream | pcm_s24le → "PCM"; eac3 → "Dolby Digital Plus (E-AC-3)" |
| `container` | `format_name`, the ftyp `major_brand`, the extension | the QuickTime family + "qt  " → "QuickTime", + isom/mp42 → "MP4"; matroska,webm + .mkv → "Matroska" |
| `color_primaries` | `color_primaries` | bt2020 → "Rec. 2020", smpte432 → "P3-D65" |
| `color_transfer` | `color_transfer` | smpte2084 → "PQ (SMPTE 2084)", arib-std-b67 → "HLG" |
| `color_matrix` | `color_space` | bt2020nc → "Rec. 2020 (non-constant)" |

The ffprobe analyzer's canonical outputs (`codec`, `audio_codec`, `container`,
`color_primaries`, `color_transfer`, `color_matrix`) are derived ON THE CLIENT
(`withVocabulary` in fileDrop.ts, so each table exists once) from the raw outputs
(`video_codec` + `codec_profile`, `audio_codec_raw`, `container_raw` + `major_brand`
+ the unit's extension, `color_*_raw`); an unknown value writes nothing canonical
and is reported with the raw values — only to a table that maps the canonical
output — which is how a list learns. A canonical output maps into a select bound
to the same vocabulary, a text field, or (Oct 17) a **link field** — see
"Vocabulary tables" below. Every list, entry and accepted spelling is rendered in
**`VOCABULARIES.md`**, generated from the code by `npm run vocab:doc`; `test/tools.ts`
fails while that page is behind. Two ffprobe selects are inline
lists, not vocabularies: `chroma` (4:4:4 / 4:2:2 / 4:2:0 / 4:1:1 / RGB /
Monochrome) and `color_range` (`legal` / `full` — ffprobe's tv / pc, named as a
spec names them; a Range field made before Oct 15 has choices tv / pc and refuses
the new names until its choices are edited).

### Vocabulary tables: the list as rows the owner maintains (Oct 17)

`resolveRow` / `splitAliases` / `rawSpelling` in `src/contract/vocab.ts`;
`routeLinks` / `vocabularyLinkFields` / `vocabRowsOf` in `src/client/tools/fileDrop.ts`;
`test/tools.ts` T1d, `test/filedrop.ts` F6f, `test/vocabtables.ts`. The owner's
reasons: a vocabulary has to be SHARED between the spec side (Deliverables) and the
file side (Files) — two selects each own their choices, one table both link to cannot
disagree — and a real project wanted "MXF OP1a" vs "MXF OP-Atom", which no built-in
list had. The built-in lists stay as the NORMALISER; the table holds the names.

- A canonical ffprobe output may be mapped to ANY link field (`fieldAccepts`; the
  server's `toolsProblem` agrees). Only vocabulary outputs: `media` or `kind` into a
  link is still refused. The link's target table is the vocabulary, whatever it is
  called; a **`single`** link is the sensible shape (the convert action makes one).
- At the drop (and a manual run), the client loads the target tables, then per
  record and per link-mapped output finds the row (`resolveRow`), case-insensitively:
  1. the row whose primary text IS the canonical name; else
  2. a row whose **Aliases** column lists the canonical name; else
  3. a row whose Aliases list the raw spelling (`rawSpelling`: the raw values joined
     by " / ", exactly as the notice prints it — "prores / Something New") or any
     single raw value — which is how the table teaches the drop what the code does
     not know, with no patch.
  The Aliases column is a `text` or `long_text` field with key **`aliases`**
  (`ALIASES_KEY`); one alias per line, or comma- or semicolon-separated. No column:
  only rule 1 applies.
- Found: a `link.add` in the same run as the values (same batch, same `via`, same
  undo), after a `link.remove` of whatever else the field held — a re-drop
  **replaces**, as it overwrites a select, single or not. Not found: no link, and
  one notice naming what to add ("Containers has no row named “MXF” — add one, or
  give a row the alias “MXF”"; or, with no canonical name either, the raw spelling
  to paste). A tool never creates a row. The vocabulary's own "not in the list"
  notice is not repeated for an output a link field has already spoken for.
- The link renders as a pill like any link, compares with `sameRecord` /
  `sameSet` (links into the same target table on both sides; `rulesFor`), seeds,
  filters, groups, and is walked by reports — nothing new there.
- **Converting an existing select** (a select's ⚙ → "convert to a link…",
  `convertSelectToLink` in schemaActions.ts): one synchronous run — a new table
  ticked `utility` with `Name` (text) and `Aliases` (long text), one row per choice
  (a bound list's whole list, in order) plus any stored value that is not a choice;
  a `single` link named as the select was, key `<key>_2` (keys are immutable and the
  select keeps its own), placed in the select's section right after it, with its
  backlink face on the new table; `link.add` per record by value; the File drop
  recipe's output that wrote the select re-pointed at the link where
  `fieldAccepts` allows. The select stays as "<name> (old select)" until deleted
  (compare pairs and views that name it still do). One Ctrl+Z undoes it all — which
  needed `history.ts` to invert `table.update { tools }` (and `{ utility }`); it
  had inverted neither.

### Utility tables: `tables.utility` (Oct 17)

`sql/018`. `table.update { utility: boolean }` (admin), read back on every table
from `GET /api/schema` and on the stream. NAVIGATION ONLY: `isUtilityTable` (the
client's one test, already true for boards, reports and junctions by kind) folds the
table under "show N utility tables" in the tree with a "utility" tag, and keeps it
out of the pickers that choose a data table (new junction). Links, the link picker,
the command palette, reports, scope and the file drop see it as any table. A tick
in Table settings on an ordinary table; the convert action sets it. Undo restores
the previous value.

**`via` — who wrote a batch.** `MutationRequest.via` is an optional tag
(`^[a-z][a-z0-9_]{1,39}$`, e.g. `file_drop`) stored on the log row
(`mutations.via`), echoed on every stream event (**absent, never null**, when there
was none — an older strict parser still passes) and returned by `GET /api/undoable`,
which History shows as "via File drop". One tag per batch: the client store groups
its flushes by tag rather than mixing a tool's writes into a hand-edit batch. The
tag is provenance, not permission — an unknown tag is accepted, so a script may
name itself. Only editors and admins can write at all, as before.

**The desktop client that runs the tools** is in `src-tauri/` (DESKTOP.md). It talks
to this API exactly as the browser does — same origin, same cookie — and adds
nothing to it; the only new surface is on the CLIENT side (`window.__TAURI__`).

**Client rule, not wire:** `store.mutate(m, { via, undoable: false })` for a tool's
FOLLOW-UP writes (the probe facts and hash that arrive after a drop). They are not
Ctrl+Z steps of their own, so undoing a drop deletes the records it created, probe
results and all, in one step (`test/tools.ts` T4).

### Canvas: arrows and linking

A drawn arrow anchors to the CARD (whichever edges face), never to a field's row. Arrow
display modes (always / focus / off) and the per-relationship list are browser-local,
never written.

Linking from a card's ⊕ handle is a CLIENT convention over the ordinary mutations —
nothing new on the wire. Which field a drag writes is decided by
`src/contract/canvasLink.ts` from the two records' tables: one link field between them
→ `link.add` on it (a `single` field: `link.remove` of the old one in the same batch);
several → the user is asked; a junction → `record.create` + two `link.add` in one batch,
as its column does. A new record made from the handle's menu is `record.create` +
`link.add` + `placement.add` in one batch.

### Canvas defaults

`canvas.update { config: { cardFields, defaults? } }` — `defaults` is
`[{ tableId, recordId }]` (≤ 20): records that everything CREATED on this canvas gets
linked to. **`canvas.update` replaces the config whole — always send the merged
config**, or `cardFields` and `defaults` wipe each other. No foreign keys: a default
whose record is gone is skipped.

Like scope and grouping, this is a CLIENT convention: the new record's `record.create`
is sent with `link.add`s in the same batch. The field used is decided by
`defaultLinkField` (`src/contract/canvasConfig.ts`): the table's only link to the
default's table; or, if several, the one flagged `membership`; if still ambiguous the
table is skipped (and the canvas says so). A script wanting the same behaviour sends
the same links. It REPLACED "a board inherits from its record's membership links".

### Link cardinality — from either side

A link field's `options.single` means its HOLDER links to at most one record (an
Edit has one Work). `options.single_target` is the same rule from the other side: a
TARGET is linked from at most one record (a File is the output of one Edit) — what a
backlink's ⚙ shows as its own "single". Both are enforced on `link.add` (a second row
is refused); the client replaces instead — `link.remove` + `link.add` in one batch —
from whichever face the edit is made. Neither touches rows that already exist.

### Canvas stacks

`canvas.update { config: { cardFields, defaults?, stacks? } }` — `stacks` is a list
(≤ 40) of `{ id, tableId, name?, filters, sort, x, y, w, collapsed }`: a saved view
PLACED on the canvas (`src/contract/canvasStack.ts`). `filters` and `sort` are the
view contract's own entries (`src/contract/views.ts`), so a stack can say what a
view can — including the `is` op, new with stacks: `{ fieldId: <link>, op: 'is',
value: <recordId> }` keeps the records linked to THAT record (identity, where
`contains` matches the label's text). The same merge rule as `defaults`: send the
whole config.

Which cards are IN a stack is on the placements: `placement.add` / `placement.update`
take `style: { stack: <stackId> }` (presentation only, like the column). The rules
are the CLIENT's, as defaults are — a script sees them as plain placements:

- a matching record with no card on the canvas is placed into the stack by any
  client that has the canvas open (`placement.add` with the style; not an undo step)
- a matching record already placed BY HAND is left alone; the stack counts it as
  "elsewhere" and gathers it only when asked (`placement.update` with the style)
- a stacked record that stops matching keeps its placement, drawn dimmed in the
  stack, until it is removed or taken out (`style` without `stack`)
- the first `STACK_MAX` (200) matches are placed; the frame says when there are more
- removing a stack unplaces its cards; "break out" keeps them (the style is dropped
  and their positions written to where the stack drew them)

`placement.update { w: null }` / `{ h: null }` now means "back to auto-size"
(it used to be dropped). A placement with no `w` is as wide as its name
(`src/client/canvas/cardLayout.ts` `defaultCardWidth`, 240–720px).

`field.create` without a following `field.update { position }` now APPENDS the field
(position = last + 1). It used to be 0, which let a new field tie with — and, sorting
alphabetically, displace — the table's primary field.

### Comparing links (the comparison engine)

`field.options.compare = { pairs: [{ from, to, rule, params? }] }` on a **link**
field, validated by the server (`src/contract/compare.ts`, `compareConfigError`):
`from` a field of the link's table (what was FOUND), `to` a field of the target
table (what is EXPECTED), `rule` legal for the two types (`rulesFor`):

| types | rules |
|---|---|
| text/select ↔ text/select | `equals` (`params.caseInsensitive`) |
| checkbox ↔ checkbox | `equals` |
| date ↔ date | `equals`, `onOrBefore`, `onOrAfter` |
| number ↔ number | `equals`, `within` (`params.tolerance`, required), `atLeast`, `atMost` |
| link ↔ link (same target) | `sameRecord`, `sameSet` |
| audio_layout ↔ audio_layout | `layout` |
| text ↔ video_layout | `startsAt` — the file's start timecode is where the layout's FIRST ITEM starts, compared as frames at the layout's base; a `;`/`:` separator that disagrees with the layout's drop-frame is a difference; no pinned start → `unspecified` |
| number ↔ video_layout | `rate` — the file's frame rate (3 decimals) is the layout's |

The two `video_layout` rules make the spec's layout the ONE source of truth for
what a file can only report as plain values; one layout field pairs with both. They
never seed (`seedValues` skips them): a file's timecode and rate are ffprobe's evidence.

A **junction column** (sql/016 — the "Delivery" backlink on Files) can carry the
same `compare` config: `from` a field of Files, `to` a field of the OTHER end's
table (Deliverables), evaluated once per pair row the file is in. An ordinary
backlink cannot compare. Both kinds of edge feed one engine: a table may have
comparing links (Deliverable → Spec) and comparing junction columns (File → its
deliverables) side by side, and the ✓/⚠ beside a field merges every verdict.

Results are DERIVED, never stored (`compareRecords`): per pair `match` / `differ` /
`missing` (owner empty, target not) / `unspecified` (target empty, owner not — skipped,
not failed) / `blank` (both empty — nothing to check; a pass, drawn neutral). `same` is
true when nothing is `differ` or `missing`.
**`POST /api/compare`** `{ linkFieldId, ownerId, targetId }` → the same result;
`linkFieldId` may be a comparing link or a comparing junction column; 400 if the
field is not comparing or a record is from the wrong table.
Seeding (`seedValues`) is the pair list run backwards: the client writes
`record.update` + `link.add`s in one batch. See `COMPARE-BRIEF.md`.

### Kanban boards, and "single" link fields

`ViewConfig.kanban?: { fieldId }` — present means the view is a BOARD: one column
per value of `fieldId`, plus "(none)" last; a drag MOVES a card. `fieldId` must be
SINGLE-VALUED — a select, or a link with `options.single` — so every card is in
exactly one column (`canMakeColumns`). Columns are computed client-side by
`kanbanColumns` (`src/contract/views.ts`); nothing new on the server. The view's
filters, sort and hidden fields still apply. A board whose field stops qualifying
(its "single" tick removed) falls back to the grid.

`field.options.single = true` on a **link** field: at most ONE link per record. The
server refuses a second `link.add` (400); a replacement is `link.remove` + `link.add`
in one batch, which every client path does (`src/client/links.ts`). Records that
already link to several are left alone — only adding is refused.

### System fields: Created and Created by

Every table has two read-only fields with NO row in `fields` and no migration
(`src/contract/systemFields.ts`): **Created** (`records.created_at`) and **Created by**
(the creator's name, from `records.created_by`). `GET /api/tables/:id/records` returns
`created_at` and `created_by_name` beside each record; the client folds them into
`data` under the reserved keys `_created_at` / `_created_by` and synthesises a
FieldRow per table per field, whose id is the table's uuid with its last group replaced
(`…00000000c7ea` / `…c7eb`) — stable and uuid-shaped, so a saved view can sort or
filter by it. On any write the server STRIPS reserved keys (a client cannot forge a
creation date), refuses `field.create` with a system type or a key starting with `_`.
They appear last in field order, in the grid, tray, cards and reports; nothing edits them.

### The built-in Grid view

Every table has a permanent default view, "Grid": first in the list, not deletable
or renamable, never a board, but with its own saved sort/filter/hidden fields. Its
view row has **the table's own id** (`view.create { id: tableId, tableId }`), created
lazily on first use; that is how a client recognises it, with no flag in the config.

### View grouping

`ViewConfig.groupBy?: fieldId[]` — at most two, outermost first; optional, and
absent means "not grouped" (every view saved before it existed). Grouping itself is
client-side and pure: `groupRows` in `src/contract/views.ts` turns an already
filtered and sorted list into headers interleaved with rows. A multi-valued field
(a link to two records, a multi-select) groups by the COMBINATION, so a record is
in exactly one group per level. Nothing about grouping is enforced by the server.

### Records inherit the context they are created in (client convention)

Not a server rule — a record is still `record.create` plus `link.add`s, sent in one
batch. The client's `createRecord` (`src/client/scope.ts`) adds, in the same batch:
the scoped project (membership), the value or links of the GROUP the record was
added under, and — for a record created on a canvas — links to that canvas's DEFAULTS
(see "Canvas defaults"). A script that wants the same behaviour sends the same links.

### Scope

Rules in the ninth shared contract file, **`src/contract/scope.ts`**. Scope is a way
of LOOKING: it lives in the browser (and the URL), is never written to the
database, and changes nothing for anyone else. What the server knows about:

- **`field.options.membership = true`** on a **link** field: "a record of this
  table BELONGS to the record it links to". Validated on `field.create` and
  `field.update`: link fields only, and **at most one membership field per table
  per target table** (400: "a table belongs through ONE field"). Scope uses ONLY
  flagged fields — never "any link to Projects" — and only DIRECT membership.
- A section's `scope_table_id` / `archived_field_id` (see Sections) say what a
  section is scoped by and which checkbox marks a scope record archived.
- **`GET /api/search`** takes `scopeTable=<tableId>&scope=<recordId|none|>`
  `&archived=<id,id>&showArchived=1`. With a scope table given it (a) leaves out
  records whose EVERY membership is to an archived record (unless `showArchived`),
  and (b) for a record/none scope, RANKS members first and marks every hit
  `inScope: true|false`. It never drops a hit for being out of scope. Without
  `scopeTable` it behaves exactly as before.
- Address: `?sc=<recordId|none>`.

Everything else — filtering the grid and the canvas picker, auto-linking records
created inside a scope (`record.create` + `link.add`, one client-side undo step),
narrowing the link picker — is the client applying that rule to tables it has
already loaded. There is no scoped LOADING yet; deliberately (rule 3 in the file).

### Reports: a report IS a record

`sql/013`, rules in the twelfth shared contract file, **`src/contract/reports.ts`**;
the design is REPORTS-BRIEF.md. `table.create` takes **`kind: 'report'`** — "a table
of reports" — exactly as `'canvas'` makes a table of boards. Every record in such a
table is a report; the app makes it with a Name and a **`structured` field of shape
`report`** that holds the definition. `kind` is set at creation and cannot be changed.

- **A definition is `ReportDef`**: `{ v: 1, root }`, a tree of levels — each with
  `fields` (explicit columns), `filters`/`sort` (the grid's, verbatim), `rollups`, and
  `children`, where a child names the link fields it descends through (`via`, one or
  more into one table, each optionally role-labelled) and may be `pins`-ed to an
  ancestor level. Field ids everywhere, never keys, so renames never break a report.
- **Through a junction.** Two tables joined by a junction (Files ⇄ Deliverables
  through "Delivery") have no link field between them; the relation is the pair
  rows. A `via` may name the **junction column** on the parent's table — the backlink
  that mirrors the junction's endpoint, the same field the grid, the canvas and the
  comparison use — and the walk goes through the pair rows to the OTHER END in one
  level (`resolveVia` → `dir: 'junction'`), so `Works › Deliverables › Files` keeps
  its shape and Files can still be pinned to the Work. Such a level may carry
  **`pair: { fields, filters }`** — fields of the junction table (its status, its
  notes) shown beside each record and filtered on ("only Accepted"); a rollup over
  it may test or read them too, so "satisfied" is
  `countWhere files where Delivery › Status = Accepted`, derived, never stored. A node
  reached this way carries `pair: { id, tableId, cells }`; its section,
  `pairTableId`. A record with several pair rows at one level appears once, with
  its first row (under a pair filter, its first passing one). `pair` needs EVERY
  `via` of the level to go through the same junction; an ordinary backlink is not
  a `via` (name the link it mirrors). Descending into the junction TABLE by its
  endpoint link still works, for a report about the pairs themselves.
  **A pin may go through a junction too** (`resolvePin` → `dir: 'junction'`): name
  the junction column on the level's table or on the ancestor's — both say the same
  thing — and the record must be PAIRED with that ancestor record. That is the same
  report turned round, `Deliverables › Works › Files`: Files reached by `Files.Work`,
  pinned to the Deliverable by its Delivery pair. A level with plain links and ONE
  junction among its pins reads its `pair` from that pin (the row joining the record
  to the pinned ancestor); a via through a junction takes precedence, and two
  different junctions among the pins give no pair.
- **Validated twice on write.** `contract/values.ts` parses the shape (the same
  parse the record tray's JSON editor runs); then the server runs
  **`reportDefError`** against the whole schema: every table and field named must
  exist and belong to the level it is used on, every `via` must connect to the
  parent and land in one table, every pin must name an ancestor through a link
  that joins the two tables, every rollup must be over a direct child with a field
  of the right type (the child's, or its pair's), every pair field must belong to
  the one junction the level goes through. Any failure is a **400** naming the level
  and the reason. The server reads `tables.kind` and `tables.junction` for this.
- **Nothing else is stored.** A report is derived when opened — `runReport` in the
  contract, pure, on the client over loaded tables, scope filtering only the root
  level. Read-time is lenient: a deleted field or link named by a definition is
  skipped, as a view skips a deleted sort field, so a schema change never bricks a
  report and undoing the delete restores it.
- **Opening a report** is a view of the app — `#/<section>/report/<recordId>`,
  the third view beside table and canvas — drawn by `ReportView.vue` from
  `runReport` over the store, so it updates live as records and links change. The
  tree lists a section's reports under "Reports", after its canvases; "+" makes one
  (and a "Reports" table first, if the section has none). The outline
  (`ReportOutline.vue`) draws each section as a table — record, role, the pair's
  fields (through a junction), the level's fields by name, its rollups by label —
  with child sections nested under each row. A section has at most ONE line above
  its rows: the header row, whose first cell is the section's own label and count,
  drawn only where it says something — when the level has columns to name, or when
  its node has several child sections to tell apart; a lone column of names has
  none (the view's first line, "Deliverables › Work › Files", names the levels, and
  the bar counts the root). Columns hug their content, and every section of a level
  ends in an invisible sizer row holding the level's longest texts, so they all get
  the same column widths;
  an empty section is one line, "— no files —". Clicking a row opens that record in
  the tray; "definition…" opens the report's own record. The grid cell summarises a
  definition structurally ("3 levels, 2 rollups").
- **The editor** (`ReportEditor.vue` → `ReportLevelEditor.vue`, one per level) is
  what the record tray shows for the report field: every choice is a pick from the
  schema — the root table; for a descent, the link fields that connect to the parent
  (forward on the parent, or pointing at it), each with a role box, narrowed to one
  landing table once the first is ticked — a junction column is offered as
  "Delivery ⇄ Files · through Delivery", and a level reached that way gets a `pair`
  block (the junction's own fields as tick boxes, "+ pair filter"); pins offered
  from the links joining the level's table to an ancestor above the parent, and
  from the junctions doing so ("Deliverable ⇄ paired through Delivery", once per
  junction — a level pinned that way gets the `pair` block too); a second level
  says it has nothing to pin to; fields as tick boxes; the grid's
  filter and sort rows; rollups over a direct child, with "where a field…" or
  "where its rollup…". Level ids come from table names (`files`, `files2`). It edits
  a draft, validates it live with `reportDefError`, and **Save writes once** (one
  mutation, one Ctrl+Z); a half-built draft cannot be saved. "edit as JSON…" remains
  the escape hatch.
- Exports and snapshots are later steps of the brief; a snapshot will be an
  `attachment` value on the same record.
- The `report` shape is not offered by the field form; only a table of reports
  makes one.

### Boards: a canvas IS a record

`table.create` takes an optional **`kind: 'canvas'`** — "a table of boards". Every
record in such a table IS a canvas (`sql/010_boards.sql`). `kind` is set at
creation and cannot be changed.

- **Create a canvas:** `record.create` in a boards table. **Delete one:**
  `record.delete`. **Rename one:** `record.update` its primary field — a board has
  ONE name. `canvas.create` and `canvas.delete` are **retired**: still parseable
  (old log rows must replay — `test/stream.ts` §10) but refused with a 400 naming
  the replacement.
- **`canvases` is now only a board's STATE** (`viewport`, `config`), keyed by the
  record's id, and created **lazily** — by the first `placement.add`,
  `canvas.update` or `annotation.create` that targets the board. Those three
  refuse an id that is not a record in a boards table (`not a board`).
  `canvas.update` still accepts `name`/`description`/`position` from old log rows
  and ignores them.
- **Cascade, and the capture that mirrors it:** `canvases.id → records.id ON DELETE
  CASCADE`, then the original `placements`/`canvas_annotations → canvases`. So
  `record.delete` on a board, and `table.delete` on a boards table, capture the
  board's state, the cards ON it and its annotations (`grabBoards` in
  `capture.ts`); restore inserts `canvases` AFTER `records`. `test/undo.ts` §9b
  goes red if that capture is removed.
- **`GET /api/canvases`** → every board: `[{ id, table_id, data, config, viewport }]`
  (the record plus its state, defaults if it has none yet).
  **`GET /api/canvases/:id/scene`** is 404 only if the id is not a board; a board
  with nothing on it is an empty scene. The scene's `records` include the board's
  own record, since its name lives there.
- A board can be **placed on another board** like any record. Filing under a
  section is table membership; scoping to a project will be an ordinary link on
  the board's record. Neither needs anything canvas-specific.

### Records that have a canvas: `tables.record_canvases` (Nov 10)

`sql/022`. `table.update { recordCanvases: boolean }` — a tick in Table settings,
"records have a canvas" — on a table of kind `records` only (refused elsewhere:
`only an ordinary table…`). Read back on every table as `record_canvases`. It is
for a table where every record gets a canvas anyway — **Works**: a Work IS its
canvas, instead of a Work plus a board named after it.

Why a flag and not `kind: 'canvas'`: the kind also makes a table a navigation
utility (folded in the tree, left out of the junction / report / calendar pickers,
no desktop tools), and Works is data. With the flag the table changes in exactly
these ways and no others:

- **Server:** `ensureBoardState`, `loadScene` and `GET /api/canvases` accept a
  record of such a table wherever they accepted a record of a boards table. Storage
  is unchanged (`canvases.id → records.id`, state row made lazily), and so is the
  delete cascade and its capture — `grabBoards` keys on the record's id, not on the
  table's kind (`test/undo.ts` §9).
- **Client:** `hasCanvases(table)` (state.ts) is "boards table OR ticked";
  `isBoardsTable` stays the pure kind. The tree's Canvases list is every record of
  every `hasCanvases` table in the section, after the scope filter — so every Work
  is listed, placed-on or not. App.vue loads those tables up front, because the
  scope filter reads their membership links.
- **Its canvas defaults to itself:** on the canvas of such a record, new records
  are linked to that record (through `defaultLinkField`, like a saved default). It
  is derived, never stored in `config.defaults`; the bar shows it as a dashed chip
  marked "this canvas" and the bar's switch turns it off.
- **A double-click on its card opens the record tray**, as for any data record (a
  board's card opens the board). Its canvas is opened from the tree.
- **"+ canvas"** still makes a record in a BOARDS table: a new Work is made in Works.
- **Unticking** hides the canvases and refuses to start new ones; state and
  placements already stored stay, and are back when the box is ticked again.

Not done here: moving an existing board's contents onto a Work (the owner does
that by hand), and an "open canvas" button on the card, pill or tray.

### Sections

The app's navigation. `GET /api/sections` →
`[{ id, name, description, icon, color, table_ids, scope_table_id, archived_field_id, position }]`.

| Mutation | |
|---|---|
| `section.create` | `{ id, name, description?, icon?, color? }` |
| `section.update` | any of `name description icon color position`, plus `tableIds` (replaced WHOLE, in display order), `scopeTableId` and `archivedFieldId` (both nullable — `null` clears) |
| `section.delete` | `{ id }` — destructive, captured, undoable. Deletes the section ONLY. |

Admin-only, like schema changes. **A section is navigation and nothing else**: it
decides which tables and canvases the pickers and the home page offer, and which
results the palette ranks first. It does not filter data, links and lookups cross
sections freely, and it is **not a permission** — every table stays reachable
through "Everything" (`#/all/…`), the palette, and any link.

- A table may be in several sections, or none. `table_ids` has no foreign keys:
  an id that no longer resolves is skipped on read, so deleting a table needs no
  fix-up and undoing that delete puts it back in its sections.
- `scopeTableId` must be one of the section's own tables; `archivedFieldId` must be
  a **checkbox** field on that table. Both are checked against the row as it will
  be after the update, so they can be set together. Clearing the scope table
  clears the marker. (The scope FEATURE that uses them is not built yet.)
- **Canvases need nothing here.** A canvas is a record in a table of boards (see
  "Boards" below), so a section's canvases are simply the boards in its tables.
  (`config.sectionId`, which existed for one day in 009, was removed by 010.)

### Field sections: a table's fields, grouped for the record tray

`sql/017`, **`src/contract/fieldSections.ts`**, `test/fieldsections.ts`. Not the
navigation's sections above (those group TABLES in the tree): these group the
FIELDS of one table, for the full record view.

```jsonc
// tables.field_sections — written by table.update { fieldSections }, replaced WHOLE, admin-only
[
  { "id": "<uuid>", "name": "Video", "fields": ["<field id>", "…"] },
  { "id": "<uuid>", "name": "File system and raw", "folded": true, "fields": ["…"] }
]
```

- A field is in **at most one** section. Sections are shown in list order, a
  section's fields in ITS list order. The *unsectioned* fields are shown first,
  with no header.
- **A field no section lists goes with the field before it** in the schema's order
  (`fields.position`): at the start of that order, before any sectioned field, it
  is unsectioned; further down it is drawn in the section of the field before it,
  right after it (`groupFields`). So a field made by a script — last position,
  listed nowhere — shows at the end of the last section, not above everything, and
  the order drawn stays the order stored.
- `folded: true` is how the section **starts** in the tray for someone who has
  never touched it (absent = open; `false` is refused). Each person's own folding
  is kept in their browser (`client/sectionFolds.ts`, localStorage), not here.
- **Validated on write** by shape only (`fieldSectionsProblem`): unique section
  ids, a name, no field listed twice. **400** otherwise. It is deliberately NOT
  checked against the table's fields: like `tools`, a view's `order` and a
  navigation section's `table_ids`, there are no foreign keys — an id that resolves
  to no field of the table is skipped on read, `field.delete` does not rewrite the
  list, and undoing the delete puts the field back in its section. The schema
  editor writes only ids that exist, so a later edit drops stale ones.
- `GET /api/schema` returns `field_sections` on every table (`[]` when none).
- **`fields.position` is still THE field order** (primary, grid columns, cards).
  The schema editor keeps the two in step: an arrangement it writes lists every
  sectioned field and sets positions to the order shown — unsectioned, then section
  by section — in the same run as the `table.update`, so it is one Ctrl+Z. An edit
  that is not about order (a rename, "starts folded") writes no positions. It also
  appends a NEW field to the last section and takes a field made primary out of
  its section. **A script that writes `fieldSections` should set positions to
  match** (top first, then section by section): where the lists and the positions
  disagree about which plain-valued field is first, the stored position still names
  the primary, and Table settings warns that its next reorder would change it.
- **Where it shows**: Table settings (bars in the field list — add, rename, "starts
  folded", drag a field across a bar, drag a bar to move the section, remove) and
  the record tray (the unsectioned fields in a well, then a fold row and a well per
  non-empty section, then "Created"; a fold row counts the failing comparisons
  inside it, so folding cannot hide one; Enter and Tab walk the fields on screen).
  The grid and canvas cards do not draw sections. A table with none looks exactly
  as before.
- A custom layout of the full view (per view or per person) would be this same
  shape stored elsewhere, with this list as what "reset" returns to. Not built.

### Addresses

Client-side hash routes (`src/client/router.ts`) — nothing the server sees:
`#/` home · `#/all/<view>/<id>` · `#/s/<slug>-<sectionId>/<view>/<id>` · `?r=<recordId>`
opens that record's panel. The slug is decoration and ignored on parse, so links
survive renames. `<view>` is `canvas | table | schema | undo`.

### `rich_text` and `attachment` values

Rule in the eighth shared contract file, **`src/contract/richtext.ts`**: *a value
may REFER to a file; it may never CONTAIN one.*

- **`rich_text`** — a TipTap/ProseMirror document, stored as a JSON **object**
  `{ "type": "doc", "content": [...] }` (not a string; `long_text` is the plain
  string type and is unchanged). An image is
  `{ "type": "image", "attrs": { "assetId", "width", "height", "alt" } }` — **no
  `src`**; the renderer builds the URL from the id. Refused on write: a non-document,
  an image with a `src` or without a valid asset id, a `data:` URI in ANY
  attribute, a link whose target is not http(s)/mailto/tel/relative, and anything
  over 1 MB serialised. The node schema itself is not validated server-side.
- **`attachment`** — `["<asset id>", …]`, unique, at most 100.
- For both, **every asset id must exist** (`unknown asset: … — upload the file
  first`, 400). Upload with `POST /api/assets`, then write the value.
- The document is sent WHOLE on each save and replaces the previous value: last
  write wins. The editor saves on the way out, not per keystroke, and refuses to
  overwrite a value that changed since it was opened without asking.
- Sorting, filtering and quick search use the document's plain text
  (`richTextToPlain`); `/api/search` finds text inside notes too.

### Arrow style on a link field

`field.options.arrow = { color?: "#rrggbb", reversed?: boolean }` on a **link**
field, validated on write (`src/contract/arrows.ts`; anything else inside `arrow`
is a 400). It is on the FIELD so a relationship looks the same on every canvas.
`reversed` draws the arrowhead at the record that HOLDS the link — for a field
like "Previous version", stored on the newer record, the flow then reads
old → new. `field.update` replaces `options` whole, so send the link's
`target_table_id` along with it (the client merges; see `setArrowStyle`).
Which relationships are SHOWN on a canvas is not stored anywhere on the server.

The colour is also the colour of the relationship's **pills** — wherever its linked
records are shown (grid, tray, cards): the link field's own, the same on a backlink
that mirrors it, and for a junction's column the junction TABLE's colour, as its
arrows are (`derived.pillColorOf`). No colour set: the pill is neutral.

### Showing a link or backlink as a count

`field.options.count = true` on a **link** or **backlink** field (a junction's
column included): where a record gets one line — a grid cell, a board card, a canvas
card's row — the field shows one pill, "3 Edits" ("1 Edit" with the table's singular
name), instead of a pill per linked record; nothing at all for none. The record tray
always lists every one. Validated on write (`src/contract/pills.ts`): a boolean, and
a 400 on any other field type. It is display only — sorting, filtering, search,
lookups and reports read the same links. As with `arrow`, `field.update` replaces
`options` whole (the client merges; see `setCount`).

### Narrowing a link's picker: `match`

`field.options.match = [[<field on this table>, <field on the target table>], …]`
on a **link** field (max 8 pairs): what its picker offers FIRST. Each pair names two
fields that should agree — a file's `Work`, a deliverable's `Works` — and picking a
record for that link then lists the agreeing candidates alone, with "show all" a
tick away. Rule and validation are `src/contract/match.ts`:

- A side is **link-like**: a link, or a backlink (the fact "Works.Deliverables" lives
  on the Work; on Deliverables it is a backlink, and either may stand in a pair). The
  two sides must lead to the **same table**; the first is on the link's own table,
  the second on its target; the link cannot be matched on itself. Anything else is a
  400 — checked for pairs that are NEW in the write.
- A candidate **agrees** when, for every pair, the two sides share at least one
  record. A pair the starting record holds nothing for is skipped ("no opinion");
  if no pair has an opinion the picker does not narrow at all. If nothing agrees,
  everything is listed and the picker says so.
- It is a **default filter, never a constraint**: `link.add` does not look at it, so
  a script (or "show all") can link anything the field's target allows.
- A pair whose field is later deleted is inert, shown as broken in the field's ⚙ and
  removable there; pairs already stored are not re-validated, so the field's other
  options still save.

Set in the field's ⚙ ("match": one dropdown of the possible pairs —
`LinkMatch.vue`, `setMatch`). Applied by `LinkPicker` wherever a link field is
filled: the grid, the record tray, a link dropped on empty canvas. A junction's
`match` (below) is the same rule (`agrees`) between its two endpoint tables. As
with `arrow`, `field.update` replaces `options` whole.

### Backlink fields

The other end of a link, as a read-only field — seventh shared contract file,
**`src/contract/backlinks.ts`**.

```jsonc
{ "type": "field.create", "fieldType": "backlink",
  "options": { "source_field_id": "<a LINK field, on any table, whose target is THIS table>" } }
```

`Edits.inputs → Files` lives on the edit; a backlink on Files pointed at it shows
"Input to: OEV3, DCP v1". Validated on write (must be a link field, must point at
this table — the SAME table is allowed: "Previous version" ↔ "Next version").
Stores nothing; writing to it is a 400; computed on the client from links it
already holds; sortable and filterable by the linking records' labels; resolves to
"broken" if the source field is deleted, and heals if that delete is undone.
Not a paired second link field: that would be two copies of one fact.

### Junctions: a relationship that has attributes

**When to use one — and when a plain table is right** (decided Oct 25 2026, after the
calendar's Bookings could not be a junction). A junction is an ADJECTIVE ABOUT A PAIR:
one fact per pair, and both ends always exist — the status of this file for that
deliverable, the role of a deliverable on a work. Everything a junction adds (the
"Target › Verb" pill on both sides, the nested pair table in the tray, a report
walking through it in one level, unlink = delete the row) is only coherent because of
that. A NOUN that points at two things — a booking, a delivery event, anything with
its own dates, identity and lifecycle — is a PLAIN TABLE with two single links: it may
repeat for the same pair (two bouts of Color 01 on Duke), may lack an end for a while
(no computer assigned yet), and SURVIVES the deletion of either end (its link just
empties), where a junction row dies with its endpoints.

A table of kind `junction` (`sql/016`, **`src/contract/junction.ts`**, `test/junction.ts`,
`test/junctionui.ts`). Each record is one PAIR — this file, that deliverable — and
carries what the pair carries: a status, notes, any fields added. "Satisfied" is
never stored; it is "any row Accepted", a report's question — and a report walks
THROUGH a junction to ask it (Reports, "Through a junction").

```jsonc
{ "type": "table.create", "kind": "junction", ... }
// tables.junction — written by table.update { junction }, replaced WHOLE, admin-only
{ "a": "<link field on this table, single>",      // endpoint A
  "b": "<link field on this table, single>",      // endpoint B
  "status": "<select field on this table>",       // optional: the row's verb — its choices
  "match": [["<link on A's table>", "<link on B's table>"]] }   // optional, see below
```

Rules the server keeps (none fit a check constraint):

- **A row is whole or it is not.** At the end of every batch, each junction row the
  batch created or re-linked must link exactly ONE record through `a` and one
  through `b`. So a row is `record.create` + two `link.add` in one request (any
  order), or a 400 and nothing committed; `link.remove` on an endpoint is refused —
  taking a pair apart is `record.delete`, which undo restores whole.
- **One row per pair.** A second row linking the same two records is refused.
- **Rows die with their endpoints.** `record.delete` of a file (or `table.delete`
  of Files) deletes the junction rows that pair it with anything — captured, so
  undo brings back the file AND its pairs, links included. The client mirrors this
  in `applyMutation` for rows it holds.
- An endpoint link field cannot be deleted; delete the junction table.

**How pairs are made.** The endpoint tables get an ordinary `backlink` field each
(`source_field_id` = the junction's `a` / `b`); the app creates them with the
junction and treats a backlink that mirrors a junction endpoint as WRITABLE: the
"Delivery" column on Files shows pills `Texted Master › Uploaded` (from the other
end: `reel_10.mov › Uploaded`) — the other end first, its status after. "+" opens
the pair editor, a pill's ✎ changes the status, ⤢ opens the row, × deletes the
row. The other end is picked FIRST, so picking a deliverable this file already
pairs with edits that row instead of hitting the one-per-pair rule.

**`match`** narrows the picker: pairs of link fields, one per side, that SHOULD
agree (a file's Work, a deliverable's Works). A candidate agrees when every pair
shares at least one linked record — intersection, not equality, because a
deliverable may belong to every episode — and a pair the starting record links
nothing through is skipped. Agreeing records are offered alone, with "show all" a
tick away. A filter, never a constraint; nothing about it is enforced on write.

**On the canvas.** A junction column's row on a card is a port like a link row:
drag from it onto a card of the other table and the pair editor opens with that
end chosen, asking for the status; drop on empty canvas and it opens with its
picker, placing the chosen record at the drop. Each pair whose two ends are both on
the canvas is drawn as an arrow A → B keyed by the junction TABLE (its colour, the
legend as "Delivery (pairs)", the hide list), labelled when selected with the row's
status. Right-click: change the status, open the row, delete the pair (asks;
undoable). There is no "unlink" — the arrow is the row.

Labels: the label contract names a junction row by its primary field (the status),
which the client overrides with the composed form `reel_10.mov → Texted Master ›
Uploaded`; the server's far labels stay plain.

### Search

`GET /api/search?q=<text>&tables=<id,id>&limit=<n≤100>` →
`{ results: [{ record: { id, table_id, data }, label }], fuzzy }`

Every table at once, including ones the client never opened — which is why this is
a server read and the grid's own search is not. **Every whitespace-separated term
must appear somewhere in the record's VALUES** (not its field names), any order,
case-insensitive; `%` and `_` are literal. `tables` restricts it; `tables` with no
`q` lists those tables' newest records; neither gives `[]`. If nothing matches
exactly, a trigram word-similarity pass runs and `fuzzy` is true ("mastr" finds
"master"). Ranked: label starts with a term > label has a word starting with it >
label contains it > matched elsewhere; then newest. Backed by a `pg_trgm` GIN index
on an EXPRESSION (`007`), not a generated column — `restore` re-inserts rows using
the column list from `pg_attribute`, and a generated column cannot be inserted
into. The expression in `reads.ts` must match the index's exactly.

### Creating fields from a script: set the position

`field.create` carries no `position` (nor does `table.create`), so a new field
lands at position 0 — the FIRST column, and therefore (if plain-valued) the
table's new PRIMARY field, renaming every record in it. The schema editor follows every create
with a `field.update { position: max + 1 }` in the same flush; anything else that
creates fields (a script, an importer, the Tauri client) should do the same.
Defaulting it on the server was considered and rejected: clients apply the
`field.create` event locally with position 0, so a server-side default would
leave every client's column order disagreeing with the database until reload.

### Views

A view is `{ id, table_id, name, config, position }`, delivered with the schema
and written with `view.create` / `view.update` / `view.delete`. `config` is
validated against `ViewConfig` in **`src/contract/views.ts`** — the fourth shared
contract file — on both sides:

```jsonc
{ "sort":    [{ "fieldId": "…", "dir": "asc" }],            // applied in order
  "filters": [{ "fieldId": "…", "op": "contains", "value": "reel" }],   // ANDed
  "hidden":  ["<fieldId>"] }
```

Ops are a closed set: `contains eq neq gt gte lt lte has empty notEmpty`. Entries
name fields by **id**, so renames never break a view. `view.update` replaces the
config whole. A view is shared — changing a filter changes it for everyone, as a
streamed mutation. Semantics (natural sort, empties last in both directions,
`neq` matching empty cells, select sorting by choice order) live in `applyView`
in the same file, and are pinned by `test/grid.ts` G1.

`field.delete` deliberately does **not** rewrite view configs: entries naming a
missing field are ignored at read time, which means undoing the delete brings the
sort or filter back, and no schema change can brick a view.

`scene` only returns links whose **both** endpoints are placed on that canvas —
those are the only ones that can be drawn, so filtering server-side keeps the
client from reasoning about danglers.

`scene` also runs its five reads inside one `repeatable read` transaction and
reports the log position it was taken at as **`seq`**. Both matter:

- Without the transaction they were five independent snapshots, so a concurrent
  delete landing mid-read could return a placement whose record was already gone.
- Without `seq`, "refetch, then resume the stream" always has either a gap
  (resume too late, miss changes) or an overlap (resume too early, re-apply what
  the snapshot already contained). A self-dating snapshot removes the guess, and
  is what makes `resync` recovery exactly correct.

Both list endpoints are **bounded**. `unplaced` previously had no limit at all,
which on a fresh canvas meant every record in the database in one response. They
order by `(created_at, id)` — the `id` tie-break is load-bearing, because records
created in one batch share a timestamp, and without it paging can skip or repeat
rows.

## Realtime

### `GET /api/stream?since=<seq>`

Server-sent events, defined in **`src/contract/events.ts`** — the read-side
sibling to `contract/mutations.ts`, and imported by client and server both so the
two cannot drift. Every event is parsed against it on the way out and on the way
in.

Two event kinds, discriminated on `kind`:

```jsonc
{ "kind": "mutation",
  "seq": 1043,                    // number, always. Its own, not the batch's.
  "id": "…",                      // the mutation's idempotency key
  "clientId": "…",                // camelCase, matching MutationRequest.clientId
  "type": "placement.move",       // == mutation.type, for routing
  "mutation": { … },              // the Mutation object the writer sent
  "appliedAt": "2026-…",
  "replay": false }               // true if catch-up. MUST NOT change how you apply it.
```

```jsonc
{ "kind": "resync", "reason": "too-far-behind", "head": 12043, "since": 4 }
```

The stream opens with a comment frame (`: open`), sent before anything else.
Proxies do not forward headers until the first body byte, and an up-to-date
client has nothing to replay — without this the first byte was the 25 s keepalive
and `fetch` sat unresolved for that long. Comment frames (this and `: ping`) carry
no meaning; skip any frame that does not start `data: `.

**One event per log row, never per batch.** A batch of five mutations produces
five events. Live and catch-up are byte-identical apart from `replay`, so there
is exactly one apply path — which is the property that makes reconnection and
(later) offline replay free rather than a rewrite. `test/stream.ts` asserts that
byte-identity over a real socket; it is the test that would have caught the
divergence this format replaced.

**Client rules, in order:**

0. **`kind: "incoming"` is not a log row** (the Incoming tray, above): it has no
   `seq` and the rules below do not apply to it.
1. **Drop `event.seq <= yourWatermark`.** Every event carries its own `seq`, so
   this alone protects you from double-applying, independent of step 2.
2. **Then skip `event.clientId === yourClientId`** — your own echo, already
   applied optimistically.
3. **On `kind: "resync"`**: discard local state and refetch. Take your new
   watermark from the **`seq` the snapshot itself reports** (see Reads), not from
   `head` — the snapshot is consistent and self-dating, so there is no window to
   replay and nothing to double-apply. `head` is for logging how far behind you
   were.

The server never sends a truncated catch-up. If you are further behind than it
will replay (1000 rows), you get `resync` and no rows at all — a silently
truncated prefix would leave you believing you were current while permanently
missing the gap.

An unparseable `?since=` is treated as `0`, not as `NaN`. A corrupt watermark
replays from the start rather than receiving nothing and looking healthy.

## Client write path

Implemented in `src/client/store.ts`; `src/client/state.ts` holds the apply
function it shares with the stream.

1. Generate the UUID locally and apply the mutation to local state **immediately**.
2. Push it onto a pending queue with an idempotency key.
3. Flush the queue on a ~100ms debounce to `POST /api/mutate`, one request at a
   time — concurrent flushes would let a later batch commit before an earlier
   one, and the log order is the audit trail.
4. On a 5xx or network fault, put the batch back and retry with backoff;
   idempotency makes that safe.
5. On a **4xx the server has refused the content**, and retrying can only spin
   forever. The answer names the mutation the batch died on — `failed`, its
   idempotency key — and the client gives up that one **action** (everything
   mutated in the same synchronous run as it: a card and its placement, a pair row
   and its two links), puts the rest of the batch back on the queue, says so in the
   banner, and **resyncs** so the screen stops showing what was never saved. With
   no `failed` (a proxy's error page) the whole batch goes. A `500` that names the
   same mutation three times running is treated the same way: that is the server's
   own code failing on it, and one such mutation must not hold up every edit queued
   behind it. `401` is neither: the batch is kept and sent after signing in.

**What a failed batch answers** (`src/server/failures.ts`) — the status is what the
queue acts on, so it has to be true:

| status | meaning | `failed` |
|---|---|---|
| `400` | a refusal of ours (unknown key, bad value, record does not exist…), a mutation that does not parse, or a value Postgres cannot store (SQLSTATE class 22/54 — a NUL in text) | the mutation |
| `403` | the role may not do this | the mutation |
| `409` | an integrity violation (class 23): it refers to something that no longer exists, or collides with something that does. The ordinary two-person race — a card placed for a record a colleague just deleted | the mutation |
| `500` | a bug in apply, or SQL that cannot run | the mutation |
| `503` | the database is away or busy (classes 08, 40, 53, 55, 57, 58; no connection), or behind the code. Retry everything | — |

`error` is a sentence for the person; `detail` is the server's own (Postgres's
message, or the Zod issues).

**Resync** (`store.resync`) reloads what the client holds — schema, boards, sections,
every loaded table, every opened scene — reading it all FIRST and swapping it in at
once, so nothing on screen passes through an empty state; unsent changes are put
back on top. It runs after a refusal and on a `resync` stream event.

A tab with unsent changes asks before it is closed or reloaded (`beforeunload`).

**Do NOT adopt the response `seq` as your stream watermark.** An earlier version
of this document said to, and it is wrong in a way that only bites when it
matters. The response `seq` is the log head after your batch, which can be higher
than events you have not yet received: if your batch takes seqs 10 and 12 while
another client takes 11, the response says 12. Adopt that while your stream
happens to be down and you reconnect with `?since=12`, never seeing 11.

The watermark advances **only** from stream events (which arrive in seq order) and
from snapshot reads that report their own position. The response `seq` is
diagnostic.

## Client read path

Take the watermark **before** fetching, not after.

`store.hydrate()` reads `/api/head` first, then `/api/schema` and
`/api/canvases`. That deliberately produces an *overlap*: catch-up will replay
events already reflected in the fetched rows. Overlap is free, because local apply
is idempotent. Reading the head afterwards would instead risk a *gap*, and a gap
is silent permanent divergence.

`/api/canvases/:id/scene` avoids both — it reports the position of its own
consistent snapshot, so there is nothing to replay and nothing to miss.

## Local apply must be idempotent

Applying the same mutation twice has to be indistinguishable from applying it
once. This is the third of three independent guards against double-application:

1. drop any event whose `seq` is at or below the watermark
2. skip any event whose `clientId` is your own
3. make every apply idempotent

Any one is sufficient. Requiring all three is how the system stays correct when
one regresses — and guard 2 already did, silently, which is what made the old
stream-shape bug duplicate records rather than merely look untidy.

Idempotency is mostly structural: state is keyed maps, so insert is naturally
upsert and delete is naturally a no-op on something already gone. `create` is
create-**if-absent**, never overwrite, so a replayed create cannot revert later
edits. Where the server has real conflict semantics — `placement.add`'s
`on conflict do update set x, y, z`, which leaves `w`/`h` alone — the client
mirrors them exactly. A disagreement there means clients converge on different
answers for a real user action (dragging a card onto a canvas it is already on).

A drag emits one `placement.move` per flush covering every selected card, not
one mutation per card per frame. Without that batching the mutation log becomes
unreadable noise and the audit trail is worthless.

## Undo

Destructive mutations capture the rows they destroy, cascades included, into
`mutations.undo`. See `sql/003_undo.sql` for why this rather than soft deletes,
and `src/server/capture.ts` for the cascade queries.

| Endpoint | Returns |
|---|---|
| `GET /api/undoable` | recent destructive mutations, newest first, with row counts and `undone_by` |
| `GET /api/mutations/:id/undo` | the captured rows, for building a `restore` from |

**There is no `POST /api/undo`, deliberately.** Undo is performed by sending a
`restore` mutation through `/api/mutate` like any other write. A dedicated
mutating endpoint would sit outside the mutation boundary, and undo would then
not stream to peers, not replay on reconnect, and not work offline.

```jsonc
{ "type": "restore", "id": "…", "undoOf": "<mutation id>", "rows": { … } }
```

`rows` groups whole captured rows by table (`tables`, `fields`, `records`,
`links`, …) plus one collection that is **not** a table: `record_values`, an
array of `{ record_id, key, value }`. `field.delete` strips its key from every
record's `data` in the same transaction (an orphaned key was unwritable), and
those stripped values are captured here — the records themselves were not
deleted, so whole-row capture is the wrong shape for them. Restore merges each
value back only where the record still exists, a field with that key exists
again, and the key is still absent — insert-only, one level down, so undo never
clobbers values typed under a re-created same-key field and never re-creates the
orphaned-key state.

Two things about that shape:

- **The rows travel in the payload.** Carrying only `undoOf` and letting the
  server look the capture up would be smaller and would break the single apply
  path — the client could not apply it, and neither could a peer receiving it over
  the stream. With the rows present, undo is an ordinary mutation: optimistic
  locally, streamed, replayed, idempotent.
- **One mutation, not N ordinary ones.** Undoing a `table.delete` of a
  2,000-record table would need thousands of `record.create`s, over a 500-per-batch
  cap, and `record.create` cannot restore `created_at`/`created_by` — an undo would
  silently rewrite authorship. One mutation carrying whole rows is atomic at any
  cascade size and restores byte-for-byte.

Restores are idempotent (`on conflict do nothing`) and skip rows whose foreign-key
parents are gone, because history is not a stack: delete a record, delete a canvas
it sat on, then undo the record, and the captured placement points at nothing. The
record comes back without that one placement rather than the undo failing.

Role gating is dynamic — `restore` needs `admin` only when it carries tables,
fields or sections, otherwise `editor`. Static gating would have made undoing a
`table.delete` an editor's back door into the schema.

**The rows are checked against the capture.** The server reads the capture stored
with `undoOf` and refuses a restore that carries any row that capture does not
hold, exactly (compared with object keys sorted, so key order does not matter):
**403** "restore refused: it carries rows that change did not capture". A subset is
fine. `undoOf` naming a mutation with no capture, or a truncated one, is **400**
"nothing to restore: that change kept no undo data". Without this, `restore` was a
way round every other rule — values no check had seen, a forged `created_by` /
`created_at`, links past the junction rules, a section an editor may not make. A
client that sends `GET /api/mutations/:id/undo`'s `rows` back unchanged, as the
app does, is unaffected.

**A delete too large to undo has to say it is permanent.** A capture holds at most
10,000 rows — records, links, placements, pairs and stripped values all count
(`MAX_CAPTURE_ROWS`). A `table.delete`, `field.delete` or `record.delete` whose
cascade is larger is **refused with 409** ("not deleted: that would destroy 14,203
rows (…) — more than History can keep") unless it carries `"withoutUndo": true`;
then it runs, and its log row keeps the counts with `truncated: true`. It used to
run regardless, so the delete that destroyed the most was the one with no way back.
`GET /api/mutations/:id/undo` for such a row returns **409** rather than an empty
restore a careless caller would send and believe worked. That is what dumps are for.

| Endpoint | Returns |
|---|---|
| `POST /api/capture-preview` | body: one destructive mutation. `{ exists, counts, total, truncated, limit }` — what it WOULD destroy, cascades included; reads only. The table and field delete dialogs ask this before they say anything about undo, and require the name to be typed when `truncated`. |

## Concurrency

Last-write-wins throughout, which at 3–10 people is sufficient:

- `record.update` merges **per field** (`data || patch`), so two people editing
  different fields of one record don't clobber each other. This removes most
  real-world conflicts without any CRDT.
- `placement.move` is last-write-wins per (canvas, record). Two people dragging
  the same card is a social problem, not a technical one.
- **One batch is applied at a time** (`pg_advisory_xact_lock` at the top of
  `applyBatch`). `seq` is assigned at insert, so without it a long batch and a
  short one landing inside it commit out of seq order, and the stream — which
  only moves forward — drops the long batch's earlier events for every connected
  client. With it, seq order is commit order, which is what every watermark
  (`?since=`, `scene.seq`, a page's `seq`) assumes. test/stream.ts 11.

## Auth

Session or JWT, `users.role` ∈ `admin` | `editor` | `viewer`.

- `admin` — schema mutations (`table.*`, `field.*`)
- `editor` — all data, link, canvas and placement mutations
- `viewer` — reads only

Currently a **dev stub**: `currentActor()` resolves to the first admin in the
users table. Replace before this is reachable by anyone but you.

Enforced server-side in `applyOne`. Postgres RLS can be layered underneath later
without changing this shape, if "everyone here is trusted" stops being true.
