-- ============================================================================
--  026 — helpers and the Incoming tray   (REMOVED again by 027, Dec 22 2026)
-- ============================================================================
--
--  HELPER-BRIEF.md (Dec 21, 2026). A HELPER is a small native window on someone's
--  computer: files dropped on it are read there and what it found is PUSHED to the
--  server, where it waits in that person's Incoming tray until they drop it onto a
--  canvas, a grid or a record in the web app. src/contract/incoming.ts.
--
--  helper_tokens   One row per helper that has signed in. Like `sessions` (011):
--                  the helper holds a random 256-bit token, the row holds only its
--                  SHA-256. UNLIKE a session it is a separate table on purpose —
--                  `authenticate()` reads `sessions` and nothing else, so a helper
--                  token can never be a login. It opens exactly two routes
--                  (add an item, move an item's progress bar) for exactly one user.
--                  No expiry: it is revoked by hand (Settings), or dies with the user.
--
--  incoming        One row per item waiting in a tray. NOT part of the mutation
--                  log: no seq, no undo, no replay, and deleting one is not a
--                  database change anybody else sees. `payload` is the helper's
--                  IncomingItem, validated against the contract before it is stored.

create table helper_tokens (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users(id) on delete cascade,
  token_hash   text not null unique,
  host         text not null default '',
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index helper_tokens_user on helper_tokens (user_id);

create table incoming (
  id         uuid primary key,
  user_id    uuid not null references users(id) on delete cascade,
  payload    jsonb not null,
  created_at timestamptz not null default now()
);
create index incoming_user on incoming (user_id, created_at);
create index incoming_age on incoming (created_at);

comment on table helper_tokens is
  'Helpers that may add to one user''s Incoming tray. Not sessions: see sql/026_incoming.sql and src/server/auth.ts.';
comment on table incoming is
  'Files a helper has read, waiting to be dropped somewhere. Not in the mutation log. See src/contract/incoming.ts.';
