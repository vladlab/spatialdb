<!--
  App shell. Four views over one store: the canvas (phase 2), the grid and the
  schema editor (phase 3), and the undo list.

  The store is created once here and passed down. Everything below it reads the
  same reactive state, so a card moved on the canvas and a row edited in the table
  are the same record — which is the whole premise of placement-as-relation.
-->
<template>
  <!--
    THE SHELL.

      top bar      where you are (breadcrumb) · find · undo/redo · status
      tree         sections › scopes › TABLES / CANVASES, and a Settings footer.
                   It IS the navigation: there are no Canvas/Table tabs. They were
                   added with the tree and lasted a day — once the tree lists tables
                   and canvases, what you clicked already says which you are looking
                   at, and the tabs only repeated it. (History moved into Settings.)
      context bar  belongs to what is OPEN: the grid's views/sort/filter, the
                   canvas's zoom and arrows. Inside GridView / CanvasView, at the top.
                   (There was a grid DOCKED beside the canvas for a while. Removed at the
                   owner's request: a one-off dock does not fit the split-pane system he
                   wants later, and that design should be free to decide how two views
                   share a screen.)
      viewport     the grid or the canvas
      open cards   (client/hand.ts — was: the record tray, then the dock) the hand is a
                   strip at the BOTTOM; pinned cards float at the right; lifted cards
                   are up over the body. Formerly: RIGHT, and it takes its own space — it shrinks the viewport
                   rather than floating over it, so the grid's "+" column stays
                   reachable and "fit" fits what you can actually see. It sits UNDER
                   the context bar, not beside it: the stage is a grid whose first
                   rows are the open view's bars, full width, and whose last row is
                   the view's body with the tray at its right. The bar used to be
                   inside the same column as the body, so opening the tray squeezed
                   it: "arrows: always" wrapped to two lines, the defaults bar ran
                   into it. A bar's controls are a fixed shopping list; the tray is
                   half the window — they never had to share a width.

    It replaced a single header row that had grown four dropdowns (section, scope,
    table, canvas), four buttons dressed as tabs, and a status readout whose width
    changed — which is what made the whole header twitch on every write.
  -->
  <!-- Until the server says who you are, the app IS the login screen. -->
  <LoginPage v-if="store.auth.value === 'out' || store.auth.value === 'setup'" :store="store" />
  <!-- A NOTE AS A PAGE (NotePage.vue, router.ts `NoteRoute`): one rich text field of one
       record, in a browser tab of its own. Drawn INSTEAD of the shell, once the schema
       is in (`ready`) so it can tell a missing field from one not loaded yet. -->
  <div v-else-if="store.auth.value === 'in' && note" class="note-host">
    <NotePage v-if="ready" :key="note.record + note.field" :store="store" :record-id="note.record" :field-id="note.field" />
  </div>
  <!-- THE FRAME: the app, and — at the far right of everything, full height, only while
       something is waiting in it — the Incoming tray (client/incoming.ts). The tray is a
       real column: the app gives up its width to it; nothing floats over anything. -->
  <div v-else-if="store.auth.value === 'in'" class="frame" :class="{ 'has-incoming': incoming.length > 0 }">
  <div class="app">
    <header class="topbar">
      <button class="ghost tree-toggle" :class="{ on: treeOpen }" title="Show or hide the navigation tree" @click="treeOpen = !treeOpen">☰</button>
      <nav class="crumbs" aria-label="Breadcrumb">
        <a class="crumb home-crumb" href="#/" title="Home — all sections">spatialdb</a>
        <template v-if="sectionKey !== null">
          <span class="sep">›</span>
          <span class="crumb section-crumb">{{ section ? (section.icon ? section.icon + ' ' : '') + section.name : '∗ Everything' }}</span>
          <template v-if="scopeApi.available.value">
            <span class="sep">›</span>
            <span class="crumb scope-crumb" :class="{ narrowed: scopeApi.scope.value.kind !== 'all' }">{{ scopeApi.scope.value.kind === 'all' ? `All ${scopeTableName}` : scopeApi.label.value }}</span>
          </template>
          <template v-if="currentName">
            <span class="sep">›</span>
            <span class="crumb leaf-crumb">{{ currentName }}</span>
          </template>
        </template>
      </nav>

      <span class="spacer" />
      <button class="ghost find" title="Find any record (Ctrl+K)" @click="paletteOpen = true">⌕ find</button>
      <button class="ghost hist" :disabled="!store.canUndo.value" title="Undo (Ctrl+Z)" @click="store.undoLast()">↶</button>
      <button class="ghost hist" :disabled="!store.canRedo.value" title="Redo (Ctrl+Shift+Z)" @click="store.redoLast()">↷</button>
      <!-- FIXED WIDTH. This used to be three spans that came and went ("3 queued",
           "1 in flight"), and every write shoved the rest of the header sideways. -->
      <span class="status" :class="store.streamState.value" :title="`seq ${store.lastSeq.value}`">
        <span class="dot" />
        <span class="status-text">{{ statusText }}</span>
      </span>
    </header>

    <div class="body">
      <NavTree v-if="treeOpen" :store="store" :section-key="sectionKey" :scope="scopeApi"
               @go-section="goSection" @section-settings="sectionSettings = $event" @settings="settingsOpen = true" @log="logOpen = true">
        <template #contents>
          <NavContents :tables="treeTables" :canvases="canvasRows" :reports="reportRows" :calendars="calendarRows" :view="view" :table-id="tableId" :canvas-id="canvasId" :report-id="reportId" :calendar-id="calendarId"
                       :scoped-table-ids="scopedTableIds"
                       @open-table="openTable" @open-canvas="openBoard" @open-report="openReport" @open-calendar="openCalendar"
                       @table-settings="tableSettings = $event" @new-table="newTable" @new-canvas="newCanvas" @new-report="newReport" @new-calendar="newCalendar" />
        </template>
      </NavTree>

      <div class="main">
        <HomePage v-if="sectionKey === null" :store="store" :is-admin="store.me.value?.role === 'admin'" @open="goSection" />
        <template v-else>
          <div ref="stageRef" class="stage">
            <div class="viewport">
              <!-- `open-record-id`: the record in the tray — its card (and, in the grid, its
                   row) is marked, so the tray never has to be matched to its record by name. -->
              <CanvasView v-if="view === 'canvas' && canvasId" ref="canvasRef" :key="canvasId" :store="store" :canvas-id="canvasId" :open-record-id="openRecordId"
                          :drop-target-id="dropTarget?.recordId ?? ''" @open-record="openRecordId = $event" @open-board="openBoard" @open-report="openReport" @open-calendar="openCalendar" />
              <p v-else-if="view === 'canvas'" class="hint">No canvas open — pick one in the tree, or press + beside “Canvases” to make one.</p>

              <!-- Keyed by table so switching tables is a fresh component: scroll
                   position, search text and the "rows I just made" set all reset. -->
              <GridView v-if="view === 'table' && tableId" ref="gridRef" :key="tableId" :store="store" :table-id="tableId" :open-record-id="openRecordId"
                        :drop-target-id="dropTarget?.recordId ?? ''" :pad-right="pinsPad" @open-record="openRecordId = $event" @open-board="openBoard" @open-report="openReport" @open-calendar="openCalendar" />
              <p v-else-if="view === 'table'" class="hint">No table open — pick one in the tree, or press + beside “Tables” to make one.</p>

              <!-- A report is DERIVED each time it is looked at (ReportView.vue). Keyed
                   like the grid, so switching reports is a fresh component. -->
              <ReportView v-if="view === 'report' && reportId" :key="reportId" :store="store" :report-id="reportId"
                          @open-record="openRecordId = $event" />
              <p v-else-if="view === 'report'" class="hint">No report open — pick one in the tree, or press + beside “Reports” to make one.</p>

              <!-- A calendar is DERIVED each time it is looked at (CalendarView.vue). -->
              <CalendarView v-if="view === 'calendar' && calendarId" :key="calendarId" :store="store" :calendar-id="calendarId" :open-record-id="openRecordId"
                            @open-record="openRecordId = $event" />
              <p v-else-if="view === 'calendar'" class="hint">No calendar open — pick one in the tree, or press + beside “Calendars” to make one.</p>

            </div>

            <!-- OPEN CARDS (client/hand.ts). Three stage children share the body's cell with the
                 view; none of them resizes it.
                   PINNED  cards float at the right, above the view. The layer takes no clicks
                           itself — only its cards do — and the grid is given scroll room to
                           bring its last columns out from under them (`pad-right`).
                   LIFTED  cards are up over the whole body (CardExamine.vue).
                   THE HAND is a real strip in the stage's last row: every record being kept
                           track of, as a stub. -->
            <div v-if="floating.length" ref="pinsRef" class="pins" aria-label="Pinned cards">
              <RecordPanel v-for="c in floating" :key="c.id" :data-pin="c.id" :class="{ current: c.id === ringId }" :style="{ width: PIN_W + 'px' }"
                           :store="store" :record-id="c.id" :pinned="c.pinned" pinnable
                           @close="c.pinned ? unpin(c.id) : (openRecordId = '')" @pin="pinRecord(c.id)" @unpin="unpin(c.id)" @open="openRecordId = $event"
                           @open-board="openBoard" @open-report="openReport" @open-calendar="openCalendar" />
            </div>
            <div v-if="liftedShown.length" class="lift-layer">
              <CardExamine :store="store" :ids="liftedShown" :from-rect="rectOf" :place="view === 'canvas' && canvasRef ? placeState : undefined"
                           @close="putAllDown" @pull="(id: string) => openBeside(id)" @put="putDown" @pin="pinRecord" @place="placeLifted"
                           @open-board="(id: string) => { putAllDown(); openBoard(id); }" @open-report="(id: string) => { putAllDown(); openReport(id); }" @open-calendar="(id: string) => { putAllDown(); openCalendar(id); }" />
            </div>
            <HandStrip :store="store" :label-of="(id: string) => derived.labelOfId(id)" />
          </div>
        </template>
      </div>
    </div>

    <SectionSettings v-if="sectionSettings" :store="store" :section-id="sectionSettings" @close="sectionSettings = ''" />
    <SettingsDialog v-if="settingsOpen" :store="store" @close="settingsOpen = false" />
    <MessageLog v-if="logOpen" :store="store" @close="logOpen = false" @open-record="logOpen = false; openRecordId = $event" />
    <TableSettings v-if="tableSettings" :store="store" :table-id="tableSettings" @close="tableSettings = ''" />

    <!-- What is being dragged, following the pointer. One ghost for every source. -->
    <!-- Not while files are over a RECORD: there the overlay's own label follows the pointer and says what letting go does. -->
    <div v-if="dragGhost.active && !(fileDrag.active && dropTarget)" class="drag-ghost" :class="{ over: dragGhost.over }"
         :style="{ left: dragGhost.x + 'px', top: dragGhost.y + 'px' }">
      {{ dragGhost.label }}<span v-if="dragGhost.count > 1" class="drag-count">{{ dragGhost.count }}</span>
    </div>

    <CommandPalette v-if="paletteOpen" :store="store" :can-place="view === 'canvas' && !!canvasId"
                    :placed-ids="canvasRef?.placedIds" :prefer-tables="section ? new Set(section.table_ids) : undefined" :scope-params="scopeApi.searchParams()" :scope-label="scopeApi.scope.value.kind === 'record' ? scopeApi.label.value : ''" @close="closePalette" @choose="onPaletteChoose" />

    <DialogHost />

    <!-- Files being dragged over the view, from either source: the desktop client's
         native drag (client/desktop.ts), or a placeholder carried out of the Incoming
         tray (client/incoming.ts) — one overlay, one ring, one sentence for both. -->
    <!-- Over a RECORD (a card, a row) the overlay goes clear and the label follows the
         pointer: the ring on the record says which, the label says what letting go does. -->
    <div v-if="fileDrag.active" class="file-drop" :class="{ ok: dropReady, onto: !!dropTarget }">
      <div class="file-drop-msg" :class="{ follow: !!dropTarget }" :style="dropTarget ? { left: `${fileDrag.x + 18}px`, top: `${fileDrag.y + 18}px` } : undefined">{{ dropMessage }}</div>
    </div>
    <!-- Every notice leaves by itself (NOTICE_MS) and is in the LOG; while the pointer is
         over the stack nothing leaves. Past four, a line says how many more and opens the log. -->
    <div v-if="notices.length || jobs.size" class="desk-notices" @mouseenter="holdNotices(true)" @mouseleave="holdNotices(false)">
      <div v-if="jobs.size" class="desk-job">{{ jobs.size }} file{{ jobs.size === 1 ? '' : 's' }} being read…</div>
      <button v-if="notices.length > 4" class="desk-more" title="Open the log" @click="logOpen = true">+ {{ notices.length - 4 }} more — in the log</button>
      <div v-for="n in notices.slice(0, 4)" :key="n.id" class="desk-notice" :class="n.kind" @click="dismiss(n.id)">
        {{ n.text }}
        <!-- The records a notice offers to OPEN — in the tray, staying where you are. -->
        <span v-if="n.records" class="notice-pills">
          <button v-for="r in n.records" :key="r.id" class="notice-pill" :title="`Open ${r.label} in the tray`" @click.stop="openRecordId = r.id">{{ r.label }}</button>
        </span>
      </div>
    </div>

    <!-- The banner is for a STATE, not an event: saving is failing right now, and the
         line leaves when saving works again (store.clearRetrying). Every other store
         error is an event — a notice in the corner and a line in the log, like the rest. -->
    <div v-if="savingFailing.length" class="errors">
      <div v-for="e in savingFailing" :key="e" class="error-line">{{ e }}</div>
    </div>
  </div>
  <IncomingTray :store="store" />
  </div>
</template>

<script setup lang="ts">
import { applyUiScale } from './uiScale';
import { applyTheme } from './prefs';
import './theme.css';
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch } from 'vue';
import { dismiss, fileDrag, handshake, holdNotices, isDesktop, jobs, listenFileDrops, notice, notices } from './desktop';
import { logMessage } from './log';
import MessageLog from './components/MessageLog.vue';
import { runFileDrop, runIncomingDrop, type DropContext, type DropOutcome, type DropTarget } from './tools/fileDrop';
import IncomingTray from './components/IncomingTray.vue';
import { followIncoming, incoming, onIncomingDrop, removeIncoming } from './incoming';
import { SCOPE, useScope } from './scope';
import { CANVAS_JUMP } from './canvasJump';
import { formatScope, parseScope } from '../contract/scope';
import { dragGhost } from './recordDrag';
import { createStore, SAVING_FAILING } from './store';
import { boardsOf, calendarsOf, hasCanvases, isBoardsTable, isCalendarsTable, isReportsTable, isUtilityTable, reportsOf, tablesOfSection, tablesSorted } from './state';
import { useDerived } from './derived';
import { formatRoute, lastRoute, parseNote, parseRoute, rememberRoute, sameRoute, startHash, type Route, type ViewName } from './router';
import NotePage from './components/NotePage.vue';
import HomePage from './components/HomePage.vue';
import SectionSettings from './components/SectionSettings.vue';
import CanvasView from './components/CanvasView.vue';
import GridView from './components/GridView.vue';
import ReportView from './components/ReportView.vue';
import CalendarView from './components/CalendarView.vue';
import RecordPanel from './components/RecordPanel.vue';
import CardExamine from './components/CardExamine.vue';
import HandStrip from './components/HandStrip.vue';
import { PIN_W, STUB_W, dropGone, hand, isPinned, isUp, lift, lifted, pin, putAllDown, putDown, unpin } from './hand';
import CommandPalette from './components/CommandPalette.vue';
import type { RecordRow } from './state';
import { useSchemaActions } from './schemaActions';
import NavTree from './components/NavTree.vue';
import NavContents from './components/NavContents.vue';
import { scopedFirst } from './prefs';
import TableSettings from './components/TableSettings.vue';
import SettingsDialog from './components/SettingsDialog.vue';
import DialogHost from './components/DialogHost.vue';
import LoginPage from './components/LoginPage.vue';
import { askFull } from './dialogs';

const store = createStore();
// Reachable from outside the component: test/savequeue.ts drives the app's OWN store
// (a resync, a refused edit), and it is what you want in the console when something
// looks wrong. A <script setup> component is closed unless it says otherwise.
defineExpose({ store });
const schema = useSchemaActions(store);
/** The record shown in the side panel, or ''. Opened by the grid and by the canvas. */
const openRecordId = ref('');
/** What the main area shows. Set by what you open in the tree — there is no tab for it. */
const view = ref<ViewName>('table');
const settingsOpen = ref(false);
const logOpen = ref(false);
// The store's errors, as they happen. "Saving is failing" is a state the banner shows
// while it lasts (logged once per outage); everything else is a notice like any other.
const savingFailing = computed(() => store.errors.value.filter((e) => e.startsWith(SAVING_FAILING)));
onUnmounted(store.onError((line) => { if (line.startsWith(SAVING_FAILING)) logMessage(line, 'error'); else notice(line, 'error'); }));
/* ── shell state: per browser, because it is about this screen ───────────── */
const readLocal = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const writeLocal = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* unavailable */ } };
const treeOpen = ref(readLocal('spatialdb.tree', '1') === '1');
watch(treeOpen, (v) => writeLocal('spatialdb.tree', v ? '1' : '0'));
const tableSettings = ref('');

/* ── open cards (client/hand.ts) ───────────────────────────────────────────
   `openRecordId` is still how every view ASKS for a record to be opened (a double-click,
   a row's ⤢, a notice's pill, the palette), and still what the address carries and what
   marks a row or a card. What opening DOES is new: the record's card is brought UP.
   Two exceptions, neither lifted:
     · a PINNED record has its card already — that card rings;
     · the definition of the report or calendar you are LOOKING AT floats at the right
       (as a pinned card does, without being one): it is edited while watching the view
       it defines, which a lifted card would cover. */
const isSelf = (id: string) => (view.value === 'report' && reportId.value === id) || (view.value === 'calendar' && calendarId.value === id);
const floating = computed(() => {
  const out = hand.value.filter((h) => h.pinned && store.state.records.has(h.id)).map((h) => ({ id: h.id, pinned: true }));
  const id = openRecordId.value;
  if (id && isSelf(id) && !isPinned(id) && store.state.records.has(id)) out.unshift({ id, pinned: false });
  return out;
});
/** The lifted line, less any record that has gone (deleted here or elsewhere). */
const liftedShown = computed(() => lifted.value.filter((id) => store.state.records.has(id)));
/** Scroll room for the grid: as wide as what floats over its right edge. */
const pinsPad = computed(() => (floating.value.length ? Math.min(floating.value.length, 2) * (PIN_W + 8) + 8 : 0));
const pinsRef = ref<HTMLElement | null>(null);
const ringId = ref('');
let ringTimer: ReturnType<typeof setTimeout> | undefined;
/** A pinned card shows itself: scrolled into its row and ringed for a moment. */
function ring(id: string) {
  ringId.value = id;
  clearTimeout(ringTimer);
  ringTimer = setTimeout(() => { ringId.value = ''; }, 1400);
  void nextTick(() => {
    const el = [...(pinsRef.value?.children ?? [])].find((c) => (c as HTMLElement).dataset?.pin === id) as HTMLElement | undefined;
    if (typeof el?.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}
watch(openRecordId, (id) => {
  if (!id || isSelf(id)) return;
  if (isPinned(id)) { ring(id); openRecordId.value = ''; return; }
  lift(id);
});
/** A linked record opened FROM a lifted card: its card comes up beside it. */
function openBeside(id: string) {
  if (!store.state.records.has(id)) return;
  if (isPinned(id)) ring(id); else lift(id, true);
}
// The card of the open record went down: nothing is open.
watch(lifted, () => { const id = openRecordId.value; if (id && !isSelf(id) && !isUp(id)) openRecordId.value = ''; });
function pinRecord(id: string) {
  const rec = store.state.records.get(id);
  if (!rec) return;
  pin(id, rec.table_id);
  if (openRecordId.value === id) openRecordId.value = '';
}
/** Where a record's card flies up from and back down to: a HELD record's place in the hand (it left from there and returns there), else its card on the canvas, else nowhere (it fades). */
function rectOf(id: string): DOMRect | null {
  const slot = stageRef.value?.querySelector(`.hand [data-record="${id}"]`);
  if (slot) {
    // Up, its place in the strip is a zero-width slot: give the flight a card top's worth of target there.
    const r = slot.getBoundingClientRect();
    return r.width ? r : new DOMRect(r.left - STUB_W / 2, r.top, STUB_W, r.height);
  }
  const el = stageRef.value?.querySelector(`.canvas-world .card[data-record="${id}"]`);
  return el ? el.getBoundingClientRect() : null;
}
const placeState = (id: string) => (canvasRef.value?.hasCard(id) ? 'show' : 'place') as 'show' | 'place';
/** "place" on a lifted card: onto the open canvas — or, already on it, down and to it. */
function placeLifted(id: string) {
  const rec = store.state.records.get(id), cv = canvasRef.value;
  if (!rec || !cv) return;
  if (cv.hasCard(id)) { putAllDown(); cv.jumpTo(id); return; }
  cv.placeOrJump(rec);
  putDown(id);
}
// A held record's table, loaded when the app is up: the record may live in a table nobody has opened.
watch(() => hand.value.map((h) => h.table).filter((t) => store.state.tables.has(t)).join(','), (joined) => { for (const t of new Set(joined.split(',').filter(Boolean))) void store.loadTable(t); }, { immediate: true });
// A held record that is GONE (its table is fully here and it is not in it) leaves the hand.
watch(() => hand.value.map((h) => `${store.tableLoads.get(h.table)?.state}:${store.state.records.has(h.id)}`).join(), () => {
  dropGone((h) => store.tableLoads.get(h.table)?.state === 'loaded' && !store.state.records.has(h.id));
});
const stageRef = ref<HTMLElement | null>(null);

/** ONE fixed-width readout. Writes in progress are said in words, not as a badge that appears. */
const statusText = computed(() => {
  const st = store.streamState.value;
  if (st !== 'connected') return st;
  const n = store.pending.value.length + store.inflight.value.length;
  return n ? `saving ${n}…` : 'saved';
});
const canvasId = ref<string>('');
const tableId = ref<string>('');
const reportId = ref<string>('');
const calendarId = ref<string>('');
/** What is open in the current view — a canvas, a table, a report or a calendar id. */
const viewTarget = computed(() => (view.value === 'canvas' ? canvasId.value : view.value === 'table' ? tableId.value
  : view.value === 'report' ? reportId.value : view.value === 'calendar' ? calendarId.value : ''));

/* ── sections: where you are ──────────────────────────────────────────────
   null = the home page · 'all' = Everything · otherwise a section id.
   A section decides what the pickers OFFER; nothing else (sql/009_sections.sql). */
const sectionKey = ref<string | 'all' | null>(null);
const sectionSettings = ref('');
const section = computed(() => (sectionKey.value && sectionKey.value !== 'all' ? store.state.sections.get(sectionKey.value) ?? null : null));

const tables = computed(() => tablesOfSection(store.state, section.value));
// The TREE's order: alphabetical, and — a preference, in Settings — the scoped tables
// (those that belong to a project) above the rest, each group alphabetical.
const treeTables = computed(() => {
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const list = [...tables.value].sort(byName);
  if (!scopedFirst.value) return list;
  return [...list.filter((t) => scopedTableIds.value.has(t.id)), ...list.filter((t) => !scopedTableIds.value.has(t.id))];
});
/* ── boards ───────────────────────────────────────────────────────────────
   A canvas is a RECORD in a table of kind 'canvas' (sql/010_boards.sql). So the
   picker lists records — named by their primary field, like any record — from the
   boards tables of the current section; under Everything, from all of them.
   Filing a board under a section is nothing more than which table it is in. */
const derived = useDerived(store);

/* ── scope: the second breadcrumb level ───────────────────────────────────
   client/scope.ts. Provided to every component below, so the grid, the canvas,
   the link picker and the palette all ask the SAME object. */
const scopeApi = useScope(store, section, derived.labelOfId);
provide(SCOPE, scopeApi);
// The tray's pills ask this whether a record has a card on the open canvas, and how
// to get to it (client/canvasJump.ts). `canvasRef` is declared further down; these
// only run on a render or a click, long after setup.
provide(CANVAS_JUMP, {
  placed: (id) => view.value === 'canvas' && !!canvasRef.value?.placedIds.has(id),
  jump: (id) => canvasRef.value?.jumpTo(id),
});
const scopeTableName = computed(() => store.state.tables.get(scopeApi.scopeTableId.value)?.name ?? '');
const boardTables = computed(() => tables.value.filter(isBoardsTable));
/* Boards tables, plus ordinary tables whose records each HAVE a canvas (sql/022 —
   Works): every one of their records is listed, after the scope. `boardTables` stays
   the pure kind: it is where "+ canvas" makes a new one. */
const canvasTables = computed(() => tables.value.filter(hasCanvases));
// The list is of RECORDS, scoped by their membership LINKS — so those tables have to
// be loaded, not just named by /api/canvases (which carries no links). Also what
// brings a table's records in when someone ticks the box, here or on another machine.
watch(() => canvasTables.value.map((t) => t.id).join(','), (joined) => { for (const id of joined.split(',').filter(Boolean)) void store.loadTable(id); }, { immediate: true });
const canvases = computed(() => {
  const ids = new Set(canvasTables.value.map((t) => t.id));
  return boardsOf(store.state, ids)
    // A board is a record: it is scoped by its own membership link, like any other.
    .filter((r) => scopeApi.filterFor(r.table_id)?.(r) ?? true)
    .map((r) => ({ id: r.id, tableId: r.table_id, name: derived.labelOfId(r.id) }))
    // By name: scannable, and stable when a peer adds one.
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
});
/** Cards on a canvas, so the picker distinguishes a real board from an empty one. */
function cardCount(id: string) {
  let n = 0;
  for (const p of store.state.placements.values()) if (p.canvas_id === id) n++;
  return n;
}

/** The same createTable the schema designer uses — see schemaActions.ts. */
async function newTable() {
  const r = await askFull({
    title: 'New table', label: 'Name', placeholder: 'Files, Edits, Deliverables…',
    select: { label: 'Kind — cannot be changed later', initial: 'records', options: [
      { value: 'records', label: 'Ordinary table' },
      { value: 'canvas', label: 'A table of boards — every record is a canvas' },
      { value: 'report', label: 'A table of reports — every record is a report' },
      { value: 'calendar', label: 'A table of calendars — every record is a calendar' },
      { value: 'junction', label: 'A junction — every record pairs a record of one table with one of another' },
    ] },
  });
  if (!r) return;
  // A junction connects two tables (sql/016): ask which, then wire it all up —
  // still one synchronous run once the asking is over, so one Ctrl+Z.
  if (r.choice === 'junction') {
    const options = tablesSorted(store.state).filter((t) => !isUtilityTable(t)).map((t) => ({ value: t.id, label: t.name }));
    if (options.length < 1) return;
    const a = await askFull({ title: `${r.value.trim() || 'Junction'} — first table`, noText: true, okText: 'Next',
      select: { label: 'Pairs are made FROM this table (its rows get the column)', options, initial: options[0]!.value } });
    if (!a) return;
    const b = await askFull({ title: `${r.value.trim() || 'Junction'} — second table`, noText: true, okText: 'Create',
      select: { label: 'and point AT this table (it gets a column too)', options, initial: (options[1] ?? options[0])!.value } });
    if (!b) return;
    const id = schema.createJunction(r.value, a.choice, b.choice);
    if (!id) return;
    fileTable(id);
    openTable(id);
    return;
  }
  // Ask FIRST, mutate after: everything below is one synchronous run, so the
  // table, its first field and its filing under the section are one Ctrl+Z.
  const kind = r.choice === 'canvas' || r.choice === 'report' || r.choice === 'calendar' ? r.choice : 'records';
  const id = schema.createTable(r.value, kind);
  if (!id) return;
  fileTable(id);
  openTable(id);
}
/**
 * A table made INSIDE a section belongs to it — same tick as the create, so it is
 * one Ctrl+Z. Made under Everything it is in no section, which is fine: Everything
 * is where unfiled tables live.
 */
function fileTable(id: string) {
  const s = section.value;
  if (s && !s.table_ids.includes(id)) store.mutate({ type: 'section.update', id: s.id, tableIds: [...s.table_ids, id] });
}

/**
 * "+ canvas": a new RECORD in a boards table. If the section has no boards table
 * yet, one is made first — "Boards", with a Name — and filed under the section.
 * All in one synchronous run, so the whole thing is one Ctrl+Z.
 */
async function newCanvas() {
  const many = boardTables.value.length > 1;
  const r = await askFull({
    title: 'New canvas', label: 'Name',
    // Which KIND of board — asked only when there is a real choice.
    ...(many ? { select: { label: 'In', options: boardTables.value.map((t) => ({ value: t.id, label: t.name })), initial: boardTables.value[0].id } } : {}),
  });
  const name = r?.value.trim();
  if (!name) return;
  let table = (many ? boardTables.value.find((t) => t.id === r!.choice) : undefined) ?? boardTables.value[0];
  let nameKey = 'name';
  if (!table) {
    const tableId_ = crypto.randomUUID();
    const pos = Math.max(0, ...[...store.state.tables.values()].map((t) => t.position ?? 0)) + 1;
    store.mutate({ type: 'table.create', id: tableId_, name: 'Boards', singularName: 'Board', color: '', icon: '', kind: 'canvas' });
    store.mutate({ type: 'table.update', id: tableId_, position: pos });
    store.mutate({ type: 'field.create', id: crypto.randomUUID(), tableId: tableId_, name: 'Name', key: 'name', fieldType: 'text', options: {}, required: false });
    fileTable(tableId_);
    table = store.state.tables.get(tableId_)!;
  } else {
    // The board's name goes in the table's PRIMARY field, whatever it is called.
    nameKey = derived.labelKeys.value.get(table.id) ?? 'name';
  }
  const id = crypto.randomUUID();
  scopeApi.createRecord(table.id, { [nameKey]: name }, id);   // …and into the scoped project, if there is one
  openBoard(id);
}
/**
 * Tables the current section's scope actually narrows: the ones with a membership
 * link to its scope table. Marked "scoped" in the tree, so it is visible BEFORE you
 * open one which tables follow you into a project and which are shown whole.
 */
const scopedTableIds = computed(() => new Set(scopeApi.available.value
  ? tables.value.filter((t) => scopeApi.membershipField(t.id)).map((t) => t.id) : []));

/** The tree's canvas rows: name plus a card count, where one is known. */
const canvasRows = computed(() => canvases.value.map((c) => ({ id: c.id, name: c.name, cards: cardCount(c.id) || undefined })));

/* ── reports ──────────────────────────────────────────────────────────────
   Same arrangement as boards: a report is a RECORD in a table of kind 'report'
   (sql/013), so the tree lists the records of this section's reports tables.
   Those tables are small and must be loaded for the list to exist at all. */
const reportTables = computed(() => tables.value.filter(isReportsTable));
watch(reportTables, (ts) => { for (const t of ts) void store.loadTable(t.id); }, { immediate: true });
const reportRows = computed(() => reportsOf(store.state, new Set(reportTables.value.map((t) => t.id)))
  .filter((r) => scopeApi.filterFor(r.table_id)?.(r) ?? true)
  .map((r) => ({ id: r.id, name: derived.labelOfId(r.id) }))
  .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })));
function openReport(id: string) {
  if (openRecordId.value === id) openRecordId.value = '';
  reportId.value = id;
  view.value = 'report';
}
/** "+ report": a new record in a reports table — made first, as "Reports", if the section has none. */
async function newReport() {
  const many = reportTables.value.length > 1;
  const r = await askFull({
    title: 'New report', label: 'Name',
    ...(many ? { select: { label: 'In', options: reportTables.value.map((t) => ({ value: t.id, label: t.name })), initial: reportTables.value[0].id } } : {}),
  });
  const name = r?.value.trim();
  if (!name) return;
  let table = (many ? reportTables.value.find((t) => t.id === r!.choice) : undefined) ?? reportTables.value[0];
  let nameKey = 'name';
  if (!table) {
    const id_ = schema.createTable('Reports', 'report')!;
    fileTable(id_);
    table = store.state.tables.get(id_)!;
  } else nameKey = derived.labelKeys.value.get(table.id) ?? 'name';
  const id = crypto.randomUUID();
  scopeApi.createRecord(table.id, { [nameKey]: name }, id);
  openReport(id);
  openRecordId.value = id;    // straight to the definition: a report with none shows nothing
}

/* ── calendars ────────────────────────────────────────────────────────────
   The same arrangement again (VIEWS-BRIEF.md B7): a calendar is a RECORD in a
   table of kind 'calendar' (sql/020). */
const calendarTables = computed(() => tables.value.filter(isCalendarsTable));
watch(calendarTables, (ts) => { for (const t of ts) void store.loadTable(t.id); }, { immediate: true });
const calendarRows = computed(() => calendarsOf(store.state, new Set(calendarTables.value.map((t) => t.id)))
  .filter((r) => scopeApi.filterFor(r.table_id)?.(r) ?? true)
  .map((r) => ({ id: r.id, name: derived.labelOfId(r.id) }))
  .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })));
function openCalendar(id: string) {
  if (openRecordId.value === id) openRecordId.value = '';
  calendarId.value = id;
  view.value = 'calendar';
}
/** "+ calendar": a new record in a calendars table — made first, as "Calendars", if the section has none. */
async function newCalendar() {
  const many = calendarTables.value.length > 1;
  const r = await askFull({
    title: 'New calendar', label: 'Name',
    ...(many ? { select: { label: 'In', options: calendarTables.value.map((t) => ({ value: t.id, label: t.name })), initial: calendarTables.value[0].id } } : {}),
  });
  const name = r?.value.trim();
  if (!name) return;
  let table = (many ? calendarTables.value.find((t) => t.id === r!.choice) : undefined) ?? calendarTables.value[0];
  let nameKey = 'name';
  if (!table) {
    const id_ = schema.createTable('Calendars', 'calendar')!;
    fileTable(id_);
    table = store.state.tables.get(id_)!;
  } else nameKey = derived.labelKeys.value.get(table.id) ?? 'name';
  const id = crypto.randomUUID();
  scopeApi.createRecord(table.id, { [nameKey]: name }, id);
  openCalendar(id);
  openRecordId.value = id;    // straight to the settings: a calendar with no sources shows nothing
}

/** The last crumb: the table, canvas, report or calendar you are looking at. */
const currentName = computed(() => (view.value === 'table' ? store.state.tables.get(tableId.value)?.name
  : view.value === 'report' ? reportRows.value.find((c) => c.id === reportId.value)?.name
  : view.value === 'calendar' ? calendarRows.value.find((c) => c.id === calendarId.value)?.name
  : canvases.value.find((c) => c.id === canvasId.value)?.name) ?? '');

function openTable(id: string) { tableId.value = id; view.value = 'table'; }

/**
 * From a grid row, a card, the tree or the record panel: go to that board. An OPEN
 * RECORD stays open — it persists across every navigation (it survived switching
 * tables but was closed here). The one exception: the board being opened IS the open
 * record; a tray showing the board you are now standing on is noise.
 */
function openBoard(id: string) {
  if (openRecordId.value === id) openRecordId.value = '';
  canvasId.value = id;
  view.value = 'canvas';
}
/* ── the command palette (Ctrl+K) ─────────────────────────────────────────── */
const paletteOpen = ref(false);
const canvasRef = ref<InstanceType<typeof CanvasView> | null>(null);

function closePalette() { paletteOpen.value = false; }
function onPaletteChoose(rec: RecordRow, keepOpen: boolean, direct: boolean) {
  const onCanvas = view.value === 'canvas' && !!canvasRef.value;
  // The record may be in a table this client has never opened: it is adopted (the
  // card can draw at once) and its table walked, so its links and lookups follow.
  store.adopt([rec]);
  void store.loadTable(rec.table_id);
  if (direct && onCanvas) {
    canvasRef.value!.placeOrJump(rec);
  } else if (direct) {
    // GO to the record: its table becomes the open one, so the grid behind its card is
    // the grid it lives in. A hit from another section: go where it lives rather than
    // show a table the current section's picker does not list.
    if (section.value && !section.value.table_ids.includes(rec.table_id)) sectionKey.value = 'all';
    if (sectionKey.value === null) sectionKey.value = 'all';
    tableId.value = rec.table_id;
    view.value = 'table';
    openRecordId.value = rec.id;
  } else if (sectionKey.value === null) {
    // Home has no view to bring a card up over: go to the record, as before.
    sectionKey.value = 'all'; tableId.value = rec.table_id; view.value = 'table'; openRecordId.value = rec.id;
  } else {
    openRecordId.value = rec.id;         // BRING IT UP, over the view you are on: to look, edit, place, keep or pin
  }
  if (!keepOpen) closePalette();
}
function onPaletteKey(e: KeyboardEvent) {
  if (note.value) return;                  // a note's page has no shell to find in
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    canvasRef.value?.resetCascade();
    paletteOpen.value = !paletteOpen.value;
  }
}
onMounted(() => window.addEventListener('keydown', onPaletteKey));
applyUiScale();   // the saved UI scale, before anything is measured (uiScale.ts)
applyTheme();     // the saved theme — data-theme on <html>; index.html set it before the first paint (prefs.ts)
onUnmounted(() => window.removeEventListener('keydown', onPaletteKey));

/* Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y), app-wide — see client/history.ts.
   Except while typing: inside an input the browser's own text undo is what the
   key means, and stealing it would undo a card move when you wanted to un-type a
   letter. */
function onHistoryKey(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k !== 'z' && k !== 'y') return;
  if (note.value) return;                  // on a note's page there is nothing on screen an app-wide undo would show
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  e.preventDefault();
  void (k === 'y' || e.shiftKey ? store.redoLast() : store.undoLast());
}
onMounted(() => window.addEventListener('keydown', onHistoryKey));
onUnmounted(() => window.removeEventListener('keydown', onHistoryKey));

/* ── the desktop app's tools ──────────────────────────────────────────────
   Native file drops (Tauri claims the webview's HTML5 drop events, so this is
   the only way files arrive) go to the open table, or the open canvas at the
   pointer — client/tools/fileDrop.ts does the rest. A no-op in a browser. */
const dropWhere = computed(() => {
  if (view.value === 'table' && tableId.value) return store.state.tables.get(tableId.value)?.name ?? '';
  if (view.value === 'canvas' && canvasId.value) return derived.labelOfId(canvasId.value) || 'this canvas';
  return '';
});
// Said on the OVERLAY, before the files are released — a refusal after the drop is
// a notice at the bottom right, which is not where anyone is looking.
const dropEnabledHere = computed(() => {
  const on = (t?: { tools?: Record<string, unknown> }) => !!t?.tools?.file_drop;
  if (view.value === 'table' && tableId.value) return on(store.state.tables.get(tableId.value));
  if (view.value === 'canvas' && canvasId.value) return [...store.state.tables.values()].some((t) => (!t.kind || t.kind === 'records') && on(t));
  return false;
});
/**
 * The record under the files being dragged — a card on the canvas, a row in the
 * grid — looked up on every move of the shell's drag stream. Dropping ONTO a
 * record updates that record (client/tools/fileDrop.ts); dropping anywhere else
 * adds. So the target must be unmistakable WHILE dragging: the record wears a
 * dashed ring and the overlay's label names it. One file only: more than one over
 * a record is refused, and the label says so before letting go.
 */
const gridRef = ref<InstanceType<typeof GridView> | null>(null);
const dropTarget = ref<{ recordId: string; tableId: string } | null>(null);
function findDropTarget(): { recordId: string; tableId: string } | null {
  if (!fileDrag.active) return null;
  if (view.value === 'canvas') return canvasRef.value?.cardAtClient(fileDrag.x, fileDrag.y) ?? null;
  if (view.value === 'table') return gridRef.value?.recordAtClient(fileDrag.x, fileDrag.y) ?? null;
  return null;
}
watch(() => [fileDrag.active, fileDrag.x, fileDrag.y], () => {
  const t = findDropTarget();
  if (t?.recordId !== dropTarget.value?.recordId) dropTarget.value = t;
});
const dropReady = computed(() => !!dropWhere.value && dropEnabledHere.value && !(dropTarget.value && fileDrag.count !== 1));
const dropMessage = computed(() => {
  if (!dropWhere.value) return 'Open a table or canvas first, then drop the files there';
  if (!dropEnabledHere.value) return view.value === 'table'
    ? `File drop is not enabled on ${dropWhere.value} — turn it on under ⚙ Table settings → Desktop tools`
    : `No table has File drop enabled yet — ⚙ Table settings → Desktop tools on the table the files belong in`;
  if (dropTarget.value) {
    const name = derived.labelOfId(dropTarget.value.recordId) || 'this record';
    return fileDrag.count === 1 ? `Update ${name} with this file` : `Only one file can replace a record — ${fileDrag.count} are being dragged`;
  }
  // Over a stack that is about a record (the files of a batch): the new records are linked to it — say so before letting go.
  const st = view.value === 'canvas' ? canvasRef.value?.stackTargetAtClient(fileDrag.x, fileDrag.y) : null;
  return `Drop ${fileDrag.count === 1 ? 'to add to' : `${fileDrag.count} items into`} ${dropWhere.value}${st ? ` — linked to ${derived.labelOfId(st.recordId) || 'this stack\'s record'}` : ''}`;
});
/**
 * Files let go over the view at (x, y) — from the desktop client's native drag, or
 * as placeholders carried out of the Incoming tray. WHERE they go is decided once,
 * here: the open table, or the open canvas at the pointer, or the record under it.
 * `run` is the source's own half (tools/fileDrop.ts): the same rules either way.
 */
function dropFilesAt(run: (ctx: DropContext, target: DropTarget) => Promise<DropOutcome>, x: number, y: number) {
  const onto = dropTarget.value ?? findDropTarget();
  dropTarget.value = null;
  const ctx = { store, createRecord: scopeApi.createRecord, defaults: view.value === 'canvas' ? canvasRef.value?.defaultsAtClient(x, y) : undefined,
                openRecord: (id: string) => { openRecordId.value = id; }, labelOf: (id: string) => derived.labelOfId(id) || id };
  const flash = (r: { refused?: string }) => { if (r.refused && view.value === 'canvas') canvasRef.value?.refuse(r.refused); };
  // A drop that dies half way must SAY so: a swallowed rejection reads as "the drop did nothing".
  const failed = (e: unknown) => { console.error('[file drop]', e); notice(`file drop: ${String(e)}`, 'error'); };
  if (view.value === 'table' && tableId.value) run(ctx, { tableId: tableId.value, onto }).then(flash).catch(failed);
  else if (view.value === 'canvas' && canvasId.value && canvasRef.value) {
    const c = canvasRef.value;
    run(ctx, { canvas: { id: canvasId.value, clientX: x, clientY: y, place: c.placeMany }, onto }).then(flash).catch(failed);
  } else notice('Open a table or canvas first, then drop the files there', 'warn');
}
function onFilesDropped(paths: string[], x: number, y: number) { dropFilesAt((ctx, target) => runFileDrop(ctx, paths, target), x, y); }
/* The Incoming tray (client/incoming.ts): what a helper read, dropped here. An item
   leaves the tray when the drop is FINISHED with it; one that was skipped, refused or
   cancelled stays, to be dropped somewhere else or dismissed. */
const stopIncomingDrops = onIncomingDrop((items, x, y) => dropFilesAt(async (ctx, target) => {
  const r = await runIncomingDrop(ctx, items, target);
  void removeIncoming(store, r.placed);
  return r;
}, x, y));
let stopIncoming: (() => void) | null = null;
watch(() => store.auth.value, (a) => { stopIncoming?.(); stopIncoming = a === 'in' ? followIncoming(store) : null; }, { immediate: true });
onUnmounted(() => { stopIncomingDrops(); stopIncoming?.(); });
let unlistenDrops: (() => void) | null = null;
onMounted(async () => {
  if (!isDesktop()) return;
  const a = await handshake();
  if (a && a.analyzers.ffprobe === null) notice('ffprobe was not found on this machine — files will be added without probe data', 'warn');
  // A failed subscription must be VISIBLE: otherwise a drop simply does nothing and
  // nobody knows whether the shell, the capability, or the compositor is at fault.
  try { unlistenDrops = await listenFileDrops(onFilesDropped); }
  catch (e) { notice(`desktop: could not subscribe to file drops — ${String(e)}`, 'error'); }
});
onUnmounted(() => unlistenDrops?.());

// Keep the pickers pointing at something real. They were only set once, on
// mount — so on a fresh database, creating your FIRST table in the schema tab
// left the table tab still saying "no tables", and deleting the selected table
// (or a peer doing so) left the grid bound to an id that no longer exists.
watch(tables, (ts) => {
  if (!ts.some((t) => t.id === tableId.value)) tableId.value = ts[0]?.id ?? '';
});
watch(canvases, (cs) => {
  if (!cs.some((c) => c.id === canvasId.value)) canvasId.value = cs[0]?.id ?? '';
});

/* ── the address bar ──────────────────────────────────────────────────────
   The refs above stay the working state; the URL mirrors them, both ways:
   refs → hash (so reload, back/forward and bookmarks work, and a record can be
   linked to), hash → refs (when the user navigates). `applying` stops the mirror
   reflecting in itself.

   `booted` is false until `enter()` has applied the address the app opened on. Before
   that, a HOME route is never written back: hydrating set `tableId` (the
   pickers-point-at-something watcher), the mirror fired with `sectionKey` still
   null, and `#/` went over the real address a tick before `enter()` read it — every
   reload landed on Home. A non-Home change before boot IS written: that is you
   clicking a section on the Home page while the data is still loading, and
   `enter()` then reads the address you chose. */
let applying = false;
let booted = false;
/** The note this tab is showing as a page, or null: then the shell is drawn, as ever.
 *  While it is set the mirror below is still — a note's address is not the shell's to rewrite. */
const note = ref(parseNote(location.hash));
/** The schema is loaded (`enter()` got that far). The note page waits for it. */
const ready = ref(false);
const currentRoute = (): Route => ({
  section: sectionKey.value,
  view: view.value,
  target: viewTarget.value,
  record: openRecordId.value,
  scope: formatScope(scopeApi.scope.value),
});
function applyRoute(r: Route) {
  applying = true;
  // History was a tab once (and "undo" before that); those addresses open Settings now.
  if (/\/(history|undo)(\/|\?|$)/.test(location.hash)) settingsOpen.value = true;
  // A section that does not exist (deleted, or a link from another database)
  // lands on Home rather than on an empty shell.
  sectionKey.value = r.section && r.section !== 'all' && !store.state.sections.has(r.section) ? null : r.section;
  view.value = r.view;
  if (r.target) {
    if (r.view === 'canvas') canvasId.value = r.target; else if (r.view === 'report') reportId.value = r.target;
    else if (r.view === 'calendar') calendarId.value = r.target; else tableId.value = r.target;
  }
  openRecordId.value = r.record;
  // After the section has switched (the scope composable resets on that), and only
  // if the link actually names a scope — a bare link keeps whatever you had.
  void nextTick(() => { if (r.scope) scopeApi.scope.value = parseScope(r.scope); applying = false; });
}
function goSection(key: string) {
  // From HOME, land on the table tab — the grid is the better front door for
  // someone who has not been here before; canvases are one click away. Switching
  // section from the breadcrumb KEEPS the tab you are on: you were looking at
  // canvases, you want the other section's canvases.
  if (sectionKey.value === null) view.value = 'table';
  sectionKey.value = key;
  // The open record stays open across a section change too: it persists ALL navigation.
}
// Leaving a view puts the cards down (a card lifted over one canvas is not left hanging over another).
watch([view, tableId, canvasId, reportId, calendarId, sectionKey], () => { const id = openRecordId.value; lifted.value = id && isUp(id) ? [id] : []; });
watch([sectionKey, view, tableId, canvasId, reportId, calendarId, openRecordId, scopeApi.scope], () => {
  if (applying || note.value) return;
  if (!booted && currentRoute().section === null) return;
  const hash = formatRoute(currentRoute(), section.value?.name);
  if (location.hash !== hash && !sameRoute(parseRoute(location.hash), currentRoute())) location.hash = hash;
  rememberRoute(location.hash);
});
const onHashChange = () => {
  note.value = parseNote(location.hash);
  if (note.value) return;                  // the note page has it; the shell's place is left as it was
  rememberRoute(location.hash); const r = parseRoute(location.hash); if (!sameRoute(r, currentRoute())) applyRoute(r);
};

/** Signed in (just now, or already): load everything and open the stream. */
async function enter() {
  try { await store.hydrate(); }
  catch (e) {
    // A 401 here has already flipped us back to the login screen (store.get). Anything
    // else is the server being unreachable: say so; the stream's retry will recover.
    if (store.auth.value === 'in') store.fail(`could not load: ${(e as Error).message}`);
    return;
  }
  store.start();
  ready.value = true;
  // Opened ON a note: there is no place in the shell to restore, and the address must
  // stay the note's. (Leaving the note by one of its links is a hashchange, above.)
  if (note.value) { booted = true; return; }
  // A bare address — no hash at all: the desktop window, or the URL typed by hand —
  // opens where you last were. A reload keeps its hash and is unaffected.
  const start = startHash(location.hash, lastRoute());
  if (start !== location.hash) location.hash = start;
  rememberRoute(start);
  applyRoute(parseRoute(start));
  booted = true;
  if (!canvases.value.some((c) => c.id === canvasId.value)) canvasId.value = canvases.value[0]?.id ?? '';
  if (!tables.value.some((t) => t.id === tableId.value)) tableId.value = tables.value[0]?.id ?? '';
}
// Entering is driven by the auth STATE, not by an event from the login screen:
// signing in flips `auth` to 'in', which unmounts <LoginPage> in the same tick, and
// Vue drops events emitted by an unmounted component — so a "signed-in" event never
// arrived and the app sat there, signed in and empty. (Found by test/auth.ts.)
watch(() => store.auth.value, (now, before) => { if (now === 'in' && before !== 'in') void enter(); });
onMounted(() => {
  window.addEventListener('hashchange', onHashChange);
  // Ask first. Hydrating before knowing would be five 401s and an error banner.
  void store.whoAmI();
});
onUnmounted(() => window.removeEventListener('hashchange', onHashChange));

// The queue of unsent changes lives in this tab's memory. Normally it is empty a
// tenth of a second after the last keystroke; when the server is away, or you have
// been signed out, it can hold a morning's work — and closing or reloading the tab
// discarded it without a word. The browser's own "leave this page?" prompt is the
// only thing a page is allowed to show here; it appears only while something is
// unsent. (The desktop app's window is not covered: a native close does not ask
// the page.)
const onBeforeUnload = (e: Event) => {
  if (!store.unsaved()) return;
  e.preventDefault();
  (e as BeforeUnloadEvent).returnValue = '';      // what older browsers look at
};
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload));
onUnmounted(() => window.removeEventListener('beforeunload', onBeforeUnload));

onUnmounted(() => store.stop());
</script>

<style>
/* Colours: every token, both themes, is in theme.css (imported by the script above). */
* { box-sizing: border-box; }
/* Every <select> is drawn by the app, not the platform: WebKitGTK (the desktop
   client) renders a native GTK select in the SYSTEM theme and ignores the
   background the component set — light text on a light box. `appearance: none`
   and the app's own chevron make every dropdown identical everywhere. */
select {
  -webkit-appearance: none; appearance: none;
  background-color: var(--controls-bg); color: var(--text-primary);
  background-image: var(--select-chevron);
  background-repeat: no-repeat; background-position: right 6px center;
  padding-right: 20px !important;
}
select option { background: var(--controls-bg); color: var(--text-primary); }
html, body, #app { height: 100%; margin: 0; }
body {
  background: var(--bg-app);
  color: var(--text-primary);
  font: 13px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif;
}
/* The app, and the Incoming tray at its right (a real column — IncomingTray.vue). */
.frame { display: flex; height: 100%; }
.app { flex: 1; min-width: 0; display: flex; flex-direction: column; height: 100%; }
/* The corner notices are the window's, not the app's: they step aside for the tray. */
.frame.has-incoming .desk-notices { right: calc(12px + 236px); }
.note-host { height: 100%; }

.topbar {
  display: flex; align-items: center; gap: 8px; flex: none; height: 38px; box-sizing: border-box;
  padding: 0 12px; border-bottom: 1px solid var(--border-main); background: var(--controls-bg);
}
/* The CHROME around the stage (theme.css --bg-chrome): a view's bars wear it here, the
   tree and the tray's head and foot in their own files. */
.context-bar, .context-bar-2 { background: var(--bg-chrome); }
.ghost {
  background: none; border: 1px solid var(--border-main); color: var(--text-secondary);
  border-radius: 4px; padding: 2px 8px; cursor: pointer; font: inherit;
}
.ghost:hover { color: var(--text-primary); }
.tree-toggle { border-color: transparent; font-size: 14px; padding: 0 6px; }
.tree-toggle.on { color: var(--accent); }
.spacer { flex: 1; }

.crumbs { display: flex; align-items: center; gap: 6px; min-width: 0; }
.crumb { color: var(--text-secondary); text-decoration: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.home-crumb { color: var(--text-primary); font-weight: 600; }
.home-crumb:hover { color: var(--accent); }
.crumbs .sep { color: var(--text-faint); }
.scope-crumb.narrowed { color: var(--accent); }
.leaf-crumb { color: var(--text-primary); }

/* The status readout NEVER changes width — that is the point of it. */
.status { display: inline-flex; align-items: center; gap: 6px; width: 104px; flex: none; justify-content: flex-end; font-size: 11px; color: var(--text-muted); }
.status .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--warning); flex: none; }
.status.connected .dot { background: var(--success); }
.status.offline .dot { background: var(--danger); }
.status-text { font-variant-numeric: tabular-nums; }
.hist:disabled { opacity: 0.3; cursor: default; }

.body { flex: 1; min-height: 0; display: flex; }
.main { flex: 1; min-width: 0; display: flex; flex-direction: column; }

.drag-ghost {
  position: fixed; z-index: 300; pointer-events: none; transform: translate(12px, 10px);
  background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 6px;
  padding: 5px 10px; font-size: 12px; box-shadow: var(--card-shadow-drag); opacity: 0.75;
  max-width: 260px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* Over something that will take the drop: full strength and an accent edge. */
.drag-ghost.over { opacity: 1; border-color: var(--accent); }
.drag-count {
  margin-left: 8px; background: var(--accent); color: var(--on-accent); border-radius: 8px;
  padding: 0 6px; font-size: 11px; font-weight: 600;
}
/* THE STAGE GRID (see the shell note at the top). One column. Rows: up to two bars (the canvas has its controls AND its
   defaults bar; the grid and a report have one), the body, then the hand. The open view's root
   and the `.viewport` wrapper are `display: contents`, so the view's own children —
   its bar(s), its body — are the grid's items and take the rows they name
   (`.context-bar`, `.context-bar-2`, `.stage-body`), while in the DOM they stay inside
   the view, where its code and its tests look for them. */
.stage {
  flex: 1; min-height: 0; display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto auto minmax(0, 1fr) auto;
}
.viewport { display: contents; }
.context-bar { grid-row: 1; grid-column: 1; min-width: 0; }
.context-bar-2 { grid-row: 2; grid-column: 1; min-width: 0; }
.stage-body { grid-row: 3; grid-column: 1; min-width: 0; min-height: 0; }
/* PINNED CARDS float over the body's right edge, in its grid cell: the view under them
   keeps its size. The layer itself is not there for the pointer — the view between and
   beside the cards still takes clicks — only the cards are. Each is as tall as its
   fields, up to the body's height; more than fit scroll sideways. */
.stage > .pins {
  grid-row: 3; grid-column: 1; justify-self: end; z-index: 60; max-width: 100%; min-height: 0; box-sizing: border-box;
  display: flex; flex-direction: row-reverse; align-items: flex-start; gap: 8px; padding: 8px;
  overflow-x: auto; overflow-y: hidden; scrollbar-width: none; pointer-events: none;
}
.pins > .record-panel { flex: none; max-width: none; max-height: 100%; pointer-events: auto; box-shadow: var(--card-shadow-drag); }
/* Asked for by its stub (or opened again): the pinned card rings for a moment. */
.pins > .record-panel.current { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent), var(--card-shadow-drag); }
/* LIFTED CARDS: over the whole body, above the pins. */
.stage > .lift-layer { grid-row: 3; grid-column: 1; position: relative; z-index: 90; min-width: 0; min-height: 0; }
.stage > .hand { grid-row: 4; grid-column: 1; }
.panel { padding: 16px; overflow: auto; flex: 1; }
.hint { color: var(--text-muted); }
/* The empty-view placeholders ("No table open — …") wear the padding, not every hint. */
p.hint { padding: 24px; }
.viewport > p.hint { grid-row: 1 / -1; grid-column: 1; }
/* (Global `.grid` table rules lived here — the phase-1 debug grid's. GridView styles
   its own table, scoped; but `border: 1px solid` from here still reached its cells,
   and once the grid's borders stopped collapsing (pinned columns need `separate`) the
   top and left borders it had never asked for came back: every line between cells
   was drawn twice, and every row was 31px where the grid's scroll arithmetic — which
   rows to render, how far to scroll to reveal one — counts 30. Arrowing down a long
   table fell a pixel further behind with every row.) */
/* (A global `.grid input { width: 100% }` lived here — a leftover from the phase-1
   debug grid. The field popovers are INSIDE the grid's <table>, so it stretched
   every checkbox in them to full width: the tick drawn in the middle, its label
   shoved to the right edge. Cell inputs are styled by CellEditor, scoped.) */
.history .grid button, .row-add button {
  background: var(--controls-bg); border: 1px solid var(--border-main);
  color: var(--text-secondary); border-radius: 4px; padding: 2px 8px; cursor: pointer;
}
.row-add { margin-top: 10px; display: flex; gap: 6px; }
.row-add input {
  background: var(--controls-bg); border: 1px solid var(--border-main);
  color: inherit; border-radius: 4px; padding: 4px 8px;
}
.muted { color: var(--text-muted); }
.chip {
  display: inline-flex; align-items: center; gap: 3px;
  background: var(--controls-bg); border: 1px solid var(--border-main);
  border-radius: 10px; padding: 1px 4px 1px 8px; margin: 1px 3px 1px 0;
  font-size: 11px; white-space: nowrap;
}
.chip-x {
  background: none; border: none; color: var(--text-muted);
  cursor: pointer; padding: 0 2px; font-size: 12px; line-height: 1;
}
.chip-x:hover { color: var(--danger); }
/* CONTEXT MENUS — a canvas card's, an arrow's, a grid row's: one look, here, so they
   cannot drift apart (it was scoped to the canvas until the grid grew a row menu).
   Each owner positions its own (`absolute` in the canvas, `fixed` in the grid). */
.ctx {
  min-width: 200px; max-width: 320px; padding: 4px;
  background: var(--controls-bg); border: 1px solid var(--border-main); border-radius: 6px;
  box-shadow: var(--card-shadow-drag); font-size: 12px; display: flex; flex-direction: column;
}
.ctx button {
  display: flex; align-items: center; gap: 6px; text-align: left;
  background: none; border: none; color: var(--text-primary); font: inherit;
  padding: 5px 8px; border-radius: 4px; cursor: pointer;
}
.ctx button:hover { background: var(--bg-surface-hover); }
.ctx button.danger { color: var(--danger); }
.ctx hr { border: none; border-top: 1px solid var(--border-main); margin: 4px 0; width: 100%; }
.ctx-head { padding: 4px 10px 0; font-weight: 600; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ctx-sub { padding: 0 10px 4px; color: var(--text-muted); font-size: 11px; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ctx-title { margin: 0; padding: 4px 8px; color: var(--text-muted); font-size: 11px; }
.ctx-note { margin: 0; padding: 4px 8px; color: var(--text-faint); font-size: 11px; }
/* CHOICES — a select's value, one or many: a ROUND, grey capsule. It says "one of a
   set list", where bare text says "typed in"; and it is not a pill (below), which is
   squarish and tinted and always a RECORD. Shape and colour both differ, so the two
   are told apart at a glance in a row that has both. Global for the same reason the
   pills are: the grid, the tray and the cell editor must not drift apart. */
.choice {
  display: inline-block; flex: 0 1 auto; min-width: 0; max-width: 100%; box-sizing: border-box; vertical-align: middle;
  height: 20px; line-height: 20px; padding: 0 9px; border-radius: 10px; background: var(--choice-bg);
  font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--text-primary);
}
/* Several in one cell: none shrinks to a stub — the ones past the edge are cut whole. */
.choice.many { flex: none; }
/* The same capsule while it is being edited (CellEditor's multi-select): only the × is new. */
.chip.choice { display: inline-flex; align-items: center; gap: 3px; flex: none; border: none; margin: 0; padding: 0 3px 0 9px; overflow: visible; }
/* PILLS — every linked record, everywhere (components/RecordPill.vue). A pill is
   ALWAYS drawn as one: tinted for a link, in outline for a backlink, and for a
   junction pair the other end's pill with the status beside it as a capsule. Squarish, where a select's capsule (.choice) is round —
   the shape is what tells a record from a tag. Neutral, unless the relationship has
   a colour: then RecordPill sets the three --pill-* tints from it. The actions
   float past the pill's end on hover (or over its tail — `.flip` — when there is no
   room past it): no space is kept for them, and nothing shifts. Global on purpose:
   the grid, the tray, the cards and the kanban must not drift apart. */
.pills { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 4px; min-width: 0; max-width: 100%; }
.pills.column { flex-direction: column; align-items: flex-start; flex-wrap: nowrap; gap: 2px; }
.pill {
  --pill-edge: transparent;   /* --pill-bg and --pill-line: theme.css */
  position: relative; display: inline-flex; align-items: center; min-width: 0; max-width: 100%; box-sizing: border-box;
  border-radius: 4px; background: var(--pill-bg); box-shadow: inset 0 0 0 1px var(--pill-edge);
  font-size: 12px; font-style: normal; line-height: 20px; white-space: nowrap; color: var(--text-primary); cursor: default;
}
.pill-text { overflow: hidden; text-overflow: ellipsis; min-width: 0; padding: 0 7px; }
.pill.back { background: none; box-shadow: inset 0 0 0 1px var(--pill-line); color: var(--text-secondary); }
/* A PAIR (a junction row, seen from one of its ends) is drawn as what its two parts
   ARE: the other end is a record — a pill — and its status is a choice — a capsule
   (.choice's look). The pair's own box carries nothing: it is the two side by side,
   and the "›" between them stays in the text (search, tests, a screen reader) and is
   only not drawn. `--pair-slot`, set by whoever lays a COLUMN of pairs out (a grid
   column, a card), is the room given to the other end, so every status under it
   starts at the same x (client/textWidth.ts); unset, the status simply follows. */
.pill.junction { background: none; box-shadow: none; }
.pill.junction .pill-text { display: inline-flex; align-items: center; gap: 6px; padding: 0; }
/* (`width`, not a flex-basis: a flex container's own width is the sum of its items'
   WIDTHS — a basis wider than the name was taken out of the status, which then ended
   in an ellipsis with the whole cell free beside it.) */
.pill-slot { display: inline-flex; flex: 0 1 auto; width: var(--pair-slot, auto); min-width: 0; }
.pill-main { overflow: hidden; text-overflow: ellipsis; min-width: 0; padding: 0 7px; border-radius: 4px; background: var(--pill-bg); box-shadow: inset 0 0 0 1px var(--pill-edge); }
.pill-sep { display: none; }
/* JUMP (RecordPill `jump`): the record is on the open canvas, and this goes to its
   card. Inside the pill's own box, behind a hairline — a second, smaller button in
   the same shape — and always drawn. It never shrinks: the NAME gives way. In a
   pair the box is `.pill-main`, which becomes a row of [name][→] for it. */
.pill-jump {
  flex: none; align-self: stretch; display: inline-flex; align-items: center; justify-content: center;
  width: 17px; padding: 0; margin: 0; border: none; border-left: 1px solid var(--line-soft);
  border-radius: 0 4px 4px 0; background: none; color: var(--text-secondary); cursor: pointer; font: inherit;
}
.pill-jump svg { width: 9px; height: 9px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.pill-jump:hover { background: var(--accent); color: var(--on-accent); }
.pill.jumps > .pill-text { padding-right: 5px; }
.pill.junction.jumps > .pill-text { padding-right: 0; }
.pill.jumps .pill-main { display: inline-flex; align-items: stretch; padding-right: 0; }
.pill.jumps .pill-label { overflow: hidden; text-overflow: ellipsis; min-width: 0; padding-right: 5px; }
.pill-status { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; padding: 0 9px; border-radius: 10px; background: var(--choice-bg); }
/* A count ("3 Edits"): the number carries it, the noun is quieter. */
.pill.count .pill-text { color: var(--text-secondary); }
.pill-n { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text-primary); }
/* A warned pill (the Resolve tool's "not on the timeline"): the mark sits inside, before the text, and the border says so too. */
.pill.warned { border-color: var(--warning); }
.pill-warn { display: inline-flex; align-items: center; margin-left: 5px; flex: none; }
.pill.warned > .pill-text { padding-left: 4px; }
.pill:hover, .pill.on { box-shadow: inset 0 0 0 1px var(--accent); }
.pill.junction:hover, .pill.junction.on { box-shadow: none; }
.pill.junction:hover .pill-main, .pill.junction.on .pill-main { box-shadow: inset 0 0 0 1px var(--accent); }
.pill-actions {
  position: absolute; left: calc(100% - 3px); top: 50%; transform: translateY(-50%); z-index: 6;
  display: none; align-items: center; height: 18px; box-sizing: border-box; padding: 0 2px;
  background: var(--controls-bg); border: 1px solid var(--accent); border-radius: 4px; box-shadow: var(--card-shadow);
}
.pill:hover > .pill-actions { display: inline-flex; }
.pill.flip > .pill-actions { left: auto; right: 0; }
.pill-edit, .pill-x { background: none; border: none; cursor: pointer; font-size: 11px; line-height: 16px; padding: 0 3px; }
.pill-edit { color: var(--text-secondary); }
.pill-edit:hover { color: var(--accent); }
.pill-x { color: var(--text-muted); font-size: 12px; }
.pill-x:hover { color: var(--danger); }
.pills.column .pill, .rp-value .pill { cursor: grab; }   /* draggable ones (cards, tray) */
/* A pill you can OPEN: the whole pill is the click target; the ⤢ is only a hint,
   revealed on hover with its space always reserved so nothing shifts. */
.chip.openable { cursor: pointer; }
.chip.openable:hover { border-color: var(--accent); }
.chip-open { visibility: hidden; color: var(--accent); padding: 0 1px; font-size: 11px; line-height: 1; }
.chip:hover .chip-open { visibility: visible; }
.chip-add {
  background: none; border: 1px dashed var(--border-main); color: var(--text-muted);
  border-radius: 10px; font-size: 11px; padding: 1px 4px; cursor: pointer;
}
/* Rich text — GLOBAL on purpose: this markup is generated (v-html in RichTextView,
   ProseMirror's own DOM in the editor), so scoped styles cannot reach it. One set
   of rules for both, so a note reads the same being read and being written. */
.rich, .ProseMirror { font-size: 13px; line-height: 1.5; color: var(--text-primary); outline: none; word-break: break-word; }
.rich > :first-child, .ProseMirror > :first-child { margin-top: 0; }
.rich > :last-child, .ProseMirror > :last-child { margin-bottom: 0; }
.rich p, .ProseMirror p { margin: 0 0 0.6em; }
.rich h1, .rich h2, .rich h3, .ProseMirror h1, .ProseMirror h2, .ProseMirror h3 { margin: 0.9em 0 0.4em; line-height: 1.25; }
.rich h1, .ProseMirror h1 { font-size: 18px; } .rich h2, .ProseMirror h2 { font-size: 16px; } .rich h3, .ProseMirror h3 { font-size: 14px; }
.rich ul, .rich ol, .ProseMirror ul, .ProseMirror ol { margin: 0 0 0.6em; padding-left: 1.4em; }
.rich ul[data-type='taskList'], .ProseMirror ul[data-type='taskList'] { list-style: none; padding-left: 0.2em; }
.rich ul[data-type='taskList'] li, .ProseMirror ul[data-type='taskList'] li { display: flex; gap: 6px; }
.rich ul[data-type='taskList'] li > div, .ProseMirror ul[data-type='taskList'] li > div { flex: 1; }
.rich blockquote, .ProseMirror blockquote { margin: 0 0 0.6em; padding-left: 10px; border-left: 3px solid var(--border-main); color: var(--text-secondary); }
.rich code, .ProseMirror code { background: var(--controls-bg); border-radius: 3px; padding: 0 4px; font-size: 12px; }
.rich pre, .ProseMirror pre { background: var(--controls-bg); border-radius: 4px; padding: 8px 10px 14px; overflow-x: auto; margin: 0 0 0.6em; }
.rich pre code, .ProseMirror pre code { background: none; padding: 0; }
.rich hr, .ProseMirror hr { border: none; border-top: 1px solid var(--border-main); margin: 0.8em 0; }
.rich a, .ProseMirror a { color: var(--accent); }
.rich img, .ProseMirror img { max-width: 100%; height: auto; border-radius: 3px; display: block; margin: 0.4em 0; }
.ProseMirror img.ProseMirror-selectednode { outline: 2px solid var(--accent); }
.rich table, .ProseMirror table { border-collapse: collapse; margin: 0 0 0.6em; max-width: 100%; display: block; overflow-x: auto; padding-bottom: 12px; }   /* bottom: room for an overlay scrollbar */
.rich td, .rich th, .ProseMirror td, .ProseMirror th { border: 1px solid var(--border-main); padding: 3px 8px; vertical-align: top; min-width: 40px; }
.rich th, .ProseMirror th { background: var(--controls-bg); font-weight: 600; text-align: left; }
/* A table made SMALLER as a whole (richtext/tableScale.ts): its text and its cells' padding
   shrink together. `data-scale` and the custom property sit on the <table> when read-only
   and on the editor's wrapper around it; the cells read the property either way. */
.rich [data-scale], .ProseMirror [data-scale] { font-size: calc(1em * var(--tbl-scale, 1)); }
.rich [data-scale] :is(td, th), .ProseMirror [data-scale] :is(td, th) { padding: calc(3px * var(--tbl-scale, 1)) calc(8px * var(--tbl-scale, 1)); min-width: calc(40px * var(--tbl-scale, 1)); }
/* Heading folds (richtext/folds.ts) — the editor's only. The chevron hangs in the left
   margin, always there (nothing appears on hover); a folded heading says so with "…". */
.ProseMirror .fold-head { position: relative; }
.ProseMirror .fold-chevron {
  position: absolute; left: -20px; top: 50%; transform: translateY(-50%); width: 16px; height: 16px; padding: 0;
  background: none; border: none; border-radius: 3px; cursor: pointer; color: var(--text-faint); display: flex; align-items: center; justify-content: center;
}
.ProseMirror .fold-chevron:hover { color: var(--accent); background: var(--bg-surface-hover); }
.ProseMirror .fold-chevron svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.ProseMirror .fold-head.folded .fold-chevron { color: var(--accent); }
.ProseMirror .fold-head.folded::after { content: ' …'; color: var(--text-faint); font-weight: 400; }
.ProseMirror .fold-hidden { display: none; }
.ProseMirror p.is-editor-empty:first-child::before { content: attr(data-placeholder); color: var(--text-faint); float: left; height: 0; pointer-events: none; }

/* desktop: files over the window, and the tools' notices (client/desktop.ts) */
.file-drop { position: fixed; inset: 0; z-index: 400; pointer-events: none; display: flex; align-items: center; justify-content: center;
             background: var(--bg-overlay-thin); border: 3px dashed var(--text-muted); }
.file-drop.ok { border-color: var(--accent); }
/* Over a record the shade lifts, so the ring on the card or row is what you see. */
.file-drop.onto { background: transparent; }
.file-drop-msg { background: var(--bg-app); border: 1px solid var(--border-main); border-radius: 8px; padding: 12px 20px; font-size: 14px; box-shadow: var(--card-shadow-drag); }
.file-drop-msg.follow { position: fixed; padding: 6px 12px; font-size: 13px; border-color: var(--accent); max-width: 420px; }
.notice-pills { display: inline-flex; flex-wrap: wrap; gap: 4px; margin-left: 6px; vertical-align: middle; }
.notice-pill { font: inherit; font-size: 11px; padding: 1px 8px; border-radius: 10px; border: 1px solid var(--accent); background: var(--accent-ring); color: var(--text-primary); cursor: pointer; }
.notice-pill:hover { background: var(--accent); color: var(--on-accent); }
.desk-notices { position: fixed; right: 12px; bottom: 12px; z-index: 300; display: flex; flex-direction: column; gap: 4px; max-width: 420px; }
.desk-job { font-size: 11px; color: var(--accent); text-align: right; }
.desk-more { align-self: flex-end; background: var(--bg-app); border: 1px solid var(--border-main); border-radius: 4px; padding: 2px 8px; font: inherit; font-size: 11px; color: var(--text-secondary); cursor: pointer; box-shadow: var(--card-shadow-drag); }
.desk-more:hover { color: var(--text-primary); border-color: var(--accent); }
.desk-notice { background: var(--bg-app); border: 1px solid var(--border-main); border-left: 3px solid var(--accent); border-radius: 4px; padding: 6px 10px; font-size: 12px; cursor: pointer; box-shadow: var(--card-shadow-drag); }
.desk-notice.warn { border-left-color: var(--notice-warn); }
.desk-notice.error { border-left-color: var(--danger); }

.errors {
  margin: 0; padding: 8px 12px; background: var(--bg-error); color: var(--text-error);
  font-size: 11px; max-height: 120px; overflow: auto; flex: none;
}
</style>
