-- ============================================================================
--  027 — the helper and the Incoming tray are removed
-- ============================================================================
--
--  026 added `helper_tokens` and `incoming` for the drop helper: a small native
--  window that read dropped files and pushed them to a tray in the web app, so
--  spatialdb could be used in an ordinary browser (HELPER-BRIEF.md, Dec 21–22 2026).
--  It was built, used for an afternoon, and removed by the owner on Dec 22: two
--  steps for every drop was too much friction, and a browser cannot open a file's
--  folder. The code went with it (see DESKTOP.md, "Tried and removed").
--
--  026 stays in this folder — a database that has run it must still find it — and
--  this drops what it made. Neither table was part of the mutation log: nothing in
--  the history refers to them, and a helper's token is of no use once its routes
--  are gone.

drop table if exists incoming;
drop table if exists helper_tokens;
