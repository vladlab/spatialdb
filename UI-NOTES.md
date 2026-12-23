# UI notes

First impressions and friction, written down while they are still noticeable —
after a week of use you stop seeing half of them. Triaged into three kinds,
because each is handled at a different time:

- **Bug** — wrong, or stops you working. Jumps the queue.
- **Friction** — works, but fights you. Worth knowing early, because it changes
  how the NEXT piece gets built.
- **Polish** — spacing, colour, consistency. Saved for one pass once the screens
  stop moving (after canvas authoring); done together it comes out consistent.

Add to this freely. One line is enough; screenshots help, because the build
sandbox has no browser and `test/ui.ts` cannot see layout or paint.


## When you come back — a checking order

**One link handle per card (Oct 13)** — owner's ask: the per-row origin dots were
finicky and crowded the rows; one origin point, and context decides the field. Seen in
a real browser (Chromium only — the handle's zoom compensation is plain CSS `scale` /
`max()`, worth one look in Firefox) as well as in the suite (`npm run test:canvaslink`).
No migration.
1. THE HANDLE: a ⊕ just outside a card's bottom-right corner, on hover and on a
   selected card. Cards whose table links to nothing have none. Is it far enough out
   of the way of the resize corner (which is still there, just inside)? Zoomed out it
   stays about 15px on screen — is that the right floor?
2. DRAG IT ONTO A CARD. One field leads there → linked at once, "✓ Work" where you let
   go. Several → a menu ("Inputs / Outputs"), every time, with what is already linked
   ticked. None → the card flashes red. Already linked → it says so and pulses the arrow.
3. WHILE YOU HOLD IT: cards that cannot take the link dim; a label by the pointer says
   what letting go would do, including "Work · replaces Ep 101" for a single link.
   Too much? The dashed outline on every possible card is the part I would thin first.
4. EMPTY CANVAS, OR CLICK THE ⊕: a menu of every link field — a row makes a new record
   there, "find…" links an existing one. Fields the card shows come first. From a click
   the new card lands beside the one you clicked, in the first free spot.
5. A junction (File ↔ Deliverable) works from either end and asks for the status; with
   no status choices it is just made.
6. Not done: dragging "backwards" (a File onto the Edit it is an input of) is refused
   for now — say when you want it; dragging from several selected cards.

**Field sections (Oct 12)** — owner's ask: sections for fields, defined in the schema
editor, drawn in the full record view as foldable wells; the Files table's attributes
had become a wall. Seen in a real browser (Chromium) as well as in the suite
(`npm run test:fieldsections`). Needs `./scripts/db.sh migrate` (sql/017).
1. TABLE SETTINGS → "+ add section" puts a BAR at the end of the field list, its name
   ready to type. Fields under a bar are in its section; fields above the first bar
   are in none. Drag a field across a bar to change its section; drag a BAR to move
   the whole section. Does dragging a tall section feel right? It moves as a block,
   past the middle of the block it is passing.
2. A bar's ▾ folds it IN THE DIALOG only (a field dropped under a folded bar goes to
   that section's end). Its ⚙: rename, "starts folded in the record panel", remove —
   which keeps the fields (they join the group above).
3. New fields join the LAST section — the "+" in the grid and the desktop tool's
   fields too. Is that where you look for them? (A field made by a script, listed in
   no section, is drawn after the field before it — so also at the end, not on top.)
4. THE RECORD TRAY: unsectioned fields in the top well, then a fold row and a well per
   section, then "Created". Folding is remembered per browser, per section, and holds
   from record to record. A fold row shows ⚠ n when comparisons fail inside it.
5. Not done: sections in the grid or on canvas cards; hiding empty fields; a count of
   FILLED fields on a folded row.

**Five niceties about finding your place (Oct 2)** — owner's list: mark the opened
record's row and card; do not place a linked record unless it is dragged off its card;
a jump arrow for records already on the canvas; a right-click menu on the table;
reset column order. Seen in a real browser (Chromium) as well as in the suite
(`npm run test:niceties`).
1. THE OPEN RECORD IS MARKED. Grid: a bar down the row's left edge, its number lit, a
   faint tint — a SELECTED row is a stronger tint with no bar, so the two can be told
   apart (and can be the same row). Canvas: a SOLID ring, where a selected card's is
   faint. Board views: the same ring on the card. Is the grid's mark strong enough on
   a wide table? It is the one I would turn up first.
2. A PILL DRAGGED OFF A CARD is only placed once the pointer has LEFT that card. Let go
   over the card and nothing happens — no card dropped on top of the one you were
   reading, no jump. The drag ghost says which it will be: dim over the card, lit past
   its edge. (A double-click that wobbles a few pixels was the usual way to trigger it.)
3. THE JUMP ARROW. A pill whose record already has a card on the open canvas ends in a
   small →, always drawn, inside the pill: on cards, and in the tray while a canvas is
   open (not over a table — there is nothing to jump on). Click it: the view centres
   on that card at the same zoom, selects it, and the card pulses once. Dragging such a
   pill off its card still jumps, as before. The cost: the arrow takes 17px from the
   NAME — in a junction row on a default-width card a name that read "Texted M…" is
   now "Tex…". Widen the card, or say if the arrow should go somewhere else on pairs.
4. RIGHT-CLICK A ROW: Open record · Duplicate record · Delete record… (and "Open this
   board / report" in those tables; no Duplicate in a junction table). On one of
   SEVERAL selected rows it is about all of them — "Delete 3 records…", one Ctrl+Z. On
   any other row it is about that row, and the selection is left alone. Delete here
   ASKS (the row's own × still does not). Inside a cell being edited the right-click
   is the browser's own menu (paste, spelling). A right-click no longer moves the cell
   selection — it used to, like any press.
5. RESET COLUMN ORDER: at the bottom of the grid's "fields" menu. It DROPS the view's
   own order, so the view follows the field order in Table settings again — and keeps
   following it when that order changes. Widths and hidden fields stay; Ctrl+Z gives
   the arrangement back. Greyed out when the view has no order of its own.
6. Not done: a right-click menu on board (kanban) cards; the menu from the keyboard
   (Menu key / Shift+F10).

**Delete dialogs that tell the truth (Oct 1, from the code review)** — the table and
field delete dialogs ask the server what would go before they say anything.
1. Delete a field, then a small table: the numbers are the server's (records, links,
   cards on canvases, saved views), including for a table you have not opened. Is
   the sentence readable, or too much of a list?
2. A table whose cascade is over 10,000 rows (a big Files table: records + links +
   pairs + cards all count): a different dialog, "this cannot be undone", OK greyed
   out until the table's name is typed exactly. Too much friction, or right for the
   one delete History cannot give back?
3. There is a short wait before either dialog appears (the server is counting).
   Noticeable on a large table?
4. Not built: a way to force-delete ONE record whose cascade is over the cap (a
   project with 10,000+ member files). It is refused with a banner that says why;
   unlinking first, or a script with `withoutUndo`, are the ways through.

**The save queue, and resync (Oct 1, from the code review)** — nothing to look at
until something goes wrong, which is the point. The suite covers it
(`npm run test:savequeue`); what only a real browser shows:
1. Two windows on one canvas. Delete a record in one; in the other, immediately Ctrl+Z
   an "unplace" of it, or place it from the palette. Before: a red "Saving is failing"
   line that never cleared, and nothing you typed afterwards was saved. Now: one
   "rejected (409)" line, the card goes, and the next edit saves ("saved" in the
   status readout).
2. (Superseded Nov 16: errors are corner notices with a log behind them — see Needs eyes.) The banner lines are dismissed with a click. Is that discoverable enough? (They
   never went away at all before.)
3. A resync must not move you. Sleep a laptop with the app open on a canvas and a
   record in the tray while someone else works (1000+ changes), or restart the
   server on an older dump: you should still be on the same canvas, cards and tray
   intact. It used to drop you on the first table with an empty canvas.
4. Type in a cell and close the tab at once: the browser asks. It should NOT ask a
   second later. Not covered: the desktop app's window close.

**Link pills, always visible; a count for busy fields (Oct 1)** — owner: links were
invisible until hovered, "so all they really do is make text smaller than other fields,
and oddly formatted at times because we leave space for the edit icons". Chosen from
five mockups: tinted pills as in Airtable, the field's colour only where one is set,
and "3 edits" for busy columns. Seen rendered this time (grid, tray, canvas) — except
the board (kanban) cards, which nobody has looked at.
1. Every link is a pill at rest: squarish and tinted — a select's chip stays round, so
   the shape tells a record from a tag. Backlinks are the same pill in OUTLINE (no
   longer italic). A junction pair is two segments: "Texted Master | Uploaded".
2. Colour: a link field with an arrow colour tints its pills with it — and so does
   the backlink that mirrors it, on the other table. A junction's column takes the
   junction TABLE's colour (Table settings), as its arrows do. No colour set: neutral
   blue-grey. Do the tints stay clear of the ✓ / ⚠ colours on your real fields?
3. Hover a pill: ⤢ (✎, ×) float just past its end — over the next column when the
   pill fills its cell. Nothing is reserved and nothing moves. Only at the window's
   edge, or on a canvas card with no room left in the row, do they sit over the end
   of the name instead. Is that last case tolerable on cards with long names?
4. Field ⚙ → "count", on a link or a backlink: the grid, board cards and canvas
   cards show one pill, "3 Edits" ("1 Edit" if the table has a singular name; nothing
   for none). Its ⤢ opens the record; the tray always lists every one. On a
   junction's column the + that adds a pair stays.
5. A canvas card is now as TALL as its lines. It was drawn one line per ROW, so a
   row listing four records pushed the rows under it out of the card (arrows already
   aimed at the taller card). Cards that list several links are therefore taller than
   yesterday and may overlap a neighbour placed close below — move it, or tick
   "count" on the busy field.
6. A cell whose pills fit exactly no longer hides the last one behind "+1".

**Adding links, in the tray and in the picker (Oct 1)** — owner: a full link field
has no good way to add more (a junction's has its "add another…" line); and in the
picker "it's not clear what's already in and what's being searched", with the pills
laid out differently while adding.
1. Every link field in the tray ends with the way in: "add a Deliverable…" when
   empty, "add another Deliverable…" when not ("change the …" on a link ticked
   single). The noun is the TARGET table's singular name — set one on the table if it
   reads "add another Deliverables…".
2. Click it (or the field): the pills above do not move. The line becomes the search
   ("+ find in Deliverables…") and the results hang under the field as a dropdown,
   over what is below — nothing in the tray shifts. Enter links and stays open; the
   new link appears as a pill above. × on a pill still removes it while searching.
3. Backspace on an empty search no longer unlinks in the tray (it still does in the
   grid's picker, where the chips are in the box with you).
4. The grid's picker (and the canvas ones) now has two sections: LINKED — darker,
   the chips — then ADD, the search line and its results. Is the pair of labels
   right, or too much?
5. The hint beside each result (here and in the find palette) no longer ends in the
   record's Created timestamp and creator — it is the record's own values only. Typing
   your own name into a picker therefore no longer matches everything you made.

**The grid follows the keyboard (Oct 1)** — owner: "when navigating fields on a table
with arrows the view doesn't scroll". Two things, one of them older than it looked:
1. SIDEWAYS there was no scrolling at all. Arrows, Tab / Shift+Tab (including the wrap
   to another row), add-record and duplicate now bring the cell's column into view —
   out from under the pinned `#` and primary when going left, not just to the edge.
   A mouse click on a half-visible cell does NOT scroll (nothing moves under the pointer).
2. DOWN it scrolled, but a pixel short per row: leftover global `.grid` table rules
   in App.vue gave every cell a top and left border the grid never asked for, so rows
   were 31px while the scroll arithmetic counts 30. Forty rows down, the selection
   was a row below the window. Those rules are gone — which also means the lines
   between cells are 1px now, not 2. Say if you preferred the heavier lines; that is a
   one-line change made on purpose rather than by accident.

**Video layout — a new structured shape (Oct 1)** — a mini EDL on a record: what is
on the file and where. Add a field → structured → "Video layout", open a record.
1. Enter a head build the way a spec writes it: Black, type its start
   (`59:27:00` completes to 00:59:27:00) and `3s`; Bars and tone `15s`; Slate `10s`;
   Black `5s`; Program, start `1:00:00:00`. Starts you did NOT type are greyed behind
   a ↳ — is typed-versus-worked-out clear enough at a glance?
2. Program should wear a ✓ and the line under the list say the head adds up. Change
   a length: the ✓ goes, and a gap (amber, hatched block in the strip) or an overlap
   (red, outlined block) says by how much. They are warnings — the value saves either way.
3. Length cell: `3s`, `1m30s`, `72f`, `00:00:03:00`, a bare number (seconds), `open`
   for "length unknown", EMPTY for a marker. A bare `300` is 300 seconds, not Resolve's
   3:00 — say if you would rather it were digits-from-the-right.
4. The strip is NOT true to time (a log of the length; open blocks a fixed width) so
   3s of black and a 90-minute program are both readable. Right call, or do you want
   a true-scale toggle?
5. Markers: add Marker, name it, type a start. Several close together stack on up to
   three rows above the strip — does that hold with your real FFOA/LFOA/2-pop sets?
6. Typed timecodes print under the strip only where there is room (the list has them
   all). On an as-built layout with every start typed, is that enough, or too sparse?
7. The ENDS column hides when the tray is narrow (an end is the next item's start,
   shown there). Widen the tray and it returns.
8. Grid cells and canvas cards show a mini strip before the one-line summary.
9. 29.97 / 59.94: tick drop-frame — starts are rewritten with `;`, a start on a skipped
   label moves to the next that exists. Arithmetic is on the LABELS: a minute of bars
   from 00:58:30;00 ends at 00:59:30;00 (not ;02). Is that what you expect of a spec?
10. Not built: comparing a file's layout with a spec's (the `kind` is there to match
    on), and filling a File's layout from the desktop client.

**The report outline, tightened (Sept 30)** — owner: "Deliverables 3, followed by
Deliverables… so much negative space and repeated headers that it is hard to read."
There was no technical reason for the doubling. Now:
1. No separate heading over a section: the header row's first cell is the label and
   count ("FILES 3"), and the row exists only when the level has columns to name
   (Status, Path, rollups) or its node has several child sections. Label-only levels
   have no header; the faint first line ("Deliverables › Work › Files") names them.
2. An empty section is one faint line — "— no files —".
3. Columns hug their content (file and Status side by side, not at opposite edges),
   and line up across every section of a level. Does that hold with your real names
   — and is a long Path, cut at 320 px with an ellipsis, still right for a report?
4. Rules only between top-level records; nesting is the indent and its left line.
5. Still repeated: "FILES n · Status" above each non-empty Files section. Now that
   the columns line up it could be drawn once per top-level record instead — say if
   you want that.

**Reports through a junction (Sept 30)** — Work › Deliverables › Files again, now
that File→Deliverable is the Delivery junction. In a report's definition:
1. Under the Deliverables level, "+ descend into…" lists **Delivery ⇄ Files · through
   Delivery** (the junction column). Tick THAT one, not "Delivery.Deliverable ←
   Delivery" (which is the pair rows as a level — hover either for the difference).
   Is the pair of entries clear enough, or should the ⇄ one sort first / read differently?
2. "pinned to" then offers **Work through Files.Work** — tick it; a shared
   deliverable should list only the files of the Work it sits under.
3. A new **pair** block under it: the junction's own fields (Status, Notes, Created…).
   Tick Status → each file shows its status in a column right after its name.
   "+ pair filter" → "Status is Accepted" keeps only accepted files.
4. On the Deliverables level, "+ rollup" → count where → the field list now ends with
   **Delivery › Status** etc. "accepted" = count where Delivery › Status is Accepted;
   then on Works, count where its rollup accepted > 0 = satisfied.
5. Layout to look at: the pair column is drawn in the primary text colour to set it
   off from the file's own (secondary) columns — enough, or does it want a header hint?
6. **The other way round — Deliverables › Work › Files.** Root Deliverables; descend
   via "Work.Requested Deliverables ← Work"; descend via "Files.Work ← Files". On
   that Files level "pinned to" now offers **Deliverable ⇄ paired through File
   Deliveries** (beside "Deliverable through Files.Deliverable Target", which is the
   plain link — "meant for", not "delivered against"). Tick the ⇄ one and the **pair**
   block appears on this level too, Status and all.
7. A second level now shows "pinned to — nothing to pin to yet…" instead of no block
   at all. Useful, or noise on every two-level report?

**Grid columns (Sept 29)** — pinned, resizable, reorderable; all of it layout, none
of it visible to `test/ui.ts`:
1. **Pinning.** Widen a table past the window and scroll right: `#` and the ★ primary
   column must stay put, with the other cells sliding UNDER them (opaque; check on a
   hovered row, a selected row, and a fresh blue row). The primary has a 2px right
   border as its edge. The `#` column is a fixed 56 px — the primary's `left` offset;
   if a row number ever needs more than five digits, both numbers move together.
   Group headers were already sticky-left; check they still are with the pins.
   (Sept 29, second pass: hover on a pinned cell no longer shows the cells underneath —
   every row-state colour is translucent and is now layered on the app background.)
2. **Resize.** The handle is a 9 px strip on a header's right edge (lights up accent
   on hover, `col-resize` cursor). Drag it; the column follows live and the width is
   saved on release — to the VIEW, for everyone, and NOT as an undo step (Ctrl+Z
   after a resize should undo your last edit). Double-click the handle = auto width.
   A resized column is exact; an unresized one still auto-sizes within 120–420 px.
   (Second pass: the first drag no longer jumps — the saved width is the column's
   border-box width, the same number the handle measures.)
   Does the header text clip sensibly on a narrow column? (It is `nowrap`; a very
   narrow column may keep the header's width — say if that looks wrong.)
2b. **Sort is the ⇅.** A header is no longer a sort button: a faint ⇅ appears on hover
   at its right; click it (shift adds a sort). Once sorted it shows ▲/▼ and stays
   visible. This is what stopped a resize from ending in a sort of the column beside it.
3. **Reorder.** Drag a header ≥4 px: it dims, and an accent bar on another header
   shows the side it lands on. A short press still sorts. The primary cannot be picked
   up and nothing lands left of it. The same order is in the **fields** menu with ↑↓,
   and the menu says where the DEFAULT order lives.
4. **Table settings → Field order** (folded) is the schema's own order: ↑↓ there move
   `position` — this is what the tray, cards, the picker and a never-arranged view
   show, and what decides the ★. The ⚙ header popover no longer has ← →.

**The desktop client (Sept 27)** has a checking order of its own at the end of
`DESKTOP.md`; nobody has opened its window yet. Also unseen in the web app: the
**Desktop tools** section at the bottom of Table settings (`ToolSettings.vue` — a
four-column row per output; the dialog grew to 560 px and scrolls), the drop overlay
and notices strip (`App.vue`, desktop only), and the `⤴ show` button in the record
panel (desktop only).

Five steps have landed since anyone last LOOKED at the app (the owner said he could
not check each one). Everything below passes its tests; none of it has been seen.
Ordered by how likely I think it is to be wrong, most likely first — so the first
ten minutes find the most.

**Before anything:** `./scripts/backup.sh dump`, then `npm ci`, then create your
login — `./scripts/user.sh add you@example.com "Your Name" admin` — or the app will
show you that command and nothing else.

1. **Signing in through YOUR setup.** Tested against a bare server only. If you run
   behind a proxy, it must pass `Host` and `X-Forwarded-Proto`; symptoms if not:
   login "succeeds" and you are immediately signed out again (cookie refused), or
   every save is a 403 "cross-origin request refused" (Host rewritten).
2. **Comparison** (newest). In a link field's ⚙: the "compare" tick and the PAIRS
   editor (three selects and a param per row — is it legible in the popover, or does
   it need its own dialog?). In the tray: the strip under the header (✓/✗, side by
   side, seed from), ⚠ beside fields, and the SIDE-BY-SIDE table (five columns at
   tray width — this one I expect to need reworking). On a card: ⚠ at the end of a row.
3. **The kanban board** — views ▾ → "+ new board". Columns are 240px, cards
   show the shown fields; does the drag ghost read over a column, does the column
   highlight, is "(none)" obviously a drop zone? Also the "single" tick beside
   "membership" in a link field's ⚙.
3. **The canvas's defaults bar** — a slim row under the canvas's controls:
   a switch, "New records here →", chips, "+ add". Does it read as information
   first and a control second? Is the right-click entry ("Link new records here to
   this") discoverable? The "+ add" popover holds a table menu and the link picker —
   check it is not clipped by the canvas.
3. **Structured fields** — all in the record tray, none of it seen:
   the AUDIO LAYOUT editor (a small table of tracks: tick box, number, format, name,
   channels, language, ↑ ↓ split ×; then add-preset buttons, merge, copy, paste; then
   "compare with" and its verdict box — green border when it matches, red with the
   issues listed when not). Is it legible at your tray width? The MANIFEST view (a
   scrolling member table for a DCP; a frame-range line for a sequence). And in Table
   settings, "Add standard Files fields…".
3. **Grouping.** `group` in a table's toolbar. Headers are the same height as
   rows and span the full width; check they read as headers, that "+" on a header is
   findable, and that scrolling a long grouped table stays smooth (the header rows
   are inside the windowing).
3. **Boards inherit**: give your boards table a Work link, tick "membership" on it
   (and on Files' Work link), set it on a board, then double-click that canvas to
   create a file — it should arrive already linked to the work.
4. **The link handle on cards** (step 5). A 10px ring at the right end of a link row,
   shown on hover. Pure positioning, never seen. If you cannot find it or cannot grab
   it, say so — it is a few lines of CSS.
3. **Clicking arrows** (step 5). 14px invisible hit width. Too greedy (steals pans) or
   too stingy (cannot select)? Does the label box fit its text?
4. **Notes on cards** (step 4). Text size at your zoom, image scaling, wheel behaviour
   (scrolls the note only on a SELECTED card).
5. **The steady editor** (step 2). Does ANYTHING move when you click in, type, save?
   Drag its bottom edge to resize. And the two clipboard paths that no test can
   reach: paste a screenshot; paste an email.
6. **The view dropdown** (step 3): `VIEW Grid ▾`, first in the table's toolbar.
7. **Settings** (bottom of the tree): You / Users / History.

If something is broken, the most useful report is a screenshot plus what you
clicked — that is what found the checkbox bug and the blank canvas.

## Open

From the Sept 20 session. Numbers are the agreed build order (PLAN.md).

| # | Kind | Note | Plan |
|---|---|---|---|
| — | Polish | The ⚙ beside the section in the breadcrumb: "don't love where it lives, no better idea — leave it". | It moved anyway: it is on the section's row in the tree now. Revisit if that is no better. |
| 6 | By design | A field's type cannot be changed. | Unchanged. |

## Needs eyes (built, tested headlessly, never SEEN)

- **Bookmarks (Dec 22).** A colour rule on a canvas can add a BOOKMARK: colour › a rule ›
  paint › "+ bookmark". A satin ribbon out of the card's left edge, from the top; every
  bookmark rule that matches adds one (a glow is still first match wins), in rule order.
  Hover says the rule's label; the legend chip is a small ribbon. Zoomed out it shrinks
  slower than the card (`client/canvas/bookmark.ts`: 60%, at most 4x). YELLOW is new, the
  seventh tint, everywhere tints are picked (rules, calendars). His numbers from the mockup:
  satin at 60% depth, 16px wide, 26 out. A report refuses a bookmark rule; a grid's paint
  list does not offer one; a card lifted for a compare does not show them.
  To look at: the ribbons on WebKit/NVIDIA while zooming a full board; cards in a stack
  (they reach past the stack's frame); incoming arrows landing under a ribbon; more than
  two on a FOLDED card, where they overlap; yellow as a grid row's wash in both themes.
- **Semantic zoom (Dec 22).** Zoomed out past where a card's rows can be read (12px rows
  under 6.5px on screen: about 54% at UI size 1), every card is its table strip and its
  NAME, as large as the card's box holds, left-aligned from the top of the box (his pick
  over centred); the full card is back 10% above that. Two
  levels only (his call after the tuner page), the strip and the card's box unchanged,
  a 140ms crossfade (instant with "Card animations" off). On by default; **far: names /
  far: full cards** on the canvas bar switches it for THIS canvas (never part of the
  shared look). `client/canvas/zoomDetail.ts` has the rule; `test/zoomdetail.ts`.
  To look at, on WebKit/NVIDIA above all: the fade while the wheel is still turning,
  whether the large names look soft before the zoom settles, a card with a compare
  verdict (its mark sits above the name), folded cards, note cards (first line), cards
  in a stack, and whether a board of many cards pans faster zoomed out. A card being
  typed in keeps its full face. Not built: a wash of the table's colour on the far
  face (he liked it, "not ready"); anything about the table name's legibility.
- **A note that names its record (Dec 21).** A rich text field or canvas note can be the
  primary field (★: "make primary", or drag it first in Table settings). Its records are
  called by the note's first line everywhere — pills, search, the hand, the tray's title.
  On the canvas such a card has NO title row: the table strip, then the note with no
  field name over it; such a card does NOT fold (no arrow, no Tab, no menu item — his call,
  Dec 21); "saving… / saved" sits in the note's bottom-right corner, over the text. New
  cards of it default to 240 wide rather than the width of the first line. Never seen:
  any of it — the saved words over the last line, the note
  starting flush under the strip. An EMPTY note is still called by a short id in pills.

- **Pill arrows (Dec 15).** Right-click a card → "Fields on … cards…": a link or
  backlink field now has an "arrows" button after its pin. It opens a list of the
  PILLS' own relations (for a Batch card's Files: Inputs/"Used in", Outputs…); tick
  one and every pill of a record that has NO card on the canvas draws that link to
  the cards that are here, from the pill's own line at the card's left or right edge.
  The link field's colour, direction, legend entry and the arrows switch all apply;
  the arrow can be selected and removed like any link. A field with any ticked lists
  EVERY pill (no "+N more", never a count). A pill dragged out to its own card hands
  its arrows to that card. A folded card draws them from its edge. Saved with the
  card settings (shared look, or the canvas's own).
  To look at: twelve arrows leaving one card edge — do they read, or should they fan;
  an arrow whose pill is on the far side of the card from its target (it leaves by
  the nearer edge and may cross the card's neighbours); the "arrows" button and its
  list inside the Fields menu in all three themes; a long batch (40 files) as one
  tall card.

- **A new stack starts from the canvas's context (Dec 14).** Right-click → "New stack
  here…" now asks WHICH TABLE as swatches (like "New record here, in…"), and the editor
  opens with the filter already holding what a new record here would be linked to —
  the project scope, the defaults bar, a Work canvas's own Work — each line marked
  "from this canvas" and removable. They are stored as ordinary lines. A stack's BAR
  reads only its own lines ("Status is todo"); the whole filter is its tooltip and in
  its menu. Existing stacks whose lines match the canvas's context read shorter too.
  To look at: the "from this canvas" tag's place on a filter line (it sits before the
  ×); the swatch menu when there are many tables; the toolbar's "+ stack" still opens
  the editor with the table select (it pre-fills once a table is chosen).

- **Stack its … here (Dec 14).** A card's right-click menu offers one entry per
  relation that can hold several records ("Stack its Files here" on a Batch card):
  the stack is made at once under the card (beside it when the card is itself in a
  stack), unnamed, filtered "<link> is <this record>". If that stack is already on
  the canvas the entry reads "Go to its Files stack" and selects + fits it. A stack
  whose whole filter is one such line now wears the record as a PILL on its bar
  ("Batch is" + pill; double-click opens the record) — hand-made stacks with that
  one line get it too. Files dropped from the desktop INSIDE such a stack are linked
  to its record and placed into the stack; the drop overlay says "— linked to Mix v3".
  To look at: the pill's tint and size on the bar in all three themes; whether
  under-the-card is the right spot when other cards sit there; whether the stack
  frame should also light up while files are dragged over it (it does not yet).
  A one-way link offers no stack (nothing to filter on) — make it two-way first.

- **Copy card settings from… (Dec 11).** The `cards: …` chip's menu on the canvas bar
  has a select listing every OTHER group's shared settings ("Boards canvases") and
  every single canvas that keeps its own ("Ep 103 · Works"). Picking one asks first
  (naming the source, which tables' cards change, and where it lands), then MERGES:
  a card table the source sets up takes its fields, pins and colour rules from there
  as a unit; other card tables stay; hide-empty and ring/glow follow the source. A
  one-time copy, one Ctrl+Z, written to the group when the canvas shares and to the
  canvas when it keeps its own. "New records here" and stacks are never copied.
  Look at: the select's look inside the menu on both themes, and the confirm's wording.
  Rules: `contract/canvasConfig.ts` `mergeLook`; tests L6 / S4 in `test/canvaslook*.ts`.
- **The Log, and one rule for notices (Nov 16).** Sidebar footer → **Log** (above
  Settings): every notice and every store error, newest first, kept in this browser
  (500 lines) across reloads; a red count = warnings/errors since you last opened it.
  Every notice now leaves after 10 s whatever its kind (before: warnings and errors
  hung until clicked, and an info's timer removed whichever notice was newest); the
  pointer over the stack holds them. Store errors (a rejected save, a dropped stream)
  are corner notices now, not the red banner — the banner is only the live "Saving is
  failing…" line, which leaves when saving works again. To look at: is 10 s right
  with real Resolve/File drop messages; the "+ N more — in the log" line when more
  than four stack up; the count badge on the light themes; the full-page note keeps
  its own strip (no corner there) but writes to the same log.

- **Open cards: the hand, lifted, pinned (Nov 23, evening — replaces the dock of that
  afternoon).** The full record is the record's CARD, bigger (`RecordPanel.vue`: coloured
  strip with the table name, a title that wraps). `client/hand.ts` holds all of it.
  * THE HAND (`HandStrip.vue`, the stage's last row, every view, per browser
    `spatialdb.hand`). Nov 28, the literal version, to TRY: (1) held records show as the
    TOPS OF CARDS standing along the bottom edge (coloured strip with the table name,
    the record's name, the rest below the edge; a top rises a little when pointed at) —
    not a task bar of chips; (2) a card is in the hand OR up OR pinned, never two: up or
    pinned its top is gone from the strip (a zero-width slot keeps its place; the
    strip's end says "1 up · 2 pinned"), put down or unpinned it comes back where it
    was. In: H on selected canvas cards, Ctrl+H on grid rows, "To hand" in the card /
    row / kanban menus, a lifted card's "to hand" chip (holds it and puts it down), or
    dragging a lifted card's strip onto the hand. A card top: click = bring up alone
    (what was up goes down), Ctrl/Shift+click = beside what is up, "all up", its "pin",
    its ×. A held record's canvas card wears a ◆ in its strip. If (2) does not work
    out, the earlier behaviour (stub stays, marked) is commit 03bd0e6.
  * UP / LIFTED (`CardExamine.vue`, now drawn by App over ANY view's body): opening a
    record anywhere lifts it — Space, double-click, Enter, a row's ⤢, a notice's pill,
    the palette. There is no preview slot: put down, a record not in the hand is gone.
    Chips: "place" / "on canvas →" (canvas only), "hand", "pin", ×. A record opened FROM
    a lifted card (a pill double-click, ⧉ duplicate, a junction row's ⤢) comes up BESIDE
    it. Leaving a view puts the line down.
  * PINNED (`.stage > .pins`): floats at the right, ABOVE the view, which keeps its
    size; 400px (`PIN_W`), as tall as its fields; the layer takes no clicks between
    cards. A pinned record is always in the hand; unpin or × sends it back to its stub;
    Esc does nothing. Opening a pinned record rings its card instead of lifting it. The
    GRID gets scroll room as wide as up to two pinned cards (a see-through right border
    on the table) so its last columns can be scrolled clear; kanban, calendar and
    reports do not yet.
  * The definition of the report / calendar you are LOOKING AT is not lifted (that would
    cover what it defines): it floats at the right like a pinned card, with a ×.
  * PALETTE: Enter brings the card up, wherever you are; Ctrl+Enter places / goes to
    its table; Shift keeps it open.
  * Gone: the dock column, its splitter and saved width (`spatialdb.tray`), the preview.
    The afternoon's pins (`spatialdb.dock.pins`) are read once as pinned cards in the hand.
  * Block folds in an open card are per TABLE and field (were per view). No flip and no
    "card back" on ordinary cards (flip stays in the compare pair; `tables.card_back`
    is left in place, unused).
  Seen once, headless Chromium, dark theme, seed data. For the owner's eyes: stubs and
  strip chips on light table colours and both light themes; a pinned card over a canvas
  and over a wide grid; several pinned at once; dragging a card's strip to the hand
  with a real pointer; that a pill cannot be dragged from a LIFTED card onto the canvas
  (it is modal — pin the card first); not built: dragging a stub onto a canvas to place.

- **Examine: a line of cards, "reverse", re-fit (Nov 15).** Every lifted card has a
  small "⇄ REVERSE" button in its strip (front and back; the compare pair too). A
  CLICK on a linked record's pill on a lifted card pulls that record's card up at the
  right end of the line (flying from the canvas if it is there, else fading in); cards
  already up slide over. Each card turns on its own; F turns all. A long line shrinks
  to half size at most, then scrolls sideways. Both examine and compare re-fit when
  the tray opens or closes. A pill on a lifted card no longer opens the tray. Never
  seen: the slide when a card joins, and the button on light table colours.

- **Values typed in on a card (Nov 18, `CardValueEdit.vue`).** Text, number, date and
  size rows, and the title when its field is one of those, are edited on the card
  front: click a card (selects it), click the value (the grid's cell editor, in the
  row). Enter or clicking away saves, Esc does not, a refused value stays open with a
  red ring; one Ctrl+Z per edit. Long text, selects, links, file paths and summaries
  are NOT editable there (his call for this round). The title is typed in a box of its
  own lines that wraps. A double-click on an unselected card still opens the tray.
  Same day: a click in a canvas note never started typing in a real browser (the
  card's pointer capture took the click — the release is now heard on the window),
  and the border around a note being typed in is gone. Never seen in a browser: any
  of it — the caret landing, the date input in an 18px row, the title box under the
  compare button, the verdict mark sliding right while its row is typed in.

- **Canvas notes (Nov 14, CANVAS-BRIEF.md D).** `canvas_note` in the add-field type list, and
  (Dec 21) in Table settings and a field's settings, which used to print its storage type, `rich_text`:
  a rich_text field (`canvasNote`) limited to paragraphs, bullet / numbered lists,
  CHECKLISTS, bold / italic / strike and links (the server refuses the rest). On a
  card it is a block even when empty ("Type a note…"). A checkbox ticks with one click
  on any card — no editing, one Ctrl+Z. To type: click a card (selects it), click its
  note again (an editor in place). It saves about a second after you stop, and as you
  leave; "saving…" / "saved" in the note's label line; Esc or a click away ends it,
  and ONE Ctrl+Z afterwards puts back the note as it was before you started. While
  typing, Space / Z / Delete are text, not canvas keys. The tray shows the same note,
  saving as you type there too (no Save button for this kind). The block keeps its
  fixed height and scrolls inside, as notes on cards already did. Never seen: the
  caret, the checkbox alignment, and how the blue editing outline looks.

- **Compare examine (Nov 14, CANVAS-BRIEF.md C4).** A File card's compare button (or
  "Compare with target" in its menu) now lifts the file AND its target side by side —
  the target fades in when it is not on the canvas — and both turn over by themselves:
  found on the left, expected on the right, one row per compared pair (an audio layout
  adds a row per track), with a connector between each pair of rows: green ✓, red ✗,
  amber ⚠, the rule in its tooltip; "N differences" above. The three columns scroll as
  one. The tray's own "side by side" is unchanged. Never seen: whether rows and
  connectors line up to the pixel, and whether a narrow window scales the pair well.

- **Examine and flip (Nov 14, CANVAS-BRIEF.md C1–C3, sql/025).** Select one card and TAP
  Space (Space held and dragged still pans), or "Examine" in its menu: it flies up from
  its place to 380 × 520 in the middle of the canvas, over a dimmed backdrop; its place
  keeps a see-through copy. F, or a click on it, turns it over (a 3D flip); Space, Esc
  or a click outside flies it back down. The back is every field but the title, under
  the table's section names — or what ⚙ Table settings › "Card back" chooses, in order.
  Settings › This browser › "Card animations" (on by default) turns flight and flip
  into fades; so does the OS's reduce-motion. NEVER SEEN, and the thing most worth a
  look on Color 01/02 (WebKit, NVIDIA): is the flight and the flip smooth, does the
  back come out mirrored (it must not), and does the see-through copy read as "held".

- **Card watermarks and the mini timeline (Nov 14, CANVAS-BRIEF.md B2 + B3, sql/024).**
  ⚙ Table settings → "Card watermark": none / one icon / by a field. "By a field" picks
  the first select (Files → Media) and guesses video, audio, image (→ image sequence)
  and document; "other" and anything unrecognised are one click each. Cards then wear a
  large faint icon bottom-right behind their rows. Never seen: whether 7% (dark) / 11%
  (light) is too faint or too loud, and the icon shapes at that size.
  An Edit's Audio tracks (timeline_audio) now draws on its card as lanes — "A1 5.1"
  with Tone then Mix, every lane on shared columns, the start timecodes under it, at
  most 8 lanes then "+N more" — and the same, bigger, at the top of the tray's Audio
  tracks block. Clip colours are per clip NAME (the same stem is the same colour on
  every lane), grey for a clip with no file (tone); never red.

- **Wrapping titles and the compare button (Nov 14, CANVAS-BRIEF.md B1 + B4).** A card's
  default width now stops at 320px (was 720) and a longer name WRAPS — at spaces, then
  after _ - . /, by character only when there is no break; folded cards wrap too; 8
  lines at most, then "…". Every card without a hand-set width that used to be wider
  than 320 is narrower and taller after this deploy. Check: the title's first line sits
  where it always did; long filenames read well; arrows still meet the card's edge.
  The stack's "no longer matches" badge moved from the title row to the coloured strip.
  On every card of a table with a COMPARING link: a button at the end of the title's
  first line — "✓ match", "✗ 2 differ", "⚠ unsure", or a dashed "no target" — whose
  click (or the card menu's "Compare with target") opens the tray with the side by
  side already open. Never seen: how the colours sit on the light theme.

- **Shared card settings (Nov 14, CANVAS-BRIEF.md Part A, sql/023).** The canvas bar's
  new chip, left of "empty": "cards: shared · Works" (solid) or "cards: this canvas
  only" (dashed), and its menu — Use only on this canvas / Use the shared settings /
  Make these the shared settings. With it shared, hide-empty, colour, glow and the card
  menu's fields and pins change EVERY canvas of that table (the field menu's header
  says "on every Works canvas"). After deploy every canvas you had already set up says
  "this canvas only" and looks as before; untouched ones and new ones share.

- **No automatic hash; size + date instead (Nov 23).** Needs a desktop REBUILD
  (the classifier now records each file's modified time) — deploy the server
  first. To look at: a drop of a big file finishing in seconds with no hash bar;
  the tray's Manifest line saying "· modified <date>"; ▶ md5 / ▶ xxh3 / ▶ sha256
  on it; dropping a moved file onto its card → "Update path?" with the
  before/after table; a re-export over the same name dropped onto its card →
  "Replace file info?" with the Size / Modified rows marked; ▶ md5 on a record
  whose file was re-exported since → refused at once, telling you to drop the file
  onto the record first. Records dropped before this have no date: the dialog says
  "not recorded" and goes by size alone until they are next replaced, moved, or
  hashed.

- **Hashes without steps (Nov 10).** ⚙ Table settings → Desktop tools: the "Hashes"
  note under the steps (and its ⚠ form on a table with no Manifest mapped); the
  record tray's ▶ md5 / ▶ sha256 on the Manifest field; a drop of several big
  files showing ffprobe details on all of them before the first fingerprint
  finishes; the new "fingerprint not stored — …" notice with its record pill.

- HEADING FOLDS and a TABLE'S SCALE in rich text (Nov 9, `client/richtext/folds.ts`,
  `tableScale.ts`; `test/notefolds.ts`) — a chevron in the margin of every top-level
  heading with something under it; Tab on a heading folds it, Shift+Tab folds or
  unfolds all; per browser, never saved into the note. In a table, `− 80% +` at the
  end of the toolbar makes that table smaller (60–100%), saved with the note and
  drawn on canvas cards too. Driven with a real mouse and keyboard in a headless
  Chromium, dark theme. For the owner's eyes: the chevron's place in the TRAY (the
  editor's left padding went from 12 to 24px to make room for it); both in the
  light theme and in Firefox; arrow keys walking past a folded section (the caret
  should skip it; stepping INTO it opens it); a real pasted table at 60–70%; Shift+Tab
  no longer leaves the editor backwards (it folds) unless the cursor is in a list or
  a table. Found on the way and fixed: Ctrl+Enter added a line break before saving.
- A NOTE AS A PAGE (Nov 9, `NotePage.vue`, `#/note/<record>/<field>`;
  `test/notepage.ts`) — one rich text field filling a browser tab: "open ↗" on the
  field in the tray, or "Open “…” in a tab ↗" in a row's or a canvas card's menu
  (not in the desktop app: one window, no tabs). Looked at in a headless Chromium,
  both themes, on one made-up note. For the owner's eyes: the 750px column and the
  15px text (`--note-col` and the `.rte.page` block in RichTextEditor.vue are the
  two numbers); a real pasted email's table running wider than the column; a
  screenshot wider than the column (it starts on the text's left edge and runs
  right); the two top lines staying put on a long note in FIREFOX; the browser's
  "leave this page?" on closing a tab with unsaved words. Seen on the way, not
  touched: in a tray at its default width the editor's hidden Save button wraps
  onto a second toolbar line, so the bar is two lines tall.
- LIGHT THEME (Oct 29, `src/client/theme.css`, Settings › This browser › Theme;
  `test/theme.ts`) — viznotes' "paper" on spatialdb's surfaces, looked at in a
  headless Chromium on the seed data only (home, grid, tray, canvas, Settings).
  Never seen: a GROUPED grid (the three group bands and their count chips), colour
  rules (the six tints' washes, capsules and card halos — the light tints are
  viznotes' paper note colours at a 0.16 wash, chosen blind), a report's bands, a
  kanban, a calendar's chips and weekend shade, the login page, the desktop
  notices and the video layout strip's kinds. Each is one token in the light block.
  Every `<select>` is drawn by the app: check its chevron reads on the light
  controls surface. Revised the same day to the owner's automata ladder: stage on
  the paper (#bab5a1), chrome a step down (`--bg-chrome` #a8a593: tree, view bars,
  tray head/foot), wells below that; then tuned by the owner in a live mock: cards
  #a19f91, headings (grid header, tray labels) #898776, text #111111.

- DENSE TRAY (Oct 17–18, `RecordPanel.vue`, `client/fieldFolds.ts`; `test/fieldsections.ts` F5)
  — the mockups were agreed (one row per field, a label cell at a uniform best-fit
  width; block fields fold to their card line):
  * EVERY field is a row: label cell | value cell, 27px, a hairline under each, no
    boxes; the label column is the LIGHTER one (`--bg-head` / `--head-text` over
    the well). The tab-on-a-box language is gone. Is the label/value contrast right
    now? Does the 12px label read against the 13px value?
  * `--label-w` is ONE width for the whole tray: the widest field name on this
    table (measured with a canvas in the label font, + ★ / verdict / fold-chip
    room), clamped 64–180px; past 180 the name ellipsizes (full name in its title).
    Check a table whose longest label is "Input to Online Edits" at your usual tray
    width — the value column must not starve.
  * BLOCKS — long text, rich text, attachments, structured (audio/video layout,
    manifest), a junction's nested table: the row prints the card's one-line summary
    ("2 tracks / 8 ch", a note's first line, "3 files") while FOLDED. OPEN, the
    label bar runs the full width (the summary cell takes the label shade and its
    text wipes out to the right, 0.18s), the editor hangs under it, and an ACCENT
    LINE runs down the left of the whole block — header and editor — so where it
    ends and the next row begins is plain. That line means one thing only; the
    focus/editing left line is gone (editing = a wash on the value cell). A chevron
    CHIP at the label's left folds it (right = folded, down = open). A click on the
    summary unfolds a folded block and EDITS an open one — only the chip folds. Is
    the chip the right weight? Too heavy, drop its background. (A 6px gutter between
    the accent rule and the rows was tried and reverted: messy.)
  * Folds are per browser, per VIEW and field (`spatialdb.tray.fieldFolds`,
    `table:<id>:<field>` / `canvas:<id>:…` / `report:<id>:…`): a layout folded in
    the Files grid stays folded on the next file there, and is open on the canvas.
    A grid's SAVED views share one key (the table's) — say if you want it per view.
    Every block starts unfolded; only folds are stored. Enter/Tab skip a folded
    block's editor; editing a folded block (a new record landing on its long text)
    unfolds it first.
  * Link rows: pills one per line down the left; "add another…" at the right end
    of the last line — on one link, the same line as the pill; several, the label
    at the top of the cell.
  * Editing: a line down the row's left edge (accent focused, green editing) and a
    wash on the value cell. The CellEditor input sits in a 27px row — check a date
    input and a select in Chromium and Firefox.
  * A row field's ⤴ show / "ffprobe…" sit at the right end of its value cell; a
    block's ▶ md5 / running job at the right end of its summary line.

- COLOUR RULES (Oct 17, `src/contract/colorRules.ts`; `npm run test:color`) — the
  mockups were agreed, the pixels were not seen:
  * GRID: "colour" in the view bar, beside group. A painted row is a wash over its own
    background (banding still shows through) plus a 3px stripe on the # cell; a
    painted CELL is the tint's capsule-strength fill with a hairline ring, empty cells
    included. Is the wash (0.13) enough, too much? Does the stripe fight the open
    record's accent stripe on the same cell (the accent wins)?
  * CANVAS: "colour" on the top bar; per-table tabs inside; "mark: glow / ring". A
    glow is a 1px tinted ring plus a 22px halo OUTSIDE the card; the header keeps the
    table's colour. Two glowing cards close together smear — that is what "ring" is
    for. Check the halo is not clipped at a card's bottom-right (the link handle
    hangs there) and that fit (Z) leaves room for it — it does not pad for the halo.
  * REPORT: "colour" block in the level editor (the tray), with "+ rollup…" lines when
    the level has rollups. A painted band's stripe is 4px at its left; the rule's
    label sits after the record's name in small caps in the tint.
  * The six tints are App.vue `--tint-*`; the swatches in the editor are the same six.
    If grey reads as "disabled" rather than "a state", say so.

- LINKING ON THE CANVAS — everything here is positional, and none of it has been seen:
  * the HANDLE: a 10px ring at the right end of a link row, inside the card's
    padding, appearing when you hover the row or select the card. Is it findable?
    Is it where you would reach for it? (It is always on the RIGHT, even when the
    arrow for that row leaves from the left.)
  * the dragged line should start at that row and follow the pointer; valid cards get
    a dashed outline, the one under the pointer a solid one.
  * arrows should be easy to hit (14px invisible hit width) without getting in the
    way of panning; a selected arrow turns accent-coloured with a label at its middle.
    Check the label's box fits its text — its width is ESTIMATED from the character
    count (6.6px each), not measured.
- NOTES ON CARDS — a fixed 132px window under the rows. Check: text size (11px) is
  readable at your usual zoom; an image scales to the card's width; the wheel
  scrolls the note when the card is SELECTED and pans otherwise; resizing the card
  taller gives the note the room; and arrows still meet the right rows.
- SIGNING IN — the login screen (centred box), Settings → You / Users. Try: a wrong
  password; signing out; and the one that matters — leave a tab open until the
  session is gone (or delete your row from `sessions`), make an edit, and check the
  login screen says your change is waiting and that signing in saves it.
- THE STEADY EDITOR — check nothing moves when you click into it, type, or save;
  that the bottom edge drags to resize (and is remembered); that the status word
  ("saved" / "unsaved", with the Save button beside it) is noticeable but quiet; and
  that 340px is a sensible default height in a tray of your usual width.
- THE NEW SHELL — all of it is layout. The tree (240px), the tab bar, the canvas's
  context bar now at the TOP, the tray with its splitter on the right, the status
  readout (should never change width), the dialogs (centred, focus in the field;
  a delete confirm should open with focus on Cancel).

`test/ui.ts` has no layout and no paint. These work in it and are unverified in a
real browser — if one is off, it goes in the table above.

- The selection ring: drawn, unclipped, and visibly different while editing (green)
  and when the grid does not have keyboard focus (grey).
- Keyboard scrolling: arrowing past the bottom or top edge should scroll the row
  into view, clear of the sticky header. Pure arithmetic, untestable without layout.
- Clicking a checkbox and then using the arrow keys. Focus is handed back to the
  grid in code; happy-dom does not move focus on click, so this was never exercised.
- A second click on a selected cell opening the editor, and the editor's text
  being selected so that typing replaces it.
- The sort / filter / fields dropdowns (still not driven by any test).
- The column-header popovers ("⚙" field settings, "+" add field): same
  fixed-position-from-a-rectangle approach as the link picker, so same risk. The
  "+" one is right-aligned so it should not run off the screen edge. The ⚙ only
  appears on HOVER over a header — check it is discoverable enough.
- The record panel: a 420px drawer over the right edge. Check it does not cover
  what you are working on (it overlays; it does not push the grid/canvas aside),
  and that the link picker opening INSIDE it is positioned sensibly.
- Canvas: card heights are computed, not measured — check the arrows actually
  meet the card edges, especially on folded cards and cards with 0 or many rows.
  Also the right-click menu position, and whether double-click-to-create lands
  the card under the cursor.
- SCOPE — the second breadcrumb: `› [All Projects ▾]`, turning accent-coloured when
  narrowed. Check it reads as "where I am", that the "in Duke" / "not scoped" badge
  in the grid toolbar is noticeable without shouting, and that the "membership"
  tick box on a link field's settings is findable. To try it: a section with a
  scope table (section ⚙), and a link field to that table with membership ticked.
- BOARDS AS RECORDS — after migrating, your canvases are rows in a "Canvases" table
  (kind: boards). Check: the canvas picker still lists them by name; "▦ open" on a
  row goes to the board; renaming the row renames the canvas everywhere; a board
  placed on another board opens it on double-click (the record panel is then
  reached from the right-click menu → "Open record").
- HOME and the BREADCRUMB — the first thing a colleague sees. Cards in a grid; the
  ⚙ on a card appears on hover (admin). In the header, "spatialdb › [section ▾] ⚙":
  check the section dropdown reads as a breadcrumb and not as a form control, and
  that the address bar changes as you move (and that Back does what you expect).
- RICH TEXT — the editor mounts and saves in the tests, but nobody has SEEN it.
  Check: typing feels right; the toolbar buttons light up for the current format;
  Ctrl+B/I work; pasting a screenshot (Print Screen, then Ctrl+V) drops an image
  in; pasting an email keeps its tables; the ⇤ button widens the panel. Pasting is
  the part happy-dom cannot exercise at all — the clipboard path is untested.
- ATTACHMENTS — thumbnails at 96×72, the × on hover, drop highlighting.
- THE DOCK — all layout, none of it visible to the tests. "▤ table" on a canvas:
  the grid should take the left ~460px with a draggable splitter; the ◧/⬓ button
  (or Ctrl+Shift+B) moves it to the bottom. Check the canvas still fills the rest
  and still pans/zooms correctly after a resize, and that the record panel (right)
  does not fight the dock (left).
- DRAGGING ROWS: press a row NUMBER and drag onto the canvas. A ghost should follow
  the pointer, brighten over the canvas, and the cards should land with their
  top-left at the drop point. In the tests every element is 0×0, so "did it land
  where I dropped it" has never actually been observed.
- PORTS — the thing most worth looking at. Unfold two linked cards that show the
  link field (and, on the target, a backlink field): the arrow should run from one
  ROW to the other, at the rows' vertical centres, touching the card edge. Fold
  either and it should move to that card's edge. Check a card you have resized.
- Arrow colours against the dark canvas, the coloured dot on port rows, and the
  legend popover (▾ beside "arrows: all") opening ABOVE the control bar.
- The command palette: centred near the top, dimmed backdrop. Check the result rows
  read well (label · table · other values) and that "on this canvas" is visible.
  "At the cursor" means where the pointer last was over the canvas — check a
  placed card lands where you expect, and that Shift+Enter cascades sensibly.
- Backlink chips (italic, like lookups) in the grid and as clickable chips in the
  panel's field and its "Referenced by" section.
- Lookup cells: italic and slightly dimmed to read as "not yours to edit". Check
  that distinction is visible but not distracting.
- The link picker's POSITION: it is `position: fixed`, placed from the cell's
  on-screen rectangle, which is all zeros headlessly. It should open exactly over
  the cell it edits, and close if you scroll the grid underneath it.
- The column-width fix: entering edit mode should no longer change any column's
  width. Verified only as a mechanism (the value stays in the DOM, hidden, under
  the editor) — not as pixels.

## Fixed

| Note | What it was |
|---|---|
| Links and backlinks rendered four different ways (bordered chips in the grid, italic button chips in the tray, plain draggable text on cards, joined text on kanban) — confusing. | ONE pill everywhere (`RecordPill.vue`, global `.pills`/`.pill` styles in App.vue): at rest just the name; hover the cell / field / card row and every name becomes a bordered pill; hover one and its ⤢ (open) and × (remove the link — or delete the pair, on a junction column) show, space reserved so nothing shifts. Click opens; in the tray and on cards a press that moves drags the record onto a canvas. Backlink pills stay italic. Not seen rendered — check the card rows: a pill sits 6px in from where plain text sat. |
| Some pills had ⤢ and some (junction pairs) did not; a click anywhere on a pill opened the record — easy to hit while selecting or dragging. | Every pill has the ⤢ on hover and ONLY the ⤢ opens (like a column sorting only from its glyph); a click on the name does nothing, a still press on a draggable pill does nothing. A junction pair's pill also has ✎ (change its status — grid, tray, and now the canvas card, anchored at the card). Pair label order flipped to "Texted Master › Uploaded": the deliverable is the intent, the status follows. |
| No way to duplicate a record or copy a value between records. | **Duplicate** (`duplicate.ts`): Ctrl+D on the selected rows, ⧉ on the row handle beside ⤢, ⧉ in the tray header, "Duplicate record" in the card menu. Copies every value but created_at/created_by (the copy is created now, by you), the outgoing links, not backlinks, not junction pairs, not placements; the primary text gets " (copy)"; not offered on junction tables. One Ctrl+Z. The grid jumps to the copy wherever the view's sort puts it; the card menu places the copy beside the original. **Copy/paste** (`cellClipboard.ts`): Ctrl+C / Ctrl+V on a grid cell or a focused tray field — like data only (text group, number, date, checkbox, select if the target HAS the choice, multi-select, link if both point at the same table — replaces all, a single target takes the first). Goes through the system clipboard as text, so it pastes out to a spreadsheet and plain text pastes into text/number/date cells; anything refused says why in a notice and writes nothing. Resolving pasted names to links: later. The row-handle column widened 56→68px for the second glyph. **Oct 17:** EVERY type copies now — the inventory is walked by `test/clipboard.ts` from FIELD_TYPES and every shape, so a new type cannot ship un-copyable (video layout had): structured of any shape, rich text, attachments, backlinks (a link and a backlink are one group, the far table decides), and lookup / Created / Created by copy as text (nothing pastes into them); only a junction's column does neither. A RANGE (Shift+arrows, Shift+click) pastes the one copied value into every cell — one batch, one Ctrl+Z, the refusals counted in one notice — and Delete clears a range. The video layout editor got copy/paste buttons like the audio editor's; both now use the cell clipboard, so a button and Ctrl+C are one clipboard. In the tray a Ctrl+C inside a structured editor's own input is that input's, not the field's. |
| Ctrl+V popped a "Paste" button (Firefox) that had to be clicked before the paste went through. | `navigator.clipboard.readText()` asks for permission, and Firefox answers with that button on every read. Copy and paste now go through the browser's `copy` / `paste` EVENTS on the focused grid or tray field — text via `clipboardData`, no permission, no prompt; the in-app value still rides alongside. |
| Schema work with many fields meant one column header at a time; Table settings was neglected (the singular-name input had lost its label — that was the mystery "(optional)" box — and "Add standard Files fields" was a hard-coded convenience nobody asked for). | Table settings is now the schema editor: the field list is its body — grip to drag (rows slide, one batch on release, the ★ previews which field would become the primary), ★ / name / type / one-line summary, ↑↓ for the keyboard, ⚙ unfolds the field's full settings (rename, choices, arrows, compare, delete) under the row, and "+ add field" is the same form as the grid's, kept open so Enter adds and the focus returns for the next. Singular name labelled again. "Add standard Files fields" removed, with its contract constant; File drop creates the fields its recipe needs on its own. Wider dialog. Not seen rendered — check the drag feel and the row density. |
| Audio layout editor: a hint in every cell ("name — Full mix, M&E, Dialog…", "lang") made ten tracks the busiest thing in the tray. In the comparison, a layout pair showed as truncated JSON on both sides — useless for seeing what differed. | Editor: a header row (#, format, name, channels, lang), empty cells. Comparison: a structured value reads as its summary everywhere ("2 tracks / 8 ch (5.1, 2.0)"), and side-by-side draws a layout pair TRACK BY TRACK — found left, expected right, aligned by track number, format · name · channels · lang, the tracks the diff points at (or beyond the shorter layout, or all of them for a count/order/grouping issue) in red — with the diff's own issue lines beneath. |
| The record tray read as "heading, then box" per field — a tall list of pairs, intimidating on a big record. | The label is a TAB on its box: same border and background, sitting 1px into the box so its bottom edge opens into it, the box without its top-left radius — one shape per field. ★ and the compare ⚠ ride in the tab. Focus / editing / read-only colour the tab and box together (CSS vars on the field). Rich-text blocks get the same tab with the editor's 6px radius. Same height as before; the gain is grouping, not density. |
| A hand-resized card did not grow when a link row grew (three deliverables added to a Work drew over each other). | A stored height is a FLOOR-checked minimum now: `effectiveHeight` = max(user height, what the rows need); rich blocks stay the flexible part. |
| Links in the tray wrapped in a flow — a long deliverable name was unreadable. In the grid, eight links looked like three. | Tray: links, backlinks and pairs one per LINE. Grid: `CellPills` MEASURES — the pills that fit at natural width show, the rest are hidden and a **+N** badge at the cell's right edge says how many (none when all fit); re-measured on column resize. A first cut shrank three pills to stubs, which made a full cell look empty. The badge opens the record. Referenced-by in the tray stays a flow. |
| A card row with several values was one row tall (`.card-field { height: --row-h }`) whatever the arithmetic counted — the values drew over the rows below, resize or not. | `.card-field.tall` is `height: auto`; `.card-line` is one `--row-h`, the unit `cardLayout.rowLines` counts. Pre-existing; the pills only made it visible. |
| A reload, or coming back with the browser's Back, landed on Home. | Not the router: during hydration the pickers watcher set `tableId`, the URL mirror fired with the section still null, and wrote `#/` over the real address a tick before it was read. The mirror now never writes a HOME route before boot. Also: a bare address (no hash — the desktop window) opens where you last were. `test/route.ts` — the first cold start on a deep link. |
| Tray hard to parse; tan header kept white text | Fields and the comparison strip in recessed wells; contrast-based text flip. The value boxes inside the well keep their old tone — judge whether they want a step lighter |
| Arrows from field rows; hover-dimming flicker; one-line link rows; light headers with light text | Arrows from the card edge; modes always/focus/off with selection-based dimming; vertical link lists; luminance-flipped header text — none of it seen rendered |
| An open record closed when going to a canvas or another section | Persists across all navigation (only closes if the board being opened IS that record) |
| Link pills' ⤢ too small to hit; the wheel mode reset to trackpad per canvas | The whole pill opens the record (× removes); wheel mode remembered per browser |
| Field settings popover off screen for the rightmost columns | Popover measures itself and stays on screen |
| "+ new view" / "+ new board" different designs | Same style |
| Matching compared fields showed nothing | Green ✓; and the cue now also in grid cells and board cards |
| Port dots astride the card edge | Inset 4px |
| Canvas defaults switch re-defaulting per canvas | One session-wide switch |
| "+ add" in the defaults bar stuck on the last picker | Resets |
| Board hid the plain grid | Permanent built-in Grid |
| The docked grid "doesn't jive" with a future split-pane system. | Removed entirely. **Check the canvas still fills its area** — its wrapper element went with the dock, and a collapsed canvas is exactly what the headless tests cannot see. |
| No way to follow a linked pill to its record. | ⤢ on every link / backlink pill, grid and tray; opens the record on the right. |
| Compare did not belong in the audio layout cell. | Removed; the diff function and endpoint remain for a future validation area. |
| Links could not be made or removed on the canvas; arrows did not say what they were. | Drag from the handle on a link row to a card of the right table to link; click an arrow to select it and see its field's name; right-click it → Remove this link… → confirm. |
| Rich text and images did not show on canvas cards ("[image]"). | A note is now a formatted block under the card's rows, images included, in a fixed-height window that scrolls inside itself. To see it: right-click a card → "Fields on … cards…" and tick the rich text field. |
| The view system was half-baked: you could make views but not see a list of them. | The view tabs looked like any other toolbar button. One control now — `VIEW Grid ▾` — names the current view and, opened, lists them all with rename / duplicate / delete and what each one does. In the table's toolbar, not the tree (the owner's call). |
| The rich text editor was jumpy. | It swapped a rendered view for an editor on click, and a toolbar appeared. Now it is always mounted, with a permanent toolbar, a fixed height you resize by dragging, and a status word instead of things moving. |
| Canvas / Table / History tabs "don't make sense anymore" now that the sidebar exists. | Removed. The tree is the navigation. History moved into Settings, a footer at the bottom of the tree. |
| **Canvases completely broken after the shell rewrite**: blank, no dot grid, no interaction, the browser's context menu on right-click. | Rewriting the header's CSS deleted the block it sat in — which also held `.workspace`, `.dock`, `.splitter` and `.drag-ghost`. With no `.workspace` sizing the canvas had ZERO HEIGHT. 800 tests stayed green: happy-dom has no layout. Restored, and `test/sections.ts` now has a STYLESHEET GUARD — every class the layout depends on must have a rule in the built CSS. (Its first version was fooled by a comment mentioning `.workspace`; it strips comments now, and was red-checked.) |
| The "▤ table" button in the canvas's bar was a raw white browser button. | It is passed into CanvasView through a slot, and scoped CSS does not reach slot content. Styled with `:slotted()`. |
| Checkboxes in field settings ("membership", "advanced") sat in the middle with their label at the far right. | A leftover GLOBAL rule from the phase-1 debug grid, `.grid input { width: 100% }`. The popovers are inside the grid's `<table>`, so every checkbox became a full-width box with its tick drawn in the centre. Removed; found from the owner's screenshot — invisible to the headless tests. |
| "Projects" looked indented one step too far next to "Everything". | The tree reserved an icon slot even for a section with no icon, while Everything had its ∗. The slot exists only when there is an icon; the ∗ is gone. |
| The tabs sat beside the tree, so they read as belonging to the selected row. | Full width, above the tree: tabs are the broad choice, the tree is where within it. |
| Going from a scope's contents back up to its sibling ("Duke 101" → "Unassigned") was not visible. | The deepest unfolded level sits in a recessed WELL: darker, inset shadow, an accent rule down the left. (His idea.) |
| Nothing said which tables a scope narrows. | A "scoped" tag in the accent colour, beside the existing grey "boards" tag. |
| Creating or deleting a record made the header jump. | "N queued" / "N in flight" badges appearing and disappearing. One fixed-width status readout now. |
| Canvas / Table / Schema / Undo were buttons. | Real tabs: Canvas · Table · History. Schema removed; its table-level controls are in the tree's ⚙ → Table settings. |
| Per-tab controls were mixed into the header. | A context bar under the tabs: the grid's, and the canvas's (moved up from a floating bar). |
| Tables and canvases were dropdowns. | A left tree: sections › scopes › Tables / Canvases. ☰ hides it. |
| The record panel floated over the right edge, covering the "+" column. | A tray beside the viewport, resizable. |
| Sort / filter / fields menus stayed open. | Any press outside closes them. |
| Browser dialogs. | The app's own, everywhere. |
| Backlink chips in the record panel were unreadable (dark on dark). | They are `<button>`s, and a button does not inherit text colour — the browser's default near-black was showing. Explicit accent colour now; the grid's were `<span>`s and unaffected. |
| The field-settings ▾ in a column header looked like part of the sort arrow. | It is a ⚙ now. |
| Toggling card fields → a wall of `500 internal error`. | Migration 005 not applied, and nothing said so. Server now answers 503 naming the file and command; one banner line instead of one per retry; `npm run dev` applies pending migrations. |
| Unplace and canvas movement had no undo. | Ctrl+Z / Ctrl+Shift+Z everywhere, plus ↶ ↷ in the header. Moves, resizes, folds, place/unplace, cell edits, links, settings; deletes too (via the server). |
| The ⤢ over the row number jittered the grid. | It changed layout on hover; now it only changes paint. |
| "(3)" after the canvas name. | Card count — now " · 3 cards". |
| Selection box cut off at the left and right edges. | It was the browser's focus ring on an `<input>` inside a wrapper that must clip. The ring is now an inset outline on the cell itself. |
| Enter flashed the field and did nothing. | Every cell was a permanently live input. Now select-then-edit: arrows/Tab move, Enter/F2/typing edit, Enter commits and moves down (stays put on the last row), Tab right, Shift+Tab left, Escape cancels, Delete clears, Space ticks. |
| Entering edit mode made the whole column wider, snapping back on commit. | Auto-layout table + an `<input>`'s built-in ~20-character preferred width. The value now stays rendered (hidden) under an absolutely-positioned editor, so it keeps sizing the column. Fixed per-column widths (resizable, as in Airtable) are the proper long-term answer — polish pass. |
| `lookup` fields could not be configured. | Built: pick a link to follow and a far field to show. Read-only, live, sortable, filterable; shows "broken lookup" if what it depends on is deleted. |
| Schema tab listed every table at once. | Field editing moved into the grid's column headers; the schema tab stays as the explicit designer, showing one table (the open one) with "all tables" a click away. Both are the same two components. |
| One table showed a "Grid" view tab and another did not. | Views are created lazily on the first sort/filter/hide. A placeholder "Grid" tab now always shows. |
| Schema tab was empty; no way to create a table on a fresh database. | The `<SchemaEditor>` tag was deleted from `App.vue` during the grid extraction. `noUnusedLocals` and `test/ui.ts` U1 now guard it. |
| "connecting" for ~25 s. | Proxies hold headers until the first body byte; an idle stream's first byte was the keepalive. Server now opens with a comment frame. |
| Table tab said "no tables" after creating the first one. | Pickers were only initialised on mount. |
| Typing a non-number into a number cell ERASED the existing value. | `<input type="number">` reports garbage as `''`, which the grid reads as "clear". Found by `test/ui.ts`, not by a person. |
| Undo tab said "nothing destructive yet" right after a delete. | Listed once on open, before the delete had flushed. Now follows the stream. Found by `test/ui.ts`. |

## Oct 17 — group bands, contrast

| Finding | Done |
|---|---|
| Group headers rendered at row weight: a tiny grey label, the name at body size, a band barely off the rows. Nesting read only from indent. | Every level is a TINTED band with its own rule (the owner's pick, "D", from mockups): the outer level the deeper blue, 38px, name 16px/650; the inner a lighter blue, 34px, 14.5px/600; count badges in the accent tint; rules in shades of the accent, never grid-line grey. The window maths moved from `index × ROW_H` to per-item offsets (`offsets`, binary-searched), so headers may be taller than rows. Tokens: `--bg-group-0/1`, `--group-rule-0/1`, `--group-edge-0/1`, `--group-text-0/1` in App.vue. |
| Low-contrast text everywhere `--text-faint` (#555, 2.1:1) was used as TEXT: the `#` column, WORK/RECIPIENT labels, "(empty)", view labels, hints, "no choices". And number VALUES were drawn faint and 11px — the bare `.num` rule for the row-number column was catching `span.value.num` too, so the Oct 1 "numbers like any value" never took. | Ladder raised: faint #8a8a8a (5.0:1 on the app background, 4.4:1 on controls), muted #9e9e9e (6.3:1), secondary #bbb (9:1). Row-number styling scoped to `td.num`/`th.num`; a number value has no class of its own and is drawn like text. |
| No way to size the UI for the monitor it is on (a 4K desk vs a laptop). | **UI size** slider in Settings › This browser, 75–200% (`client/uiScale.ts`), per browser like the other prefs. In the desktop client it is the webview's own zoom (permission `core:webview:allow-set-webview-zoom`, granted at runtime in lib.rs — rebuild needed). In a browser it is CSS `zoom` on `<html>`, and every place that turned a viewport measurement (clientX, a rect, innerWidth) into a page pixel now goes through `vp()`/`rectVp()`: the pickers' fixed lists, the row menu, column resize and reveal in the grid, the canvas transform, pan, wheel-zoom, card drag/resize, stack drag/resize and the canvas menus. Checked in Chromium at 150%: a picker list lands on its input; a card follows the pointer 1:1 and the stored move is in world units. |

