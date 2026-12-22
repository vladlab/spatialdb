<!--
  The grid: one table, through one saved view.

  Everything here renders from the local store. Sorting and filtering are
  `applyView` from contract/views.ts, run over the WHOLE table — which is why the
  first thing this does is ask the store to walk the table to the end. Until that
  finishes, the sort is a sort of a prefix, so the toolbar says so.

  SELECT, THEN EDIT — Airtable's model, because arrow keys cannot both move
  between cells and move a caret inside one:

    ⇅ in a header           sorts (shift adds a sort); the header itself is the drag handle
    click / arrows / Tab    move the SELECTION (a ring on the cell; no input exists)
    Enter, F2, double-click start EDITING the selected cell (mounts a CellEditor)
    typing a character      starts editing AND replaces the value with it
    Delete / Backspace      clears the selected cell (or every cell of a range)
    Shift+arrows / Shift+click  a RANGE from the selected cell: Ctrl+V pastes the one
                            copied value into every cell of it, Delete clears them —
                            one Ctrl+Z either way (cellClipboard.ts)
    Space                   ticks a checkbox (Enter does too — it has no edit mode);
                            on any other cell it OPENS the record in the side panel
    while editing           Enter commits + moves down · Tab commits + moves right
                            Shift+Tab left · Escape cancels · see CellEditor.vue

  Enter on the LAST row commits and stays put. It does not create a record:
  that was asked about and decided. "+ add record" does, and drops you straight
  into editing the new row's first cell.

  The selection is (record id, field id), not (row, column) — so it stays on the
  same DATA when a sort reorders rows, a peer inserts one above, or a column is
  hidden. If the record or field goes away, the selection goes with it.

  ROWS are selected separately from cells, by their NUMBER (the first column):
  click, Shift+click for a range, Ctrl+click to toggle, Ctrl+A for every row in
  the view. A selected row is something you can DRAG (client/recordDrag.ts) onto
  anything registered as a drop target — today only a canvas, and nothing shows a
  grid and a canvas at once since the docked grid was removed, so dragging has no
  visible destination until split panes exist. Row selection and the drag service
  are kept for that; they are tested and cost nothing meanwhile.

  RIGHT-CLICK A ROW for its menu: open, duplicate, delete. On a row that is part of a
  row selection it acts on the whole selection ("Delete 3 records…"); on any other row,
  on that row alone — and it does not disturb the cell or row selection either way.
  Inside a cell that is being EDITED the right-click is the browser's own (paste,
  spelling): the editor is a text box.

  Things that are deliberate rather than missing:

  - ROWS ARE WINDOWED. Only the rows in (and just around) the viewport are in the
    DOM; two spacer rows stand in for the rest. 50,000 rows of editors is ~half a
    million DOM nodes otherwise. The price is a FIXED ROW HEIGHT: cells clip
    rather than wrap, because the window maths is `index * ROW_H`. The expanded
    record view (step 4) is where long values get room.
  - A VIEW'S CONFIG IS SHARED AND SAVED ON EVERY CHANGE, like Airtable: there is
    no "unsaved filter" state. It travels as a `view.update`, so a colleague
    looking at the same view sees the filter change. A table with no views shows
    everything; the first sort/filter/hide creates a view to hold it.
  - A ROW YOU JUST CREATED IGNORES THE FILTER until you switch view or table.
    Otherwise "add record" under `status = done` creates a row that vanishes
    before you can type in it — it is blank, so it does not match.
  - The quick-search box is NOT part of the view. It is "find that file", not
    "this view shows QC failures", and it is not saved or shared.
  - COLUMN ORDER AND WIDTHS ARE THE VIEW'S (`order`, `widths` in contract/views.ts),
    like `hidden` — never the schema's. Field `position` DEFINES the primary field
    (contract/labels.ts), so a column drag writing it would rename every record; the
    schema order is edited in Table settings instead, and is what a view that has
    never been arranged shows. Drag a header to reorder (a short press still sorts);
    drag its right edge to resize. Widths are saved without an undo step: Ctrl+Z after
    a resize should still undo your last EDIT, not the column.
  - THE `#` COLUMN AND THE PRIMARY FIELD ARE PINNED — sticky on the left — so a row can
    always be identified and opened (⤢) however far right you scroll. The primary
    cannot be moved, and cannot be hidden: it is how a row says what it is.
-->
<template>
  <section ref="scrollerRoot" class="gridview">
    <div class="bar context-bar">
      <!-- VIEWS: one control that NAMES the view you are in and, opened, LISTS them
           all. It was a row of tabs that looked like any other buttons in this bar,
           so "which view am I in" and "what views exist" were both unanswered — the
           owner could make a view and then not find it. Not in the navigation tree:
           the tree is WHERE you are; a view is HOW you are looking at this table,
           and belongs to the table's own toolbar. -->
      <details ref="viewMenu" class="menu view-menu">
        <summary :title="`You are in the view “${viewName}”. Sort, filter and hidden fields below belong to it — and are saved to it, for everyone.`">
          <span class="view-label">view</span> <b class="view-name">{{ viewName }}</b>
        </summary>
        <div class="pop view-pop">
          <!-- THE GRID: permanent and first. It is the table itself — and the schema
               editor — so it can never be renamed, deleted, or turned into a board. Its
               sort, filter and hidden fields ARE saved to it, like any view (Airtable's
               default view). Its row's id is the TABLE's id: that is how every client
               knows which one it is, without a flag anywhere. -->
          <div class="view-row builtin" :class="{ on: isBuiltin(active) }" @click="pickView(props.tableId)">
            <span class="view-tick">{{ isBuiltin(active) ? '✓' : '' }}</span>
            <span class="view-title">Grid</span>
            <span class="view-sum">{{ builtin ? summarise(builtin.config) : 'everything, unsorted' }} · always here</span>
          </div>
          <div v-for="v in otherViews" :key="v.id" class="view-row" :class="{ on: v.id === active?.id }" @click="pickView(v.id)">
            <span class="view-tick">{{ v.id === active?.id ? '✓' : '' }}</span>
            <span class="view-title">{{ v.name }}</span>
            <span class="view-sum">{{ summarise(v.config) }}</span>
            <button class="view-act" title="Rename" @click.stop="renameView(v.id, v.name)">✎</button>
            <button class="view-act" title="Duplicate — a new view starting from this one" @click.stop="duplicateView(v.id, v.name)">⧉</button>
            <button class="view-act danger" title="Delete this view (records are not affected)" @click.stop="deleteView(v.id, v.name)">×</button>
          </div>
          <button class="new-view" @click="newView()">+ new view <span class="muted">— starts from this one</span></button>
          <button v-if="kanbanable.length" class="new-view new-board" @click="newView('kanban')">+ new board <span class="muted">— cards in columns</span></button>
          <p v-else class="hint-line">A board needs a single select, or a link ticked “single”, to make its columns.</p>
          <p class="hint-line">A view is a saved way of looking at this table: its sort, filters and hidden fields. Views are shared, and every change is saved as you make it.</p>
        </div>
      </details>

      <details ref="sortMenu" class="menu">
        <summary :class="{ active: config.sort.length }">
          sort<template v-if="config.sort.length"> · {{ config.sort.length }}</template>
        </summary>
        <div class="pop">
          <div v-for="(s, i) in config.sort" :key="i" class="line">
            <select :value="s.fieldId" @change="patchSort(i, { fieldId: val($event) })">
              <option v-for="f in sortable" :key="f.id" :value="f.id">{{ f.name }}</option>
            </select>
            <select :value="s.dir" @change="patchSort(i, { dir: val($event) as 'asc' | 'desc' })">
              <option value="asc">A → Z, 1 → 9</option>
              <option value="desc">Z → A, 9 → 1</option>
            </select>
            <button class="x" @click="save({ sort: config.sort.filter((_, j) => j !== i) })">×</button>
          </div>
          <button v-if="sortable.length" class="ghost" @click="addSort">+ sort by…</button>
          <p class="note">Empty cells always sort last.</p>
        </div>
      </details>

      <details class="menu">
        <summary :class="{ active: config.filters.length }">
          filter<template v-if="config.filters.length"> · {{ config.filters.length }}</template>
        </summary>
        <div class="pop">
          <FilterLines :store="store" :table-id="tableId" :filters="config.filters" @update:filters="save({ filters: $event })" />
        </div>
      </details>

      <!-- GROUP: rows gathered under a header per value, each header with a count and
           its own "+". A record added under a header INHERITS that group — adding a
           file under "Ep 101" links it to Ep 101 (client/scope.ts, createRecord). -->
      <!-- A BOARD: which field makes the columns, and what a drag does. -->
      <details v-if="kanban" class="menu kanban-menu">
        <summary class="active">stack by · {{ fieldName(kanban.fieldId) }}</summary>
        <div class="pop">
          <div class="line"><span class="muted">stack by</span>
            <!-- Changing the field drops `hideEmpty`: its default depends on the field's type. -->
            <select class="kanban-field" :value="kanban.fieldId" @change="save({ kanban: { fieldId: ($event.target as HTMLSelectElement).value } })">
              <option v-for="f in kanbanable" :key="f.id" :value="f.id">{{ f.name }}</option>
            </select>
          </div>
          <p class="hint-line">A stack per choice of a select, per record of a link ticked “single” (in the field's ⚙), or per distinct value of a text or number field. Dragging a card moves it — onto a text or number stack, it writes that value. Filters, sort and hidden fields apply to the cards.</p>
        </div>
      </details>
      <!-- A view-wide setting, so it sits on the bar itself (UI-NOTES: never inside a local menu). -->
      <!-- Same words and look as the canvas's "empty: hidden / shown" toggle. -->
      <button v-if="kanban && kanbanField" class="kanban-hide-empty" :class="{ active: kanbanHideEmpty }"
              :title="(kanbanHideEmpty ? 'Stacks with no cards are hidden — click to show them' : 'Hide stacks with no cards in them') + ' (for this board, for everyone). While you search, stacks with no matches are always hidden.'"
              @click="save({ kanban: { ...kanban, hideEmpty: !kanbanHideEmpty } })">{{ kanbanHideEmpty ? 'empty stacks: hidden' : 'empty stacks: shown' }}</button>

      <details v-if="!kanban" class="menu group-menu">
        <summary :class="{ active: groupBy.length }">
          group<template v-if="groupBy.length"> · {{ groupBy.map((id) => fieldName(id)).join(' › ') }}</template>
        </summary>
        <div class="pop">
          <div v-for="(gid, gi) in groupBy" :key="gid" class="line">
            <span class="muted">{{ gi === 0 ? 'by' : 'then by' }}</span>
            <select :value="gid" @change="setGroup(gi, ($event.target as HTMLSelectElement).value)">
              <option v-for="f in groupable" :key="f.id" :value="f.id" :disabled="groupBy.includes(f.id) && f.id !== gid">{{ f.name }}</option>
            </select>
            <button class="x" title="Remove this level" @click="setGroup(gi, '')">×</button>
          </div>
          <!-- Choosing a level does NOT group by anything until you pick the field. It
               used to grab the first free one — usually Name — and for a moment the grid
               was one group per record. -->
          <div v-if="addingGroup" class="line">
            <span class="muted">{{ groupBy.length ? 'then by' : 'by' }}</span>
            <select class="pending-group" value="" @change="chooseGroup(($event.target as HTMLSelectElement).value)">
              <option value="" disabled>choose a field…</option>
              <option v-for="f in groupable" :key="f.id" :value="f.id" :disabled="groupBy.includes(f.id)">{{ f.name }}</option>
            </select>
            <button class="x" title="Never mind" @click="addingGroup = false">×</button>
          </div>
          <button v-else-if="groupBy.length < 2 && groupable.length > groupBy.length" class="add-line add-group" @click="addingGroup = true">+ {{ groupBy.length ? 'then group by…' : 'group by…' }}</button>
          <p v-if="groupBy.length" class="hint-line">Each group has its own “+”: a record added there gets that group's value. Rows keep the view's sort inside each group.</p>
        </div>
      </details>

      <!-- COLOUR: conditional colour, saved with the view like its filters
           (contract/colorRules.ts). A row the first matching rule paints gets a WASH and a
           stripe on its # cell; a rule painting one field tints that cell's value. -->
      <details class="menu colour-menu">
        <summary :class="{ active: rules.length }">
          colour<template v-if="rules.length"> · {{ rules.length }}</template>
        </summary>
        <div class="pop colour-pop">
          <ColorRules :store="store" :table-id="tableId" :rules="rules" row-word="row" @update:rules="save({ rules: $event.length ? ($event as ColorRule[]) : undefined })" />
        </div>
      </details>
      <span v-if="legend.length" class="tint-legend"><span v-for="l in legend" :key="l.tint + l.label" :class="`tint-${l.tint}`"><i />{{ l.label }}</span></span>

      <details class="menu">
        <summary :class="{ active: hiddenCount }">
          fields<template v-if="hiddenCount"> · {{ hiddenCount }} hidden</template>
        </summary>
        <div class="pop fields-pop">
          <!-- In COLUMN order, with the column's own ↑↓ — this list is also where the
               order is arranged without a mouse drag. The primary is fixed first. -->
          <div v-for="(f, i) in columns" :key="f.id" class="line check field-line" :data-field="f.id">
            <label class="field-tick" :title="f.id === primaryId ? 'The primary field is always shown' : ''">
              <input type="checkbox" :checked="isShown(f.id)" :disabled="f.id === primaryId" @change="toggleHidden(f.id)" />
              <span v-if="f.id === primaryId" class="star">★</span>{{ f.name }}
            </label>
            <span class="spacer" />
            <template v-if="f.id !== primaryId">
              <button class="mv prev" :disabled="i <= (primaryId ? 1 : 0)" title="Move left" @click="moveTo(f.id, i - 1)">↑</button>
              <button class="mv next" :disabled="i === columns.length - 1" title="Move right" @click="moveTo(f.id, i + 1)">↓</button>
            </template>
          </div>
          <!-- BACK TO THE TABLE'S OWN ORDER: forget this view's arrangement, so its columns
               follow the field order in the table's ⚙ settings again — now, and when that
               order is changed later. Widths and hidden fields are not touched. Greyed
               out when the view has no arrangement of its own. -->
          <button class="ghost reset-order" :disabled="!hasOwnOrder"
                  :title="hasOwnOrder ? 'Put this view\'s columns back in the table\'s own field order (⚙ Table settings), and keep following it. Widths and hidden fields stay. Ctrl+Z undoes it.' : 'This view already follows the table\'s own field order'"
                  @click="resetOrder">↺ reset column order</button>
          <p class="hint-line">Order and widths are saved to this view. The default order — and which field is primary — is set in the table's ⚙ settings.</p>
        </div>
      </details>

      <input v-model="search" class="search" type="search" placeholder="search…" />

      <!-- WHY the grid shows what it shows under the current scope: "in Duke", or —
           for a table with no membership link — that it is NOT scoped and is shown
           whole. Never silent: three layers of narrowing can hide a record. -->
      <span v-if="scopeInfo.note" class="scope-note" :class="{ unscoped: !scopeInfo.scoped }" :title="scopeInfo.note">{{ scopeInfo.scoped ? scopeInfo.note : 'not scoped' }}</span>

      <span class="spacer" />
      <span class="count" :class="{ warn: load?.state !== 'loaded' }">
        <template v-if="load?.state === 'loading'">
          loading… {{ fmtN(load.rows) }} rows — sort and filter are partial until this finishes
        </template>
        <template v-else-if="load?.state === 'failed'">load failed — see errors below</template>
        <template v-else>
          {{ fmtN(matched.length) }}<template v-if="matched.length !== total"> of {{ fmtN(total) }}</template>
          {{ total === 1 ? 'record' : 'records' }}
        </template>
      </span>
    </div>

    <KanbanView v-if="kanban && kanbanField" class="stage-body" :store="store" :records="matched" :universe="viewedRecs" :field="kanbanField"
                :hide-empty="kanbanHideEmpty" :searching="search.trim() !== ''"
                :card-fields="shown.filter((f) => f.id !== primaryField?.id)" :primary="primaryField" :open-id="openRecordId"
                @open-record="$emit('open-record', $event)" @create="createInColumn" />
    <div v-else ref="scroller" class="scroller stage-body" tabindex="0" @scroll.passive="onScroll" @keydown="onGridKey" @copy="onCopy" @paste="onPaste">
      <!-- `padRight`: PINNED cards float over the view's right edge (App.vue). The table gets that
           much see-through border, so its last column and the add-field column can always be
           scrolled clear of them — the view is covered, never unreachable. -->
      <table class="grid" :style="padRight ? { borderRight: `${padRight}px solid transparent` } : undefined">
        <thead>
          <tr>
            <th class="num pin">#</th>
            <th v-for="f in shown" :key="f.id" :ref="(el) => setHeaderEl(f.id, el)" :data-field="f.id"
                :title="f.id === primaryId ? 'Primary field — pinned' : 'Drag to move the column'"
                class="col" :class="{ pin: f.id === primaryId, sorted: !!sortMark(f.id), dragging: drag?.id === f.id, 'drop-before': drag?.over === f.id && drag.side === 'before', 'drop-after': drag?.over === f.id && drag.side === 'after' }"
                :style="colStyle(f.id)"
                @pointerdown="onHeaderDown(f, $event)">
              <span v-if="f.id === primaryId" class="star" title="Primary field: records in this table are named by it">★</span>
              <span class="th-name">{{ f.name }}</span>
              <!-- SORTING IS THE ARROW, not the header. The header is also the drag handle
                   and the resize handle's neighbour; a click that landed anywhere on it used
                   to sort, which is how a resize ended in a sort. Faint ⇅ on hover; the
                   direction (and rank, in a multi-sort) once sorted. -->
              <button class="th-sort" :class="{ on: sortMark(f.id) }" :title="sortMark(f.id) ? 'Sorted — click to change · shift-click to keep the other sorts' : 'Sort by this column · shift-click to add a sort'"
                      @pointerdown.stop @click.stop="headerSort(f, $event)">{{ sortMark(f.id) || '⇅' }}</button>
              <button v-if="!SYSTEM_FIELD_TYPES.has(f.type)" class="th-menu" title="Field settings" @pointerdown.stop @click.stop="menuFor = menuFor === f.id ? '' : f.id">⚙</button>
              <!-- The SAME controls as the schema tab's rows — see schemaActions.ts. -->
              <Popover v-if="menuFor === f.id" :anchor="headerEls.get(f.id)" @close="menuFor = ''">
                <FieldSettings layout="stack" :store="store" :actions="schema" :field="f" @deleted="menuFor = ''" />
                <button class="ghost hide" :disabled="f.id === primaryId" :title="f.id === primaryId ? 'The primary field is always shown' : ''" @click="toggleHidden(f.id); menuFor = ''">hide in this view</button>
              </Popover>
              <!-- The RESIZE handle: the column's right edge. Its press is its own — no sort, no drag. -->
              <span class="th-resize" title="Drag to resize · double-click for auto width"
                    @pointerdown.stop.prevent="onResizeDown(f.id, $event)" @click.stop @dblclick.stop="setWidth(f.id, undefined)" />
            </th>
            <th class="add-field" :ref="(el) => setHeaderEl('+', el)" title="Add a field">
              <button class="th-add" @click.stop="menuFor = menuFor === '+' ? '' : '+'">+</button>
              <Popover v-if="menuFor === '+'" :anchor="headerEls.get('+')" align="right" @close="menuFor = ''">
                <FieldForm layout="stack" autofocus :store="store" :actions="schema" :table-id="tableId" />
              </Popover>
            </th>
            <th class="act" />
          </tr>
        </thead>
        <tbody>
          <tr v-if="padTop" aria-hidden="true"><td :colspan="shown.length + 3" :style="{ height: padTop + 'px', padding: 0, border: 0 }" /></tr>
          <template v-for="it in windowed" :key="it.kind === 'group' ? 'g' + it.path : it.record.id">
          <!-- A GROUP HEADER. Taller than a row (GROUP_H by level, Oct 17) — the window
               maths is per-item offsets (`offsets` below), not `index × ROW_H`. -->
          <tr v-if="it.kind === 'group'" class="group-row" :class="`level-${it.level}`" :data-path="it.path">
            <td :colspan="shown.length + 3">
              <div class="group-head" :style="{ paddingLeft: 8 + it.level * 18 + 'px' }">
                <button class="group-fold" :title="collapsed.has(it.path) ? 'Expand' : 'Collapse'" @click="toggleGroup(it.path)">{{ collapsed.has(it.path) ? '▸' : '▾' }}</button>
                <span class="group-field">{{ fieldName(it.fieldId) }}</span>
                <span class="group-label" :class="{ empty: it.value.kind === 'empty' }">{{ it.label }}</span>
                <span class="group-count">{{ fmtN(it.count) }}</span>
                <button class="group-add" :title="addTitle(it)" @click="createIn(it)">+</button>
              </div>
            </td>
          </tr>
          <!-- `v-for … in [it.record]` is only a way to NAME the record `r` for the row's
               (long) body below; it always renders exactly one row. -->
          <template v-else>
          <tr v-for="r in [it.record]" :key="r.id" class="row" :data-record-id="r.id"
              :class="[{ pending: store.unconfirmed.value.has(r.id), fresh: fresh.has(r.id), rowsel: rowSel.has(r.id), alt: banded.has(r.id), opened: r.id === openRecordId, menued: rowMenu?.ids.includes(r.id), painted: !!paints.get(r.id)?.row, 'drop-target': r.id === dropTargetId }, paints.get(r.id)?.row ? `tint-${paints.get(r.id)!.row!.tint}` : '']"
              @contextmenu="onRowMenu(r.id, $event)">
            <!-- The row's HANDLE: click to select the row, drag to carry the selection
                 somewhere (a canvas). The ⤢ keeps to the right edge so it never sits
                 under a press meant for the handle. (There was a ⧉ beside it: a second
                 small target next to the one you aim for, and it duplicated rows by
                 accident. Ctrl+D on the selected rows and the tray's "duplicate" remain.) -->
            <td class="num pin" title="Click to select this row"
                @pointerdown="onRowHandleDown(r.id, rowIndex.get(r.id) ?? 0, $event)">
              <span class="n">{{ (rowIndex.get(r.id) ?? 0) + 1 }}</span>
              <button class="expand" tabindex="-1" title="Open record (Space)" @pointerdown.stop @mousedown.prevent @click="$emit('open-record', r.id)">⤢</button>
            </td>
            <td v-for="f in shown" :key="f.id"
                :class="[{ sel: isSel(r.id, f.id), rng: inRange(r.id, f.id), editing: isSel(r.id, f.id) && editing, pin: f.id === primaryId, sized: colWidth(f.id) !== undefined, 'cell-painted': !!paints.get(r.id)?.fields[f.id] }, paints.get(r.id)?.fields[f.id] ? `tint-${paints.get(r.id)!.fields[f.id].tint}` : '']"
                :style="colStyle(f.id)"
                @mousedown="onCellDown(r.id, f, $event)" @dblclick="startEdit(r.id, f)">
              <div class="cell">
                <!-- LINK: rows in `links`, so edited here rather than in CellEditor. -->
                <template v-if="f.type === 'link'">
                  <!-- Each linked record is a PILL (RecordPill.vue): a DOUBLE-CLICK opens that record
                       in the tray — and stops at the pill, so it does not also open this cell's
                       picker, as a double-click on the cell's empty part still does. Its × removes
                       the link; a single click does neither. It wears the field's arrow colour
                       when it has one. -->
                  <template v-for="c in [derived.countOf(r.id, f)]" :key="'n' + f.id">
                    <!-- A field shown as a COUNT (contract/pills.ts): one pill, "3 Edits",
                         which opens THIS record — the tray lists them. -->
                    <span v-if="c" class="pills">
                      <RecordPill v-if="c.n" :n="c.n" :text="c.noun" :title="c.title" :color="derived.pillColorOf(f)" @open="$emit('open-record', r.id)" />
                    </span>
                    <!-- The pills that fit, then an honest "+N" (CellPills measures): a cell is
                         one line, and a run of eight deliverables must not pass for three. -->
                    <CellPills v-else :total="linksFrom(r.id, f.id).length" @open="$emit('open-record', r.id)">
                      <RecordPill v-for="to in linksFrom(r.id, f.id)" :key="to" :text="labelFor(to)" :title="`Double-click opens ${labelFor(to)}`" removable :color="derived.pillColorOf(f)"
                                  :warn="derived.pillWarning(r.id, f.id, to)" @open="$emit('open-record', to)" @remove="removeLink(f.id, r.id, to)" />
                    </CellPills>
                    <!-- The Resolve tool's verdict on the LINK as a whole (an audio input not on the timeline) — the same icon the value cells wear. -->
                    <VerdictMark v-if="verdictOf(r.id, f.id)" class="cell-verdict" :kind="verdictOf(r.id, f.id)!.ok ? 'ok' : 'warn'" :title="verdictOf(r.id, f.id)!.title" />
                  </template>
                  <!-- Mounted for the ONE cell being edited; see LinkPicker.vue. -->
                  <LinkPicker v-if="isSel(r.id, f.id) && editing && targetOf(f)"
                              :store="store" :target-table-id="targetOf(f)!" :linked="linksFrom(r.id, f.id)"
                              :anchor="anchorEl" :seed="seed" :link-field="f.id" :from-record="r.id"
                              @add="(to) => addLink(f, r.id, to)" @remove="(to) => removeLink(f.id, r.id, to)"
                              @done="stopEdit" />
                </template>

                <!-- CHECKBOX: no edit mode. A real box, so a click on it toggles; a
                     click beside it only selects. tabindex -1: focus stays on the
                     grid, or the arrow keys stop working after every tick. -->
                <input v-else-if="f.type === 'checkbox'" type="checkbox" tabindex="-1"
                       :checked="r.data[f.key] === true"
                       @mousedown.stop="select(r.id, f.id)" @change="onBoxClick(r.id, f)" />

                <!-- Everything else: the VALUE is always rendered, and the editor is
                     laid over it. The value keeps holding the column's width while
                     hidden — this is an auto-layout table, and an <input> has a
                     built-in preferred width (about 20 characters) that is wider
                     than most values, so swapping one for the other made the whole
                     column jump wider on Enter and snap back on commit. -->
                <template v-else>
                  <span class="shown" :class="{ under: isSel(r.id, f.id) && editing && f.type !== 'backlink' }">
                    <!-- SELECT / MULTI-SELECT: each choice is a round capsule (App.vue, .choice) —
                         a value from a set list, not typed text, and not a record's pill. -->
                    <template v-if="f.type === 'multi_select'">
                      <span v-for="c in asList(r.data[f.key])" :key="c" class="choice many">{{ c }}</span>
                    </template>
                    <span v-else-if="f.type === 'select' && display(r.data[f.key])" class="value choice">{{ display(r.data[f.key]) }}</span>
                    <!-- RICH TEXT / ATTACHMENT: a summary. Neither fits a 30px row, so
                         Enter (or a double-click) opens the record panel instead. -->
                    <span v-else-if="f.type === 'rich_text'" class="value note" title="Enter opens the record to read or edit this">{{ notePreview(r.data[f.key]) }}</span>
                    <span v-else-if="f.type === 'structured'" class="value note" title="Enter opens the record to view or edit this"><VideoLayoutStrip v-if="r.data[f.key] !== undefined && shapeOf(f) === 'video_layout'" mini :value="r.data[f.key]" />{{ summariseValue(shapeOf(f), r.data[f.key]) }}</span>
                    <span v-else-if="f.type === 'attachment'" class="value note" title="Enter opens the record">{{ attachSummary(r.data[f.key]) }}</span>
                    <!-- BACKLINK: the other face of a link held on the far table — and WRITTEN here
                         the same way: a pill's × removes the row, the picker adds one (client/links.ts
                         `addLinkThrough`). The row is still held on the far record; this is just
                         the other side of it. -->
                    <template v-else-if="f.type === 'backlink'">
                      <span v-if="derived.backlinkOf(r.id, f) === null" class="broken" title="This backlink is broken: the link field it mirrored was deleted.">broken backlink</span>
                      <template v-else>
                        <template v-for="c in [derived.countOf(r.id, f)]" :key="'n' + f.id">
                          <!-- Shown as a COUNT: "12 Files", and for a junction's column still the + that adds a pair. -->
                          <template v-if="c">
                            <span class="pills">
                              <RecordPill v-if="c.n" :n="c.n" :text="c.noun" :title="c.title" :back="!junctionOf(f)" :color="derived.pillColorOf(f)" @open="$emit('open-record', r.id)" />
                            </span>
                            <button v-if="junctionOf(f)" class="junc-add" tabindex="-1" :title="`Add a ${junctionName(f)}`" @pointerdown.stop @mousedown.stop.prevent @click.stop="editJunction(r.id, f)">+</button>
                          </template>
                          <!-- A JUNCTION's column (sql/016), on ONE line: the FIRST pair — the other end
                               as a pill, its status as a capsule — and "+N" for the rest. The other end
                               gets the same room in every row (`--pair-slot`, pairSlots below), so the
                               statuses line up down the column. The whole table of pairs, every field of
                               it, is in the record tray (JunctionTable.vue): a row here cannot grow.
                               A double-click opens the OTHER record — the one the pill names, as
                               on a card and in the tray's table; ✎ changes the status (and its popup
                               opens the pair row); × deletes the pair; + (or Enter) adds one.
                               Writable, unlike a plain backlink. -->
                          <template v-else-if="junctionOf(f)">
                            <template v-for="ps in [pairsOf(r.id, f)]" :key="'p' + f.id">
                              <span class="pills pairline" :style="pairSlots.get(f.id) ? { '--pair-slot': pairSlots.get(f.id) + 'px' } : undefined">
                                <RecordPill v-for="p in ps.slice(0, 1)" :key="p.row" junction :text="p.text" :status="p.status" :color="derived.pillColorOf(f)"
                                            :on="junctionRow === p.row && isSel(r.id, f.id) && editing" :title="`A pair: double-click opens ${p.name}, ✎ changes its status`"
                                            removable remove-title="Delete this pair (undo restores it)"
                                            @edit="editJunction(r.id, f, p.row)" @open="$emit('open-record', p.other ?? p.row)" @remove="deleteJunctionRow(p.row)" />
                                <button v-if="ps.length > 1" class="more-pairs" tabindex="-1" :title="`${ps.length} here — open the record to see them all`"
                                        @pointerdown.stop @mousedown.stop.prevent @click.stop="$emit('open-record', r.id)">+{{ ps.length - 1 }}</button>
                              </span>
                            </template>
                            <button class="junc-add" tabindex="-1" :title="`Add a ${junctionName(f)}`" @pointerdown.stop @mousedown.stop.prevent @click.stop="editJunction(r.id, f)">+</button>
                          </template>
                          <CellPills v-else :total="(derived.backlinkOf(r.id, f) ?? []).length" @open="$emit('open-record', r.id)">
                            <RecordPill v-for="from in derived.backlinkOf(r.id, f) ?? []" :key="from" back :text="labelFor(from)" :title="`Double-click opens ${labelFor(from)}`" removable :color="derived.pillColorOf(f)"
                                        @open="$emit('open-record', from)" @remove="removeLinkThrough(store, f, r.id, from)" />
                          </CellPills>
                        </template>
                      </template>
                    </template>
                    <!-- LOOKUP: computed, read-only. Broken (its link field or far field
                         was deleted) is shown as such, not as an empty cell. -->
                    <template v-else-if="f.type === 'lookup'">
                      <span v-if="lookupOf(r.id, f) === null" class="broken" title="This lookup is broken: the link field it follows, or the field it shows, was deleted. Undo that delete, or delete this field.">broken lookup</span>
                      <span v-else class="value looked-up" title="Looked up — edit it on the linked record">{{ lookupOf(r.id, f)!.join(', ') }}</span>
                    </template>
                    <span v-else class="value">{{ f.type === 'created_at' ? formatCreated(r.data[f.key]) : formatNumberField(f, r.data[f.key]) ?? display(r.data[f.key]) }}</span>
                    <!-- The comparison's verdict on this cell — the same icon as the tray and cards (VerdictMark). -->
                    <VerdictMark v-if="verdictOf(r.id, f.id)" class="cell-verdict" :kind="verdictOf(r.id, f.id)!.ok ? 'ok' : 'warn'" :title="verdictOf(r.id, f.id)!.title" />
                  </span>
                  <!-- The DROPDOWN ARROW, on the selected cell only: a column of arrows is noise,
                       and beside several capsules it reads as one more of them. Laid OVER the
                       cell's right edge, so selecting never changes a width; and it takes no
                       press, so a click on it is the second click on the cell — which edits. -->
                  <span v-if="(f.type === 'select' || f.type === 'multi_select') && isSel(r.id, f.id) && !editing" class="choice-arrow" aria-hidden="true" />
                  <!-- A junction column's editor. OUTSIDE .shown: the editing cell's .shown goes
                       visibility:hidden (the value hides under the editor), and a popover inside it
                       would inherit that and never appear. Not a CellEditor either: one mounting
                       beside this would take the focus and close it. -->
                  <!-- A plain backlink's picker: the far table's records, as a link cell's. -->
                  <LinkPicker v-if="isSel(r.id, f.id) && editing && f.type === 'backlink' && !junctionOf(f) && backTarget(f)"
                              :store="store" :target-table-id="backTarget(f)!" :linked="derived.backlinkOf(r.id, f) ?? []"
                              :anchor="anchorEl" :seed="seed"
                              @add="(o) => addLinkThrough(store, f, r.id, o)" @remove="(o) => removeLinkThrough(store, f, r.id, o)" @done="stopEdit" />
                  <JunctionEditor v-if="isSel(r.id, f.id) && editing && f.type === 'backlink' && junctionOf(f)" :store="store" :table="junctionOf(f)!.table" :cfg="junctionOf(f)!.cfg"
                                  :side="junctionOf(f)!.side" :from="r.id" :row-id="junctionRow" :anchor="anchorEl"
                                  @done="stopEdit('none')" @open="(id: string) => { stopEdit('none'); $emit('open-record', id); }" />
                  <CellEditor v-if="isSel(r.id, f.id) && editing && f.type !== 'backlink'" class="over" :field="f" :value="r.data[f.key]" :seed="seed"
                              @set="(k, v) => setValue(r.id, k, v)" @unset="(k) => unsetValue(r.id, k)"
                              @done="stopEdit" @cancel="stopEdit('none')" />
                </template>
              </div>
            </td>
            <td class="add-field" />
            <td class="act">
              <!-- In a table of BOARDS every row is a canvas: this goes to it. -->
              <button v-if="isBoards" class="open-board" title="Open this board" @click="$emit('open-board', r.id)">▦ open</button>
              <button v-if="isReports" class="open-board open-report" title="Open this report" @click="$emit('open-report', r.id)">▤ open</button>
              <button v-if="isCalendars" class="open-board open-calendar" title="Open this calendar" @click="$emit('open-calendar', r.id)">▥ open</button>
              <button class="x" :title="isBoards ? 'Delete this board and everything placed on it (undoable)' : 'Delete record (undoable)'" @click="remove(r.id)">×</button>
            </td>
          </tr>
          </template>
          </template>
          <tr v-if="padBottom" aria-hidden="true"><td :colspan="shown.length + 3" :style="{ height: padBottom + 'px', padding: 0, border: 0 }" /></tr>
        </tbody>
      </table>
      <p v-if="!ownFields.length" class="hint">This table has no fields yet — press + in the header to add one.</p>
      <p v-else-if="!matched.length && load?.state === 'loaded'" class="hint">
        <template v-if="total">No records match this view.</template>
        <template v-else-if="scopeInfo.scoped && everything.length">Nothing {{ scopeInfo.note }} — {{ everything.length.toLocaleString() }} across all of them. Widen the scope in the breadcrumb.</template>
        <template v-else>No records yet.</template>
      </p>
    </div>

    <!-- A ROW's menu (right-click). Fixed to the window at the pointer — the grid scrolls
         under it, so a scroll closes it — and it says WHAT it is about first: the record's
         name, or how many rows. The look is the canvas menu's (App.vue, `.ctx`). -->
    <div v-if="rowMenu" ref="rowMenuEl" class="ctx row-menu" :style="{ left: rowMenu.x + 'px', top: rowMenu.y + 'px' }"
         @contextmenu.prevent.stop @mousedown.stop @keydown.stop>
      <div class="ctx-head">{{ rowMenu.ids.length > 1 ? `${rowMenu.ids.length} records` : labelFor(rowMenu.id) || 'untitled' }}</div>
      <hr />
      <button class="open-record" @click="rowMenuDo((m) => emit('open-record', m.id))">{{ rowMenu.ids.length > 1 ? `Open “${labelFor(rowMenu.id) || 'untitled'}”` : 'Open record' }}</button>
      <button class="to-hand" title="Keep track of these in the hand, the strip along the bottom — Ctrl+H" @click="rowMenuDo((m) => toggleHand(m.ids))">{{ rowMenu.ids.every((id) => inHand(id)) ? 'Remove from hand' : 'To hand' }}</button>
      <button v-if="isBoards" class="open-board-item" @click="rowMenuDo((m) => emit('open-board', m.id))">▦ Open this board</button>
      <button v-if="isReports" class="open-report-item" @click="rowMenuDo((m) => emit('open-report', m.id))">▤ Open this report</button>
      <button v-if="isCalendars" class="open-calendar-item" @click="rowMenuDo((m) => emit('open-calendar', m.id))">▥ Open this calendar</button>
      <button v-if="!isJunction" class="duplicate-record" @click="rowMenuDo((m) => duplicateRows(m.ids))">{{ rowMenu.ids.length > 1 ? `Duplicate ${rowMenu.ids.length} records` : 'Duplicate record' }}</button>
      <!-- A note as a whole page, in a new browser tab (client/noteLinks.ts): one item per
           rich text field, one record at a time; absent in the desktop app. -->
      <template v-if="rowMenu.ids.length === 1">
        <button v-for="nf in noteFields(store, rowMenu.id)" :key="nf.id" class="open-note" :data-field="nf.id"
                @click="rowMenuDo((m) => openNote(m.id, nf.id))">Open “{{ nf.name }}” in a tab ↗</button>
      </template>
      <!-- The Resolve tool (client/tools/resolveIngest.ts): one record at a time, desktop only. -->
      <button v-if="rowMenu.ids.length === 1 && resolveOffered(store, rowMenu.id)" class="resolve-ingest" @click="rowMenuDo((m) => ingestFromResolve(store, m.id, labelFor(m.id)))">Ingest info from Resolve…</button>
      <hr />
      <button class="danger delete-record" @click="rowMenuDo((m) => deleteRows(m.ids))">{{ rowMenu.ids.length > 1 ? `Delete ${rowMenu.ids.length} records…` : 'Delete record…' }}</button>
    </div>

    <div class="foot">
      <button class="ghost" :disabled="!allFields.length" @click="create()">+ add record</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { rectVp, toVp, vp } from '../uiScale';
import { computed, inject, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { SCOPE } from '../scope';
import type { Store } from '../store';
import { inHand, toggleHeld } from '../hand';
import { fieldsOf, hasCanvases, recordsOf, viewsOf, type FieldRow } from '../state';
import {
  applyView, quickSearch, ViewConfig, EMPTY_VIEW,
  orderFields, moveColumn, MIN_COL_W, MAX_COL_W,
} from '../../contract/views';
import { PRIMARY_TYPES } from '../../contract/labels';
import CellEditor from './CellEditor.vue';
import LinkPicker from './LinkPicker.vue';
import JunctionEditor from './JunctionEditor.vue';
import RecordPill from './RecordPill.vue';
import CellPills from './CellPills.vue';
import VerdictMark from './VerdictMark.vue';
import Popover from './Popover.vue';
import FieldForm from './FieldForm.vue';
import FieldSettings from './FieldSettings.vue';
import FilterLines from './FilterLines.vue';
import ColorRules from './ColorRules.vue';
import { legendOf, paintsOf, type ColorRule, type Paints } from '../../contract/colorRules';
import { useSchemaActions } from '../schemaActions';
import { useDerived } from '../derived';
import { ingestFromResolve, resolveOffered } from '../tools/resolveIngest';
import { ancestorsOf, canMakeColumns, defaultColumnField, defaultHideEmpty, groupRows, type GroupHeader, type GroupValue } from '../../contract/views';
import { ask, confirmDialog } from '../dialogs';
import { richTextToPlain } from '../../contract/richtext';
import { formatNumberField, shapeOf, summarise as summariseValue } from '../../contract/shapes';
import VideoLayoutStrip from './VideoLayoutStrip.vue';
import { addLink as addLinkVia, addLinkThrough, removeLinkThrough } from '../links';
import { leadsTo } from '../../contract/backlinks';
import { SYSTEM_FIELD_TYPES, formatCreated } from '../../contract/systemFields';
import KanbanView from './KanbanView.vue';   // (`summarise` here is the VIEW's summary)
import { beginRecordDrag } from '../recordDrag';
import { duplicateRecords } from '../duplicate';
import { clipFromPaste, clipOf, copyCell, describePaste, pasteCell, pasteCells, uncopyable } from '../cellClipboard';
import { notice } from '../desktop';
import { noteFields, openNote } from '../noteLinks';
import { otherEnd } from '../../contract/junction';
import { pairSlot } from '../textWidth';

const props = defineProps<{
  store: Store; tableId: string;
  /** The record open in the tray, or '' — its row (or board card) is marked. */
  openRecordId?: string;
  /** The row a FILE is being dragged over (App.vue, from the shell's drag stream), or '' — it gets the drop ring. */
  dropTargetId?: string;
  /** Width, in px, of the pinned cards floating over the right edge: scroll room so nothing stays under them. */
  padRight?: number;
}>();
const emit = defineEmits<{ 'open-record': [recordId: string]; 'open-board': [recordId: string]; 'open-report': [recordId: string]; 'open-calendar': [recordId: string] }>();
const store = props.store;

/* ── schema, in place ─────────────────────────────────────────────────────

   Column headers carry a ⚙ menu (FieldSettings) and the header row ends in a "+"
   (FieldForm). Both are the components the schema tab is made of, over the same
   schemaActions — this file adds no schema logic of its own. */
const schema = useSchemaActions(store);
/** Which header popover is open: a field id, '+', or ''. */
const menuFor = ref('');
const headerEls = reactive(new Map<string, HTMLElement>());
function setHeaderEl(id: string, el: unknown) {
  if (el instanceof HTMLElement) headerEls.set(id, el); else headerEls.delete(id);
}

const val = (e: Event) => (e.target as HTMLInputElement | HTMLSelectElement).value;
const fmtN = (n: number) => n.toLocaleString();

/* ── table, fields, views ─────────────────────────────────────────────────*/

const allFields = computed(() => fieldsOf(store.state, props.tableId));
const isBoards = computed(() => store.state.tables.get(props.tableId)?.kind === 'canvas');
/** An ordinary table whose records each have a canvas (sql/022): deleting a row takes its canvas too. */
const rowsHaveCanvases = computed(() => !isBoards.value && hasCanvases(store.state.tables.get(props.tableId)));
const isReports = computed(() => store.state.tables.get(props.tableId)?.kind === 'report');
const isCalendars = computed(() => store.state.tables.get(props.tableId)?.kind === 'calendar');
const isJunction = computed(() => store.state.tables.get(props.tableId)?.kind === 'junction');
const fieldById = computed(() => new Map(allFields.value.map((f) => [f.id, f])));
const views = computed(() => viewsOf(store.state, props.tableId));
const load = computed(() => store.tableLoads.get(props.tableId));

const activeId = ref('');
/** The active view, or none — a peer may delete the one you are looking at. */
/** The built-in Grid's saved row, once it has one (created on the first sort/filter/hide). */
const builtin = computed(() => views.value.find((v) => v.id === props.tableId));
const isBuiltin = (v: { id: string } | undefined) => !v || v.id === props.tableId;
const otherViews = computed(() => views.value.filter((v) => v.id !== props.tableId));
// The active view; `undefined` = the built-in Grid before it has a saved row. It used
// to fall back to the first SAVED view, so making a board on a table with no saved
// grid left you no way back to the plain table.
const active = computed(() => views.value.find((v) => v.id === activeId.value) ?? builtin.value);

/**
 * Parsed, not cast. A config written before this contract existed (or by SQL)
 * may not match it; falling back to "show everything" is better than a grid
 * that throws on render. New writes cannot be malformed — the server checks.
 */
const config = computed<ViewConfig>(() => {
  const parsed = ViewConfig.safeParse(active.value?.config ?? {});
  return parsed.success ? parsed.data : EMPTY_VIEW;
});

const viewName = computed(() => (isBuiltin(active.value) ? 'Grid' : active.value!.name));
const viewMenu = ref<HTMLDetailsElement>();
function pickView(id: string) { activeId.value = id; if (viewMenu.value) viewMenu.value.open = false; }
/** "2 filters · sorted · 3 hidden" — enough to tell two views apart in the list. */
function summarise(raw: unknown): string {
  const p = ViewConfig.safeParse(raw ?? {});
  if (!p.success) return '';
  const c = p.data, bits: string[] = [];
  if (c.filters.length) bits.push(`${c.filters.length} filter${c.filters.length === 1 ? '' : 's'}`);
  if (c.sort.length) bits.push('sorted');
  if (c.kanban) bits.push('board');
  if (c.groupBy?.length) bits.push('grouped');
  if (c.rules?.length) bits.push('coloured');
  if (c.hidden.length) bits.push(`${c.hidden.length} hidden`);
  return bits.join(' · ') || 'everything, unsorted';
}

/* ── columns: order, widths, pinning ──────────────────────────────────────
   contract/views.ts `orderFields` / `moveColumn`. `columns` is EVERY field in this
   view's order (hidden ones keep their place); `shown` drops the hidden ones —
   except the primary, which a view may not hide (a config written before that rule
   is simply overridden). */
const primaryId = computed(() => allFields.value.find((f) => PRIMARY_TYPES.has(f.type))?.id);
const columns = computed(() => orderFields(allFields.value, config.value.order, primaryId.value));
const isShown = (id: string) => id === primaryId.value || !config.value.hidden.includes(id);
const shown = computed(() => columns.value.filter((f) => isShown(f.id)));
const hiddenCount = computed(() => allFields.value.length - shown.value.length);

/** Move a column to index `to` among `columns`, saved to the view. The primary stays put. */
function moveTo(fieldId: string, to: number) {
  const next = moveColumn(columns.value, fieldId, to, primaryId.value);
  if (next.join() !== columns.value.map((c) => c.id).join()) save({ order: next });
}

/**
 * This view has an arrangement of its own (a column was moved in it, ever) — so there
 * is something to reset. Not "the columns look different from the table's order right
 * now": a view whose order happens to match today still would not follow a reorder
 * made in Table settings tomorrow, and that is exactly when the reset is wanted.
 */
const hasOwnOrder = computed(() => config.value.order !== undefined);
/**
 * Drop the view's `order` altogether rather than save the table's order INTO it: with
 * no order of its own the view follows Table settings from here on, so reordering the
 * fields there later moves these columns too. One undo step, like a column move.
 */
function resetOrder() {
  if (hasOwnOrder.value) save({ order: undefined });
}

/** A width being dragged right now — shown at once, saved on release. A width is the
 *  COLUMN's: th and td are border-box, so the number saved is the number measured
 *  (the first drag used to grow the column by its padding — a visible jump). */
const liveWidths = reactive(new Map<string, number>());
const colWidth = (id: string): number | undefined => liveWidths.get(id) ?? config.value.widths?.[id];
const colStyle = (id: string) => { const w = colWidth(id); return w === undefined ? undefined : { width: w + 'px', minWidth: w + 'px', maxWidth: w + 'px' }; };
/** Saved WITHOUT an undo step — see the header comment. `undefined` returns the column to auto width. */
function setWidth(id: string, w: number | undefined) {
  liveWidths.delete(id);
  const widths = { ...(config.value.widths ?? {}) };
  if (w === undefined) delete widths[id]; else widths[id] = Math.round(Math.max(MIN_COL_W, Math.min(MAX_COL_W, w)));
  if ((widths[id] ?? null) === (config.value.widths?.[id] ?? null)) return;
  save({ widths }, { undoable: false });
}
function onResizeDown(id: string, e: PointerEvent) {
  if (e.button !== 0) return;
  const th = (e.currentTarget as HTMLElement).closest('th');
  const startW = th ? vp(th.getBoundingClientRect().width) : (colWidth(id) ?? 160);
  const startX = e.clientX;
  const onMove = (ev: PointerEvent) => { liveWidths.set(id, Math.max(MIN_COL_W, Math.min(MAX_COL_W, startW + vp(ev.clientX - startX)))); };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp);
    const w = liveWidths.get(id);
    if (w !== undefined) setWidth(id, w);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

/* Reordering by DRAGGING A HEADER. A header is also the sort button, so the press
   only becomes a drag once the pointer has moved a few px; a plain click still
   sorts. The drop target is the header under the pointer (`pointermove` on the
   window reports it as `target`), and which side of it from where in it the pointer
   is. The primary cannot be picked up, and nothing lands before it. */
const drag = ref<{ id: string; over: string; side: 'before' | 'after'; moved: boolean } | null>(null);
function onHeaderDown(f: FieldRow, e: PointerEvent) {
  if (e.button !== 0 || f.id === primaryId.value) return;
  const startX = e.clientX, startY = e.clientY;
  let started = false;
  const onMove = (ev: PointerEvent) => {
    if (!started) {
      if (Math.abs(ev.clientX - startX) < 4 && Math.abs(ev.clientY - startY) < 4) return;
      started = true;
      drag.value = { id: f.id, over: f.id, side: 'after', moved: true };
    }
    const th = (ev.target as Element | null)?.closest?.('th[data-field]') as HTMLElement | null;
    const over = th?.dataset.field;
    if (!over || over === f.id || !drag.value) return;
    const r = th!.getBoundingClientRect();
    const side = over === primaryId.value ? 'after' : ev.clientX < r.left + r.width / 2 ? 'before' : 'after';
    drag.value = { ...drag.value, over, side };
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp);
    const d = drag.value;
    drag.value = null;
    if (!d) return;
    if (d.over === d.id) return;
    const ids = columns.value.map((c) => c.id);
    const from = ids.indexOf(d.id);
    let to = ids.indexOf(d.over) + (d.side === 'after' ? 1 : 0);
    if (from < to) to--;                        // its own slot closes when it is lifted out
    moveTo(d.id, to);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}
const sortable = computed(() => allFields.value);

/** Write the config. The built-in Grid's row is created the first time it is needed. */
function save(patch: Partial<ViewConfig>, options: { undoable?: boolean } = {}) {
  const next = { ...config.value, ...patch };
  // A key patched to `undefined` is REMOVED ("reset column order" drops `order`), not
  // kept as a key holding undefined — the config that is saved is the one that is sent.
  for (const k of Object.keys(next) as Array<keyof ViewConfig>) if (next[k] === undefined) delete next[k];
  if (active.value) {
    store.mutate({ type: 'view.update', id: active.value.id, config: next }, options);
  } else {
    store.mutate({ type: 'view.create', id: props.tableId, tableId: props.tableId, name: 'Grid', config: next }, options);
    store.mutate({ type: 'view.update', id: props.tableId, position: -1 }, options);     // first, always
    activeId.value = props.tableId;
  }
}

async function newView(kind: 'grid' | 'kanban' = 'grid') {
  const name = await ask({ title: kind === 'kanban' ? 'New board' : 'New view', label: 'Name', initial: kind === 'kanban' ? 'Board' : `View ${views.value.length + 1}` });
  if (!name) return;
  const id = crypto.randomUUID();
  if (kind === 'kanban') {
    const f = defaultColumnField(allFields.value);
    if (!f) return;
    store.mutate({ type: 'view.create', id, tableId: props.tableId, name, config: { ...config.value, groupBy: [], kanban: { fieldId: f.id } } });
    store.mutate({ type: 'view.update', id, position: views.value.length });
    activeId.value = id;
    if (viewMenu.value) viewMenu.value.open = false;
    return;
  }
  // Starts from the current config: "this, but also filtered by X" is the
  // usual reason to want a second view. (Both mutations AFTER the await, so
  // they are one undo step — see client/dialogs.ts.)
  // Starts from the current view's filters, sort and hidden fields — but a GRID, even
  // when made from a board (the `kanban` key is what makes a view a board).
  const { kanban: _board, ...base } = config.value;
  void _board;
  store.mutate({ type: 'view.create', id, tableId: props.tableId, name, config: base });
  store.mutate({ type: 'view.update', id, position: views.value.length });
  activeId.value = id;
  if (viewMenu.value) viewMenu.value.open = false;
}
async function renameView(id: string, current: string) {
  const name = await ask({ title: 'Rename view', label: 'Name', initial: current, okText: 'Rename' });
  if (name && name !== current) store.mutate({ type: 'view.update', id, name });
}
async function duplicateView(id: string, name: string) {
  const src = views.value.find((v) => v.id === id);
  const copy = await ask({ title: 'Duplicate view', label: 'Name', initial: `${name} copy`, okText: 'Duplicate' });
  if (!src || !copy) return;
  const parsed = ViewConfig.safeParse(src.config ?? {});
  const newId = crypto.randomUUID();
  store.mutate({ type: 'view.create', id: newId, tableId: props.tableId, name: copy, config: parsed.success ? parsed.data : { ...EMPTY_VIEW } });
  store.mutate({ type: 'view.update', id: newId, position: views.value.length });
  activeId.value = newId;
}
async function deleteView(id: string, name: string) {
  if (await confirmDialog({ title: `Delete the view “${name}”?`, body: 'Records are not affected, and it can be restored from History.', danger: true, okText: 'Delete view' })) {
    store.mutate({ type: 'view.delete', id });
  }
}

/* ── sort ─────────────────────────────────────────────────────────────────*/

function addSort() {
  const used = new Set(config.value.sort.map((s) => s.fieldId));
  const f = sortable.value.find((x) => !used.has(x.id)) ?? sortable.value[0];
  save({ sort: [...config.value.sort, { fieldId: f.id, dir: 'asc' }] });
}
function patchSort(i: number, p: Partial<ViewConfig['sort'][number]>) {
  save({ sort: config.value.sort.map((s, j) => (j === i ? { ...s, ...p } : s)) });
}
/** The header's ⇅: none → asc → desc → none. Shift keeps the other sorts. */
function headerSort(f: FieldRow, e: MouseEvent) {
  const cur = config.value.sort.find((s) => s.fieldId === f.id);
  const rest = e.shiftKey ? config.value.sort.filter((s) => s.fieldId !== f.id) : [];
  const next = !cur ? [{ fieldId: f.id, dir: 'asc' as const }]
    : cur.dir === 'asc' ? [{ fieldId: f.id, dir: 'desc' as const }] : [];
  save({ sort: [...rest, ...next] });
}
function sortMark(fieldId: string) {
  const i = config.value.sort.findIndex((s) => s.fieldId === fieldId);
  if (i === -1) return '';
  return (config.value.sort[i].dir === 'asc' ? '▲' : '▼') + (config.value.sort.length > 1 ? i + 1 : '');
}

/* ── colour rules (contract/colorRules.ts): evaluated over every matched row ──────
   Over `matched`, not every record: a row the view filters out is never seen. One
   pass per change, like applyView; the result is read per row and per cell. */
const rules = computed(() => config.value.rules ?? []);
const legend = computed(() => legendOf(rules.value));
const paints = computed(() => {
  const out = new Map<string, Paints>();
  if (!rules.value.length) return out;
  const byId = new Map(allFields.value.map((f) => [f.id, f]));
  for (const r of matched.value) { const p = paintsOf(r, rules.value, byId, linkLabels, derived.idsOf); if (p) out.set(r.id, p); }
  return out;
});

/* ── filter: the lines themselves are FilterLines.vue (shared with canvas stacks) ──*/

function toggleHidden(fieldId: string) {
  if (fieldId === primaryId.value) return;      // never hidden — see the header comment
  const h = config.value.hidden;
  save({ hidden: h.includes(fieldId) ? h.filter((x) => x !== fieldId) : [...h, fieldId] });
}

/* ── links, lookups, backlinks ────────────────────────────────────────────
   All from client/derived.ts — one link index and one label rule for the grid,
   the canvas and the record panel. */

const derived = useDerived(store);
const linksFrom = derived.linksFrom;
const labelFor = derived.labelOfId;
const lookupOf = derived.lookupOf;

/** What applyView/quickSearch see for fields with nothing in record.data. */
function linkLabels(recordId: string, fieldId: string): string[] {
  const f = fieldById.value.get(fieldId);
  return f ? derived.textOf(recordId, f).texts : [];
}

// Lookups and backlinks read records of OTHER tables, which therefore have to
// be walked too — otherwise the column is blank until something else happens to
// load them. `loadTable` is a no-op for a table already loaded or loading.
watch(() => derived.tablesNeededBy(allFields.value).join(), (joined) => {
  for (const t of joined.split(',').filter(Boolean)) void store.loadTable(t);
}, { immediate: true });

const targetOf = (f: FieldRow) => f.options?.target_table_id as string | undefined;
/** The table a backlink's records come from — its source link's table (anywhere in the schema). */
const backTarget = (f: FieldRow) => leadsTo(f, (id) => store.state.fields.get(id)) ?? undefined;

/* ── junction columns (contract/junction.ts) ──────────────────────────────
   A backlink that mirrors a junction's endpoint is writable: its editor is the
   JunctionEditor, mounted for the selected cell like the link picker is. */
const junctionOf = (f: FieldRow) => derived.junctionOfBacklink(f);
/** A junction column's pairs for one record: the pair row, its pill text and status, and the record at its OTHER end (what the pill names, and opens). */
const pairsOf = (recordId: string, f: FieldRow) => {
  const side = junctionOf(f)!.side;
  return (derived.backlinkOf(recordId, f) ?? []).map((row) => {
    const c = derived.junctionChip(row, side);
    return { row, text: c.text, status: c.status, other: c.other, name: c.other ? derived.plainLabelOfId(c.other) : c.text };
  });
};
const junctionName = (f: FieldRow) => { const j = junctionOf(f); const t = j ? store.state.tables.get(j.table) : undefined; return t?.singular_name || t?.name || 'pair'; };
/** The existing row being edited, or undefined when adding a pair. */
const junctionRow = ref<string>();
function editJunction(rec: string, f: FieldRow, row?: string) {
  select(rec, f.id);
  junctionRow.value = row;
  editing.value = true;
  void nextTick(() => { anchorEl.value = scroller.value?.querySelector<HTMLElement>('td.sel') ?? null; });
}
function deleteJunctionRow(row: string) { store.mutate({ type: 'record.delete', id: row }); }
const addLink = (f: FieldRow, fromRecord: string, toRecord: string) => addLinkVia(store, f.id, fromRecord, toRecord);
function removeLink(fieldId: string, fromRecord: string, toRecord: string) {
  store.mutate({ type: 'link.remove', fieldId, fromRecord, toRecord });
}

/* ── rows ─────────────────────────────────────────────────────────────────*/

const search = ref('');
/** Rows created here since the last view/table switch; exempt from the filter. */
const fresh = reactive(new Set<string>());

/* ── scope ────────────────────────────────────────────────────────────────
   client/scope.ts, injected. The scope filter sits UNDER the view's own filter:
   views stay scope-free, so one "QC failures" view works in every project. */
const scopeApi = inject(SCOPE, null);
const scopeFilter = computed(() => scopeApi?.filterFor(props.tableId) ?? null);
const scopeInfo = computed(() => scopeApi?.describe(props.tableId) ?? { scoped: false, note: '' });

const everything = computed(() => recordsOf(store.state, props.tableId));
const all = computed(() => {
  const f = scopeFilter.value;
  // Rows made here a moment ago stay visible even if a peer-less race means their
  // membership link has not landed in the index yet (same tick in practice).
  return f ? everything.value.filter((r) => f(r) || fresh.has(r.id)) : everything.value;
});
const total = computed(() => all.value.length);

/** Every record the view and the scope let through — BEFORE the quick search. A board
    takes its text/number stacks from this, so a search narrows the cards and never
    the set of stacks it can drop into. */
const viewedRecs = computed(() => {
  let viewed = applyView(all.value, allFields.value, config.value, linkLabels, derived.idsOf);
  // Just-created rows are exempt from the view's FILTER (a blank row matches
  // nothing, and would vanish before you could type in it)…
  if (fresh.size) {
    const have = new Set(viewed.map((r) => r.id));
    const pinned = all.value.filter((r) => fresh.has(r.id) && !have.has(r.id));
    if (pinned.length) viewed = [...viewed, ...pinned];
  }
  return viewed;
});
/** Every record the view, the search and the scope let through — before grouping. */
const matched = computed(() => {
  // …but NOT from the search box. Search is an explicit "find this"; a row that
  // does not match has no business in the results just because it is new. This
  // ordering was wrong at first and hidden by another bug: the first header click
  // used to clear `fresh` by accident.
  return quickSearch(viewedRecs.value, shown.value, search.value, linkLabels);
});

/* CellEditor has already validated against contract/values.ts by the time
   these fire, so they only translate the event into a mutation. */
function setValue(id: string, key: string, value: unknown) {
  store.mutate({ type: 'record.update', id, set: { [key]: value }, unset: [] });
}
function unsetValue(id: string, key: string) {
  store.mutate({ type: 'record.update', id, set: {}, unset: [key] });
}
function remove(id: string) { store.mutate({ type: 'record.delete', id }); }

/* ── a row's menu (right-click) ───────────────────────────────────────────
   `ids` is what Duplicate and Delete act on: every selected row when the row under
   the pointer is one of several selected, otherwise just that row. `id` is the row
   under the pointer — what Open opens. */
interface RowMenu { x: number; y: number; id: string; ids: string[] }
const rowMenu = ref<RowMenu | null>(null);
const rowMenuEl = ref<HTMLElement>();
function onRowMenu(id: string, e: MouseEvent) {
  // In a cell that is being edited the right-click belongs to the editor (its text
  // box, the link picker): leave the browser's own menu alone there.
  if ((e.target as Element | null)?.closest?.('td.editing')) return;
  e.preventDefault();
  const ids = rowSel.has(id) && rowSel.size > 1 ? rows.value.filter((r) => rowSel.has(r.id)).map((r) => r.id) : [id];
  rowMenu.value = { x: vp(e.clientX), y: vp(e.clientY), id, ids };   // fixed, in the page's pixels (uiScale.ts)
  // Opened near the window's bottom or right edge, it moves back inside. (Measured
  // once it exists; without layout — the headless suites — nothing is measured.)
  void nextTick(() => {
    const el = rowMenuEl.value, m = rowMenu.value;
    if (!el || !m) return;
    const r = rectVp(el.getBoundingClientRect());
    if (!r.width) return;
    const x = Math.max(4, Math.min(m.x, vp(window.innerWidth) - r.width - 4));
    const y = Math.max(4, Math.min(m.y, vp(window.innerHeight) - r.height - 4));
    if (x !== m.x || y !== m.y) rowMenu.value = { ...m, x, y };
  });
}
/** Close the menu, THEN act — handing the action the menu as it was (as the canvas's `menuDo` does, and for its reason). */
/** Into the hand (client/hand.ts), or — when all of them are there — out of it. */
function toggleHand(ids: string[]) {
  const allIn = ids.length > 0 && ids.every((id) => inHand(id));
  for (const id of ids) if (allIn || !inHand(id)) toggleHeld(id, props.tableId);
}
function rowMenuDo(fn: (m: RowMenu) => void) {
  const m = rowMenu.value;
  rowMenu.value = null;
  if (m) fn(m);
}
/**
 * Delete from the menu: asked first, unlike the row's own × — a menu item sits a few
 * pixels from "Duplicate", and several rows can go at once. Everything after the
 * question is one synchronous run, so it is one Ctrl+Z however many rows it was.
 */
async function deleteRows(ids: string[]) {
  const live = ids.filter((id) => store.state.records.has(id));
  if (!live.length) return;
  const one = live.length === 1;
  const what = isBoards.value ? 'board' : 'record';
  if (!await confirmDialog({
    title: one ? `Delete “${labelFor(live[0]!) || 'this record'}” everywhere?` : `Delete ${live.length} ${what}s everywhere?`,
    body: `${isBoards.value ? `${one ? 'The board goes' : 'The boards go'}, with everything placed on ${one ? 'it' : 'them'} (the records themselves stay). ` : `Not just from this table: ${one ? 'it disappears' : 'they disappear'} from every canvas too. ${rowsHaveCanvases.value ? `${one ? 'Its own canvas goes' : 'Their own canvases go'} with ${one ? 'it' : 'them'} (the records placed there stay). ` : ''}`}It can be undone (Ctrl+Z), and restored from History.`,
    danger: true, okText: one ? `Delete ${what}` : `Delete ${live.length} ${what}s`,
  })) return;
  for (const id of live) if (store.state.records.has(id)) store.mutate({ type: 'record.delete', id });
}

/** Ctrl+C / Ctrl+V on the selected CELL — the browser's copy/paste events on the scroller (cellClipboard.ts). */
function onCopy(e: ClipboardEvent) {
  if (editing.value || !sel.value) return;
  const f = fieldById.value.get(sel.value.field);
  if (!f) return;
  // A range copies its ANCHOR cell only (a many-cell copy is for later — decided Sept 30).
  const lookupText = f.type === 'lookup' ? (lookupOf(sel.value.rec, f) ?? []).join(', ') : undefined;
  if (!copyCell(e, clipOf(store, sel.value.rec, f, labelFor, lookupText))) notice(`${f.name} cannot be copied: ${uncopyable(store, f) ?? 'nothing there'}`, 'warn');
}
/** Ctrl+V: into the selected cell — or into EVERY cell of the range, one batch, one Ctrl+Z. */
function onPaste(e: ClipboardEvent) {
  if (editing.value || !sel.value) return;
  const f = fieldById.value.get(sel.value.field);
  const clip = clipFromPaste(e);
  if (!f || !clip) return;
  e.preventDefault();
  const cells = rangeCells.value;
  if (cells.length > 1) { notice(describePaste(pasteCells(store, cells, clip)), 'info'); return; }
  const err = pasteCell(store, sel.value.rec, f, clip);
  if (err) notice(`Not pasted: ${err}`, 'warn');
}

/**
 * Duplicate rows (duplicate.ts) and JUMP to the first copy: it lands wherever the
 * view's sort puts it, so the selection and the scroll follow it there.
 */
function duplicateRows(ids: string[]) {
  const made = duplicateRecords(store, ids);
  if (!made.length) { notice('Nothing to duplicate here', 'warn'); return; }
  void nextTick(() => {
    const ri = rowIndex.value.get(made[0]!);
    const col = sel.value?.field ?? shown.value[0]?.id;
    if (ri !== undefined && col) { select(made[0]!, col); reveal(ri, col); }   // select() clears the row selection…
    for (const id of made) rowSel.add(id);                                 // …so the copies are marked after
  });
}

async function create(context: { data?: Record<string, unknown>; links?: Array<{ fieldId: string; toRecord: string }> } = {}) {
  const id = crypto.randomUUID();
  fresh.add(id);
  // Through client/scope.ts: the new row inherits its CONTEXT — the scoped project,
  // and the group it was added under — in the same step (one Ctrl+Z).
  if (scopeApi) scopeApi.createRecord(props.tableId, {}, id, context);
  else {
    store.mutate({ type: 'record.create', id, tableId: props.tableId, data: { ...context.data } });
    for (const l of context.links ?? []) store.mutate({ type: 'link.add', id: crypto.randomUUID(), fieldId: l.fieldId, fromRecord: id, toRecord: l.toRecord });
  }
  await nextTick();
  // Wherever the sort put it (blank rows sort last; pinned rows are appended),
  // go there and start typing — adding a row is almost always followed by
  // filling it in.
  const i = rows.value.findIndex((r) => r.id === id);
  const firstField = shown.value.find((f) => TYPEABLE.has(f.type) && f.type !== 'link' && f.type !== 'backlink') ?? shown.value[0];
  if (i === -1 || !firstField) return;
  reveal(i, firstField.id);
  await nextTick();
  startEdit(id, firstField);
}

/** The table's OWN fields — without Created / Created by, which every table has. */
const ownFields = computed(() => allFields.value.filter((f) => !SYSTEM_FIELD_TYPES.has(f.type)));

/* ── comparison verdicts per cell (derived; cached per render pass) ── */
// Computed over the VISIBLE rows only, so it re-runs when a value or link changes and
// costs nothing for rows that are scrolled away.
const rowVerdicts = computed(() => new Map(windowed.value.flatMap((it) => (it.kind === 'row' ? [[it.record.id, derived.fieldVerdicts(it.record.id)] as const] : []))));
const verdictOf = (recordId: string, fieldId: string) => rowVerdicts.value.get(recordId)?.get(fieldId);

/* ── a board ───────────────────────────────────────────────────────────────
   contract/views.ts `kanban`. The grid's toolbar stays (filter, sort, fields); the
   body is KanbanView. */
const kanbanable = computed(() => allFields.value.filter(canMakeColumns));
// A board whose field can no longer make columns (its "single" tick removed) falls back to the grid.
const kanban = computed(() => (config.value.kanban && kanbanable.value.some((f) => f.id === config.value.kanban!.fieldId) ? config.value.kanban : undefined));
const kanbanField = computed(() => (kanban.value ? store.state.fields.get(kanban.value.fieldId) : undefined));
const kanbanHideEmpty = computed(() => kanban.value?.hideEmpty ?? (kanbanField.value ? defaultHideEmpty(kanbanField.value) : false));
const primaryField = computed(() => shown.value.find((f) => f.id === primaryId.value) ?? shown.value[0]);
/** "+" in a column: a record that starts out IN that column. */
function createInColumn(v: GroupValue) {
  const f = kanbanField.value;
  if (!f) return;
  if (v.kind === 'value') void create({ data: { [f.key]: v.value } });
  else if (v.kind === 'links') void create({ links: v.ids.map((to) => ({ fieldId: f.id, toRecord: to })) });
  else void create();
}

/* ── grouping ──────────────────────────────────────────────────────────────
   contract/views.ts does the grouping (`groupRows`); this draws it. `items` is what
   the window renders — headers and rows interleaved, all the same height. `rows` is
   the RECORDS in the order they appear, which is what the keyboard, row selection
   and drag-out walk through: headers are simply not in it, so arrow keys step over
   them, and collapsed groups' rows are not reachable until expanded. */
const groupBy = computed(() => (config.value.groupBy ?? []).filter((id) => allFields.value.some((f) => f.id === id)));
const NOT_GROUPABLE = new Set(['long_text', 'attachment', 'structured']);
const groupable = computed(() => allFields.value.filter((f) => !NOT_GROUPABLE.has(f.type)));
const fieldName = (id: string) => store.state.fields.get(id)?.name ?? '?';
/** Which groups are folded: this browser, this visit. Not part of the shared view. */
const collapsed = reactive(new Set<string>());
const toggleGroup = (path: string) => { if (collapsed.has(path)) collapsed.delete(path); else collapsed.add(path); };

const items = computed(() => groupRows(matched.value, allFields.value, groupBy.value, linkLabels,
  (recId, fieldId) => derived.idsOf(recId, fieldId), collapsed));   // idsOf, not linksFrom: a backlink's ids too
const rows = computed(() => items.value.flatMap((it) => (it.kind === 'row' ? [it.record] : [])));
const rowIndex = computed(() => new Map(rows.value.map((r, i) => [r.id, i])));
/**
 * A junction column's SLOT: the room its other end gets, the same in every row, so the
 * statuses beside it line up down the column — the widest first-pair name among the
 * rows of the view, as a pill (client/textWidth.ts). Over ALL the view's rows, not the
 * rendered window: a width that followed the window would shift as you scroll.
 */
const pairSlots = computed(() => {
  const m = new Map<string, number>();
  for (const f of shown.value) {
    const j = f.type === 'backlink' ? junctionOf(f) : null;
    if (!j) continue;
    const labels: string[] = [];
    for (const r of rows.value) {
      const row = derived.backlinkOf(r.id, f)?.[0];
      const other = row ? derived.junctionRow(row)?.[otherEnd(j.side)] : undefined;
      if (other) labels.push(derived.plainLabelOfId(other));
    }
    m.set(f.id, pairSlot(labels, 12));
  }
  return m;
});
/** BANDING: every second row is a shade lighter, so the eye can follow one across a wide
 *  table. Counted from each group header — the first row under a header is always the
 *  plain one — and by POSITION in the view, not by the DOM: the window renders a slice,
 *  and `:nth-child` over a slice would re-stripe the rows as you scroll. */
const banded = computed(() => {
  const s = new Set<string>(); let n = 0;
  for (const it of items.value) { if (it.kind === 'group') n = 0; else if (n++ % 2 === 1) s.add(it.record.id); }
  return s;
});
/** Where record `ri` is in `items` — what `reveal` scrolls to. */
const itemIndexOfRow = computed(() => { const m: number[] = []; items.value.forEach((it, i) => { if (it.kind === 'row') m.push(i); }); return m; });

const addingGroup = ref(false);
function chooseGroup(fieldId: string) {
  addingGroup.value = false;
  if (fieldId) setGroup(groupBy.value.length, fieldId);
}
function setGroup(level: number, fieldId: string) {
  const next = [...groupBy.value];
  if (fieldId) next[level] = fieldId; else next.splice(level, 1);
  collapsed.clear();                       // paths from the old grouping mean nothing now
  save({ groupBy: next });
}

/** What a record added under this header will start with — every level above it included. */
function contextOf(header: GroupHeader) {
  const data: Record<string, unknown> = {};
  const links: Array<{ fieldId: string; toRecord: string }> = [];
  for (const h of ancestorsOf(items.value, header.path)) {
    const f = store.state.fields.get(h.fieldId);
    if (!f) continue;
    if (h.value.kind === 'value') data[f.key] = h.value.value;
    else if (h.value.kind === 'links') for (const to of h.value.ids) links.push({ fieldId: f.id, toRecord: to });
  }
  return { data, links };
}
function addTitle(h: GroupHeader) {
  if (h.value.kind === 'derived') return `Add a record (“${fieldName(h.fieldId)}” is computed, so it cannot be set for you)`;
  return h.value.kind === 'empty' ? 'Add a record with this left empty' : `Add a record in “${h.label}”`;
}
function createIn(header: GroupHeader) {
  collapsed.delete(header.path);           // you are about to type in it
  void create(contextOf(header));
}

/* ── row selection, and dragging rows out ─────────────────────────────────

   Separate from the CELL selection below: a cell is where you type, a row is a
   record you can pick up. Kept as ids, like the cell selection, so it survives a
   re-sort. */

const rowSel = reactive(new Set<string>());
let rowAnchor = -1;

function onRowHandleDown(id: string, index: number, e: PointerEvent) {
  if (e.button !== 0) return;
  editing.value = false;
  sel.value = null;
  const wasSelected = rowSel.has(id);
  if (e.shiftKey && rowAnchor !== -1) {
    const [a, b] = [Math.min(rowAnchor, index), Math.max(rowAnchor, index)];
    if (!(e.ctrlKey || e.metaKey)) rowSel.clear();
    for (const r of rows.value.slice(a, b + 1)) rowSel.add(r.id);
  } else if (e.ctrlKey || e.metaKey) {
    if (wasSelected) rowSel.delete(id); else rowSel.add(id);
    rowAnchor = index;
  } else {
    // Pressing a row that is ALREADY part of a multi-selection must not collapse
    // it yet — this press may be the start of dragging all of them. It collapses
    // on release, if no drag happened (the onClick below).
    if (!wasSelected) { rowSel.clear(); rowSel.add(id); }
    rowAnchor = index;
  }
  scroller.value?.focus({ preventScroll: true });

  beginRecordDrag(
    // In GRID order, whatever order they were clicked in.
    () => rows.value.filter((r) => rowSel.has(r.id)),
    e,
    (recs) => (recs.length === 1 ? labelFor(recs[0].id) : `${recs.length} records`),
    () => { if (wasSelected && !e.shiftKey && !e.ctrlKey && !e.metaKey) { rowSel.clear(); rowSel.add(id); } },
  );
}

/* ── selection and editing ────────────────────────────────────────────────*/

const sel = ref<{ rec: string; field: string } | null>(null);
const editing = ref(false);
/** The character that started the edit, if it was started by typing. */
const seed = ref<string | undefined>();
/** The <td> being edited — the link picker positions itself from its rectangle. */
const anchorEl = ref<HTMLElement | null>(null);

const isSel = (rec: string, field: string) => sel.value?.rec === rec && sel.value.field === field;

/* ── a RANGE of cells (Oct 17) ─────────────────────────────────────────────
   `sel` is the anchor; `focus` the other corner, set by Shift+arrows or a
   Shift+click and cleared by any plain move. The range is the rectangle between
   them in VIEW order (rows as sorted and grouped, columns as shown). It exists for
   one thing so far: pasting one copied value into every cell of it (onPaste), and
   Delete clearing them. The cell selection stays a single cell underneath — what
   Enter edits, what Ctrl+C copies. */
const focus = ref<{ rec: string; field: string } | null>(null);
const rangeCells = computed((): Array<{ recordId: string; field: FieldRow }> => {
  const s = sel.value, f = focus.value;
  if (!s) return [];
  const cols = shown.value, rs = rows.value;
  const r0 = rs.findIndex((r) => r.id === s.rec), c0 = cols.findIndex((c) => c.id === s.field);
  if (r0 === -1 || c0 === -1) return [];
  const r1 = f ? rs.findIndex((r) => r.id === f.rec) : r0, c1 = f ? cols.findIndex((c) => c.id === f.field) : c0;
  if (r1 === -1 || c1 === -1) return [{ recordId: s.rec, field: fieldById.value.get(s.field)! }];
  const out: Array<{ recordId: string; field: FieldRow }> = [];
  for (let r = Math.min(r0, r1); r <= Math.max(r0, r1); r++) for (let c = Math.min(c0, c1); c <= Math.max(c0, c1); c++) out.push({ recordId: rs[r].id, field: cols[c] });
  return out;
});
const rangeKeys = computed(() => new Set(rangeCells.value.length > 1 ? rangeCells.value.map((x) => `${x.recordId}|${x.field.id}`) : []));
const inRange = (rec: string, field: string) => rangeKeys.value.has(`${rec}|${field}`);
/** Shift+arrow: the far corner moves; the anchor stays. */
function extend(dRow: number, dCol: number) {
  const s = sel.value; if (!s) return;
  const cols = shown.value, rs = rows.value;
  const from = focus.value ?? s;
  let ri = rs.findIndex((r) => r.id === from.rec), ci = cols.findIndex((c) => c.id === from.field);
  if (ri === -1 || ci === -1) return;
  ri = Math.min(rs.length - 1, Math.max(0, ri + dRow));
  ci = Math.min(cols.length - 1, Math.max(0, ci + dCol));
  focus.value = { rec: rs[ri].id, field: cols[ci].id };
  reveal(ri, cols[ci].id);
}
const display = (v: unknown) => (v === undefined || v === null ? '' : String(v));
/** First line of a note, as text. */
const notePreview = (v: unknown) => richTextToPlain(v).split('\n', 1)[0];
const attachSummary = (v: unknown) => { const n = Array.isArray(v) ? v.length : 0; return n ? `📎 ${n} file${n === 1 ? '' : 's'}` : ''; };
const asList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
/** Types with a text-like editor, where typing a character can start the edit. */
const TYPEABLE = new Set(['text', 'long_text', 'number', 'file_path', 'dimensions', 'link', 'backlink']);   // link, backlink: the character seeds the picker's search

function select(rec: string, field: string) {
  rowSel.clear();
  focus.value = null;
  sel.value = { rec, field };
}

function onCellDown(rec: string, f: FieldRow, e: MouseEvent) {
  // The LEFT button only. A right-click is a `mousedown` too, and it is the row menu's:
  // it must not move the cell selection (which also clears the row selection the menu
  // is about to act on), and on the already-selected cell it must not start an edit.
  if (e.button !== 0) return;
  if (isSel(rec, f.id) && editing.value) return;   // clicks inside the open editor are its own
  // Shift+click: the far corner of a range from the selected cell.
  if (e.shiftKey && sel.value && !editing.value) { e.preventDefault(); rowSel.clear(); focus.value = { rec, field: f.id }; scroller.value?.focus({ preventScroll: true }); return; }
  // A second click on the already-selected cell edits it — the mouse equivalent
  // of Enter, and what makes a link or select cell usable without the keyboard.
  const again = isSel(rec, f.id);
  editing.value = false;
  select(rec, f.id);
  if (again) { e.preventDefault(); startEdit(rec, f); return; }
  // Focus goes to the grid, not to whatever was clicked, so keys work at once.
  e.preventDefault();
  scroller.value?.focus({ preventScroll: true });
}

function startEdit(rec: string, f: FieldRow, withSeed?: string) {
  if (f.type === 'backlink' && junctionOf(f)) return editJunction(rec, f);   // add a pair
  if (f.type === 'backlink' && derived.backlinkOf(rec, f) === null) return;   // broken: nothing to write through
  if (f.type === 'lookup' || SYSTEM_FIELD_TYPES.has(f.type)) return;
  select(rec, f.id);
  // No room for these in a row: their editor is the record panel.
  if (f.type === 'rich_text' || f.type === 'attachment' || f.type === 'structured') { emit('open-record', rec); return; }
  if (f.type === 'checkbox') return toggleBox(rec, f);
  seed.value = withSeed;
  editing.value = true;
  // After the DOM catches up: `select` above may have just MOVED the ring, and
  // until Vue re-renders, td.sel is still the previous cell.
  void nextTick(() => { anchorEl.value = scroller.value?.querySelector<HTMLElement>('td.sel') ?? null; });
}

/** The editor is done (or cancelled). Move as asked, and take the keyboard back. */
function stopEdit(exit: 'down' | 'right' | 'left' | 'none') {
  if (!editing.value) return;
  editing.value = false;
  seed.value = undefined;
  if (exit === 'down') move(1, 0);
  else if (exit === 'right') move(0, 1, true);
  else if (exit === 'left') move(0, -1, true);
  void nextTick(() => scroller.value?.focus({ preventScroll: true }));
}

/** A click on the box itself. The click moved focus INTO the checkbox, and the
 *  grid only listens to keys aimed at itself — so hand focus back, or the arrow
 *  keys go dead after every tick until you click somewhere else. */
function onBoxClick(rec: string, f: FieldRow) {
  editing.value = false;
  toggleBox(rec, f);
  scroller.value?.focus({ preventScroll: true });
}

function toggleBox(rec: string, f: FieldRow) {
  const r = store.state.records.get(rec);
  // Unticking stores `false`; it does not unset. "Explicitly no" and "never
  // answered" are different facts, and a QC checklist needs the distinction.
  setValue(rec, f.key, !(r?.data[f.key] === true));
}

/**
 * Move the selection. `wrap` is Tab's behaviour: off the end of a row continues
 * on the next one, like a spreadsheet. Arrows stop at the edges. Moving down
 * from the last row does nothing — deliberately; see the header.
 */
function move(dRow: number, dCol: number, wrap = false) {
  const cols = shown.value;
  if (!sel.value || !cols.length || !rows.value.length) return;
  let ri = rows.value.findIndex((r) => r.id === sel.value!.rec);
  let ci = cols.findIndex((f) => f.id === sel.value!.field);
  if (ri === -1 || ci === -1) return;
  ci += dCol;
  if (wrap && ci >= cols.length && ri < rows.value.length - 1) { ci = 0; ri++; }
  else if (wrap && ci < 0 && ri > 0) { ci = cols.length - 1; ri--; }
  ri = Math.min(rows.value.length - 1, Math.max(0, ri + dRow));
  ci = Math.min(cols.length - 1, Math.max(0, ci));
  select(rows.value[ri].id, cols[ci].id);
  reveal(ri, cols[ci].id);
}

function onGridKey(e: KeyboardEvent) {
  if (editing.value || e.target !== scroller.value) return;   // the editor has the keys
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    // Every row IN THE VIEW — i.e. after sort, filter and search — so "filter to
    // what I want, Ctrl+A, drag" brings exactly that onto a canvas.
    e.preventDefault();
    rowSel.clear();
    for (const r of rows.value) rowSel.add(r.id);
    return;
  }
  if (e.key === 'Escape' && rowSel.size) { rowSel.clear(); return; }
  // Ctrl+D duplicates the selected rows (or the selected cell's row); Ctrl+C / Ctrl+V
  // copy and paste the selected CELL (cellClipboard.ts).
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
    const ids = rowSel.size ? rows.value.filter((r) => rowSel.has(r.id)).map((r) => r.id) : sel.value ? [sel.value.rec] : [];
    if (ids.length) { e.preventDefault(); duplicateRows(ids); }
    return;
  }
  // Ctrl+H: the selected rows (or the selected cell's row) into the hand — or out of it, when all are in. (A bare H types into the cell.)
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'h') {
    const ids = rowSel.size ? rows.value.filter((r) => rowSel.has(r.id)).map((r) => r.id) : sel.value ? [sel.value.rec] : [];
    if (ids.length) { e.preventDefault(); toggleHand(ids); }
    return;
  }
  const s = sel.value;
  if (!s) {
    // Nothing selected yet: any arrow picks the first cell, so the keyboard works
    // from a cold start without reaching for the mouse.
    if (e.key.startsWith('Arrow') && rows.value.length && shown.value.length) {
      e.preventDefault(); select(rows.value[0].id, shown.value[0].id); reveal(0, shown.value[0].id);
    }
    return;
  }
  const f = fieldById.value.get(s.field);
  if (!f) return;
  const go = (r: number, c: number, wrap = false) => { e.preventDefault(); if (e.shiftKey && !wrap) extend(r, c); else move(r, c, wrap); };
  switch (e.key) {
    case 'ArrowUp': return go(-1, 0);
    case 'ArrowDown': return go(1, 0);
    case 'ArrowLeft': return go(0, -1);
    case 'ArrowRight': return go(0, 1);
    case 'Tab': return go(0, e.shiftKey ? -1 : 1, true);
    case 'Enter': case 'F2': e.preventDefault(); return startEdit(s.rec, f);
    // Space ticks a checkbox; anywhere else it OPENS the record (Airtable's key).
    case ' ':
      e.preventDefault();
      if (f.type === 'checkbox') toggleBox(s.rec, f); else emit('open-record', s.rec);
      return;
    case 'Escape': if (focus.value) { focus.value = null; return; } sel.value = null; return;
    case 'Delete': case 'Backspace': {
      // Links are rows, not a value; "clear" there would mean deleting N links on
      // one keypress. Use the × on each chip.
      // …and one keypress must not wipe a whole document or a set of files.
      // A range clears every cell in it that a single Delete would — one Ctrl+Z.
      const KEEP = ['link', 'lookup', 'backlink', 'rich_text', 'attachment', 'structured', 'created_at', 'created_by'];
      const cells = rangeCells.value.length > 1 ? rangeCells.value : [{ recordId: s.rec, field: f }];
      const clearable = cells.filter((c) => !KEEP.includes(c.field.type) && store.state.records.get(c.recordId)?.data[c.field.key] !== undefined);
      if (cells.length === 1 && KEEP.includes(f.type)) return;
      e.preventDefault();
      for (const c of clearable) unsetValue(c.recordId, c.field.key);
      return;
    }
  }
  // A printable character starts an edit that REPLACES the value with it.
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && TYPEABLE.has(f.type)) {
    e.preventDefault();
    startEdit(s.rec, f, e.key);
  }
}

/* ── windowing ────────────────────────────────────────────────────────────*/

const ROW_H = 30;        // must match .cell height + borders in the CSS below
const OVERSCAN = 12;     // rows rendered beyond each edge, so fast scroll is not blank

const scroller = ref<HTMLElement>();
const scrollTop = ref(0);
const viewportH = ref(600);
function onScroll() {
  scrollTop.value = scroller.value?.scrollTop ?? 0;
  rowMenu.value = null;      // fixed to the window: the row it is about has just moved away from it
  // The link picker is position:fixed from its cell's rectangle, so scrolling
  // the grid under it would leave it floating over the wrong row. Close it.
  if (editing.value && fieldById.value.get(sel.value?.field ?? '')?.type === 'link') stopEdit('none');
}

/** A group header's height, by level: the outer band is the tallest. Must match the CSS (.group-row). */
const GROUP_H: readonly number[] = [30, 30];   // = ROW_H: every level the height of a row (Oct 30, the owner's call); size and colour tell them apart
const itemH = (it: { kind: string; level?: number }) => (it.kind === 'group' ? (GROUP_H[it.level ?? 0] ?? GROUP_H[GROUP_H.length - 1]) : ROW_H);
/** offsets[i] = the top of item i; offsets[n] = the whole height. Rows are ROW_H, headers GROUP_H. */
const offsets = computed(() => { const o = new Array<number>(items.value.length + 1); o[0] = 0; items.value.forEach((it, i) => { o[i + 1] = o[i] + itemH(it); }); return o; });
/** The last item whose top is at or above y (binary search over offsets). */
function itemAt(y: number): number {
  const o = offsets.value; let lo = 0, hi = o.length - 2;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (o[mid] <= y) lo = mid; else hi = mid - 1; }
  return lo;
}
const first = computed(() => (items.value.length ? Math.max(0, itemAt(scrollTop.value) - OVERSCAN) : 0));
const last = computed(() => (items.value.length ? Math.min(items.value.length, itemAt(scrollTop.value + viewportH.value) + 1 + OVERSCAN) : 0));
const windowed = computed(() => items.value.slice(first.value, last.value));
const padTop = computed(() => offsets.value[first.value] ?? 0);
const padBottom = computed(() => (offsets.value[items.value.length] ?? 0) - (offsets.value[last.value] ?? 0));

/**
 * Scroll row `i` — and, when a field is named, its COLUMN — into view. Done by
 * arithmetic, not scrollIntoView: the row may not be in the DOM (it is windowed),
 * and the sticky header covers the top 28px of the scroller, which scrollIntoView
 * knows nothing about.
 */
const HEADER_H = 29;
function reveal(ri: number, fieldId?: string) {
  const sc = scroller.value;
  if (!sc) return;
  if (fieldId) revealCol(fieldId);
  // `ri` counts RECORDS; the scroll position counts ITEMS (group headers take a row each).
  const i = itemIndexOfRow.value[ri] ?? ri;
  const top = offsets.value[i] ?? i * ROW_H, bottom = top + ROW_H;
  if (top < sc.scrollTop) sc.scrollTop = top;
  else if (bottom > sc.scrollTop + sc.clientHeight - HEADER_H) {
    sc.scrollTop = bottom - sc.clientHeight + HEADER_H;
  }
}

/**
 * Scroll a COLUMN into view — the keyboard walked onto a cell that is off to the
 * side, or half under an edge. Measured on the column's HEADER cell, which is always
 * in the DOM (the selected row may be windowed out), and against the PINNED columns:
 * `#` and the primary are sticky on the left and cover whatever is scrolled under
 * them, so "in view" starts at the primary's right edge, not the scroller's left —
 * the same reason the row reveal subtracts the sticky header. A pinned column is
 * always in view. A column wider than the room there is shows its left edge.
 */
function revealCol(fieldId: string) {
  const sc = scroller.value, th = headerEls.get(fieldId);
  if (!sc || !th || th.classList.contains('pin')) return;
  const box = sc.getBoundingClientRect(), cell = th.getBoundingClientRect();
  const pins = [...sc.querySelectorAll<HTMLElement>('thead th.pin')].map((p) => p.getBoundingClientRect().right);
  const from = Math.max(box.left, ...pins);                       // where unpinned columns start to show
  const to = box.left + toVp(sc.clientWidth);                     // clientWidth: not under the vertical scrollbar (page px → viewport px)
  // Rects are viewport pixels, scrollLeft the page's own: `vp` (uiScale.ts) between them.
  if (cell.left < from) sc.scrollLeft -= vp(from - cell.left);
  else if (cell.right > to) sc.scrollLeft += vp(Math.min(cell.right - to, cell.left - from));
}

/* The sort / filter / fields menus are <details>. A <details> only closes when its
   own <summary> is clicked, so they stayed open while you clicked around the grid.
   Any press OUTSIDE an open one closes it. */
function closeMenusOutside(e: Event) {
  for (const d of scrollerRoot.value?.querySelectorAll<HTMLDetailsElement>('details.menu[open]') ?? []) {
    if (!d.contains(e.target as Node)) d.open = false;
  }
  // The row menu too — any press outside it, with either button (a right-click on
  // another row closes this one here and opens the new one on `contextmenu`).
  if (rowMenu.value && !rowMenuEl.value?.contains(e.target as Node)) rowMenu.value = null;
}
/** Escape closes the row menu wherever the focus is — and nothing else hears that Escape. */
function closeRowMenuOnEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !rowMenu.value) return;
  rowMenu.value = null;
  e.stopPropagation(); e.preventDefault();
}
const closeRowMenu = () => { rowMenu.value = null; };
const scrollerRoot = ref<HTMLElement>();
onMounted(() => {
  document.addEventListener('mousedown', closeMenusOutside, true);
  document.addEventListener('keydown', closeRowMenuOnEscape, true);
  window.addEventListener('blur', closeRowMenu);
  window.addEventListener('resize', closeRowMenu);
});
onUnmounted(() => {
  document.removeEventListener('mousedown', closeMenusOutside, true);
  document.removeEventListener('keydown', closeRowMenuOnEscape, true);
  window.removeEventListener('blur', closeRowMenu);
  window.removeEventListener('resize', closeRowMenu);
});

let ro: ResizeObserver | undefined;
onMounted(() => {
  if (!scroller.value) return;
  ro = new ResizeObserver(() => { viewportH.value = scroller.value?.clientHeight ?? 600; });
  ro.observe(scroller.value);
});
onUnmounted(() => ro?.disconnect());

/* ── loading ──────────────────────────────────────────────────────────────

   Walk the table whenever it is not loaded — on mount, on switching table, and
   after a resync, which clears `tableLoads` precisely so this fires again. */
watch([() => props.tableId, load], ([id, l]) => {
  if (id && !l) void store.loadTable(id);
}, { immediate: true });

// A selection pointing at a record or field that is gone (deleted, filtered out,
// hidden) is dropped rather than left dangling on nothing.
watch(rows, (now) => {
  if (!rowSel.size) return;
  const alive = new Set(now.map((r) => r.id));
  for (const id of [...rowSel]) if (!alive.has(id)) rowSel.delete(id);
});

watch([rows, shown], () => {
  const s = sel.value;
  if (!s) return;
  if (!rows.value.some((r) => r.id === s.rec) || !shown.value.some((f) => f.id === s.field)) {
    sel.value = null; editing.value = false;
  }
});

// A menu about rows that are gone (deleted by a peer, filtered away) closes.
watch(rows, (now) => {
  const m = rowMenu.value;
  if (!m) return;
  const alive = new Set(now.map((r) => r.id));
  if (!alive.has(m.id) || m.ids.some((id) => !alive.has(id))) rowMenu.value = null;
});

// Switching VIEW resets the transient state. Keyed on the view actually shown,
// and ignoring undefined → id: that transition is the placeholder "Grid" tab
// becoming a real row on the first sort/filter/hide — same view as far as the
// person is concerned. Treating it as a switch dropped the selection and the
// just-added-rows exemption the first time anyone clicked a column header.
watch(() => active.value?.id, (_now, was) => {
  if (was === undefined) return;
  sel.value = null; editing.value = false; rowMenu.value = null;
  fresh.clear();
  if (scroller.value) scroller.value.scrollTop = 0;
});
watch(() => props.tableId, () => { activeId.value = ''; search.value = ''; });

/**
 * The record row under a CLIENT point — for a native file drop (client/desktop.ts):
 * the shell reports where the pointer is, and dropping ONTO a row updates that
 * record. Through the DOM (`elementsFromPoint`, which sees past the drop overlay),
 * since rows are laid out by the browser, not by us.
 */
function recordAtClient(clientX: number, clientY: number): { recordId: string; tableId: string } | null {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc?.elementsFromPoint) return null;
  for (const el of doc.elementsFromPoint(clientX, clientY)) {
    const row = (el as HTMLElement).closest?.('tr.row[data-record-id]') as HTMLElement | null;
    if (row?.dataset.recordId) return { recordId: row.dataset.recordId, tableId: props.tableId };
  }
  return null;
}
defineExpose({ recordAtClient });
</script>

<style scoped>
/* `display: contents`: the bar and the scroller (or the board) are items of App's
   stage grid (App.vue, `.stage`) — the bar at full width above the record tray. */
.gridview { display: contents; }
.bar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px;
  padding: 6px 12px; border-bottom: 1px solid var(--border-main);
}
/* A narrow window wraps the bar by whole controls; nothing in it breaks mid-text. */
.bar > .menu > summary, .bar .count, .bar .scope-note { white-space: nowrap; }

.menu { position: relative; }
.menu summary {
  list-style: none; cursor: pointer; color: var(--text-secondary);
  border: 1px solid var(--border-main); border-radius: 4px; padding: 2px 8px;
}
.menu summary::-webkit-details-marker { display: none; }
.menu summary.active { color: var(--accent); border-color: var(--accent); }
.kanban-hide-empty {
  font: inherit; cursor: pointer; color: var(--text-secondary); background: none; white-space: nowrap;
  border: 1px solid var(--border-main); border-radius: 4px; padding: 2px 8px;
}
.kanban-hide-empty.active { color: var(--accent); border-color: var(--accent); }
.pop {
  position: absolute; z-index: 20; top: calc(100% + 4px); left: 0; min-width: 320px;
  background: var(--controls-bg); border: 1px solid var(--border-main); border-radius: 6px;
  padding: 8px; display: flex; flex-direction: column; gap: 6px;
  box-shadow: var(--card-shadow-drag);
}
.line { display: flex; gap: 4px; align-items: center; }
.line.check { cursor: pointer; }
.line select, .line input:not([type='checkbox']), .search {
  background: var(--bg-app); border: 1px solid var(--border-main); color: inherit;
  border-radius: 4px; padding: 2px 6px; font: inherit; min-width: 0; flex: 1;
  color-scheme: dark;
}
.search { flex: 0 1 180px; min-width: 90px; }
.note { margin: 0; color: var(--text-muted); font-size: 11px; }
.x {
  background: none; border: none; color: var(--text-muted); cursor: pointer;
  font-size: 14px; line-height: 1; padding: 0 4px;
}
.x:hover { color: var(--danger); }
.spacer { flex: 1; }
.count { color: var(--text-muted); font-size: 11px; }
.count.warn { color: var(--warning); }

.scroller { overflow: auto; min-height: 0; }
.grid { border-collapse: separate; border-spacing: 0; min-width: 100%; }
.grid th, .grid td {
  border-right: 1px solid var(--border-main); border-bottom: 1px solid var(--border-main);
  padding: 0 8px; text-align: left; font-weight: 400;
}
/* The HEADER is not a row of data: its own, lighter shade, bolder text and a firmer
   line under it (the tokens are in App.vue). */
.grid th {
  position: sticky; top: 0; z-index: 10; background: var(--bg-head);
  color: var(--head-text); font-size: 11px; font-weight: 600; text-transform: uppercase;
  height: 28px; white-space: nowrap; user-select: none; border-bottom-color: var(--head-line);
}
.grid th.col { cursor: grab; box-sizing: border-box; }
.grid th.col:hover { color: var(--text-primary); }
.grid th.col.pin { cursor: default; }
.grid td.sized { box-sizing: border-box; }
.grid td.sized .cell { min-width: 0; max-width: none; }
.th-sort {
  background: none; border: none; color: var(--text-muted); cursor: pointer;
  font: inherit; font-size: 11px; padding: 0 2px; margin-left: 4px; visibility: hidden;
}
th:hover .th-sort, .th-sort.on { visibility: visible; }
.th-sort.on { color: var(--accent); }
.th-sort:hover { color: var(--accent); }
.star { color: var(--warning); margin-right: 2px; }
.th-menu, .th-add {
  background: none; border: none; color: var(--text-muted); cursor: pointer;
  font: inherit; padding: 0 2px; margin-left: 4px;
}
/* A GEAR, not a ▾: a small triangle beside the ▲/▼ sort mark read as part of the
   sort control. Slightly smaller than the text so it does not shout. */
.th-menu { visibility: hidden; font-size: 11px; }
th:hover .th-menu, .th-menu:focus { visibility: visible; }
.th-menu:hover, .th-add:hover { color: var(--accent); }
.th-add { font-size: 14px; color: var(--text-muted); }
.add-field { width: 1%; }
/* PINNED columns: `#` and the primary. The `#` column has a FIXED width, because it
   is the primary's `left` offset (NUM_W below and in .num). A pinned th is sticky in
   BOTH axes; the scrolled-past cells slide under it, so it needs an opaque background
   and to sit above the unpinned ones (and the header row above all rows). */
.grid th.pin, .grid td.pin { position: sticky; left: 0; z-index: 5; }
.grid th.pin { z-index: 12; }
.grid th.pin:not(.num), .grid td.pin:not(.num) { left: 52px; }
/* A ROW'S BACKGROUND, in two variables, so every cell of it — pinned or not — paints
   the same thing. `--row-bg` is the row's own shade: plain, or the band's on every
   second row. `--cell-bg` is that with the row's state tinted over it. The states are
   translucent and a pinned cell must be OPAQUE (the cells scrolled underneath would
   show through), so the tint is a flat gradient laid on the solid shade — for every
   cell, not only the pinned ones: two rules for one colour is how the pinned columns
   once hovered a different grey from the rest of their row. Later wins: a selected
   row stays selected under the pointer. */
.row { --row-bg: var(--bg-app); --cell-bg: var(--row-bg); }
.row.alt { --row-bg: var(--bg-band); }
.row.fresh { --cell-bg: linear-gradient(var(--accent-fresh), var(--accent-fresh)), var(--row-bg); }
.row:hover { --cell-bg: linear-gradient(var(--bg-surface-hover), var(--bg-surface-hover)), var(--row-bg); }
/* The record OPEN IN THE TRAY: a bar down the row's left edge, its number lit, and a
   faint tint — so the tray beside the grid can be matched to its row at a glance, and
   told from a SELECTED row (a stronger tint, no bar). Paint only: the bar is an inset
   shadow on the `#` cell, which is pinned, so it stays in view however far right the
   grid is scrolled. Under the pointer and when selected the bar stays. */
.row.opened { --cell-bg: linear-gradient(var(--accent-open), var(--accent-open)), var(--row-bg); }
.row.opened:hover { --cell-bg: linear-gradient(var(--accent-open), var(--accent-open)), linear-gradient(var(--bg-surface-hover), var(--bg-surface-hover)), var(--row-bg); }
/* A file over the row (the desktop app's drag stream): a dashed ring round the whole
   row and the accent wash — letting go updates THIS record, and nothing else. */
.row.drop-target { --cell-bg: linear-gradient(var(--accent-drop), var(--accent-drop)), var(--row-bg); outline: 3px dashed var(--accent); outline-offset: -2px; }
/* The rows a right-click menu is about hold the hover shade while it is open. */
.row.menued { --cell-bg: linear-gradient(var(--bg-surface-hover), var(--bg-surface-hover)), var(--row-bg); }
.row.opened.menued { --cell-bg: linear-gradient(var(--accent-open), var(--accent-open)), linear-gradient(var(--bg-surface-hover), var(--bg-surface-hover)), var(--row-bg); }
.row.rowsel { --cell-bg: linear-gradient(var(--accent-sel), var(--accent-sel)), var(--row-bg); }
.row td { background: var(--cell-bg); }
/* PAINTED by a colour rule (contract/colorRules.ts): the tint's WASH over the row's
   own background — banding still shows through — and a stripe on the # cell, which is
   pinned, so the colour is there however far the grid is scrolled sideways. The
   states above still layer over it: a selected painted row is both. */
.row.painted { --row-bg: linear-gradient(var(--tint-wash), var(--tint-wash)), var(--bg-app); }
.row.painted.alt { --row-bg: linear-gradient(var(--tint-wash), var(--tint-wash)), var(--bg-band); }
.row.painted td.num { box-shadow: inset 3px 0 0 var(--tint); }
.row.painted.opened td.num { box-shadow: inset 3px 0 0 var(--accent); }
/* A painted CELL: the tint's capsule-strength fill with a hairline ring, over whatever
   the cell shows — a value, pills, or nothing at all ("Deliverable is empty → red" is
   the point: an empty cell can be painted). The row is untouched. */
.row td.cell-painted { background: linear-gradient(var(--tint-cap), var(--tint-cap)), var(--cell-bg); box-shadow: inset 0 0 0 1px var(--tint-ring); }
/* The row menu: at the pointer, over everything in the grid (its sticky header is z 12). */
.row-menu { position: fixed; z-index: 60; }
.row.opened td.num { box-shadow: inset 3px 0 0 var(--accent); color: var(--accent); font-weight: 600; }
.grid td.pin:not(.num) { border-right: 2px solid var(--border-main); }
.grid th.pin:not(.num) { border-right: 2px solid var(--border-main); }
/* Reordering: the lifted header dims; an accent bar marks where it will land. */
.grid th.dragging { opacity: 0.4; }
.grid th.drop-before { box-shadow: inset 3px 0 0 var(--accent); }
.grid th.drop-after { box-shadow: inset -3px 0 0 var(--accent); }
/* The resize handle: an invisible strip on the header's right edge, wide enough to
   grab, that lights up on hover. Only the th is relative, so the strip stays inside it. */
.th-resize { position: absolute; top: 0; bottom: 0; right: -4px; width: 9px; cursor: col-resize; z-index: 1; }
.th-resize:hover, .th-resize:active { background: var(--accent); opacity: 0.6; }
.fields-pop .field-line { gap: 6px; }
.fields-pop .field-tick { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.fields-pop .mv { background: none; border: 1px solid transparent; border-radius: 3px; color: var(--text-muted); cursor: pointer; padding: 0 4px; font: inherit; font-size: 11px; }
.fields-pop .mv:hover:not(:disabled) { color: var(--accent); border-color: var(--accent); }
.fields-pop .mv:disabled { opacity: 0.3; cursor: default; }
.fields-pop .reset-order { align-self: flex-start; margin-top: 2px; }
.hide { margin-top: 8px; width: 100%; }
/* The ⤢ sits ON TOP of the row number rather than replacing it in the flow.
   Swapping `display` between a number and a wider, taller glyph re-measured the
   cell on every hover: the column twitched and the row grew a pixel, which in a
   windowed grid (fixed ROW_H) also nudged everything below it. Absolute + a
   fixed-width cell means hovering changes paint, never layout. */
.grid td.num, .grid th.num { position: sticky; width: 52px; min-width: 52px; max-width: 52px; box-sizing: border-box; cursor: grab; user-select: none; padding-right: 18px !important; }
.grid td.num:active { cursor: grabbing; }
.num .expand {
  position: absolute; top: 0; bottom: 0; right: 0; width: 18px; display: flex; align-items: center; justify-content: center;
  visibility: hidden; background: none; border: none; color: var(--accent);
  cursor: pointer; padding: 0; font: inherit; line-height: 1;
}
.row.rowsel .num { color: var(--accent); }
/* The view control is the first thing in the bar and reads as a LABEL + NAME, not
   as one more button: it answers "which view am I in" before it is ever opened. */
.view-menu > summary { border: 1px solid var(--border-main); border-radius: 4px; padding: 2px 10px; }
.view-menu > summary::after { content: ' ▾'; color: var(--text-faint); }
.view-label { color: var(--text-faint); font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; }
.view-name { color: var(--text-primary); }
.view-pop { min-width: 380px; }
.view-row { display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 4px; cursor: pointer; }
.view-row:hover { background: var(--bg-surface-hover); }
.view-row.on .view-title { color: var(--accent); font-weight: 600; }
.view-tick { width: 12px; color: var(--accent); flex: none; }
.view-title { white-space: nowrap; }
.view-sum { flex: 1; color: var(--text-faint); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.view-act { visibility: hidden; background: none; border: none; color: var(--text-muted); cursor: pointer; padding: 0 3px; font: inherit; }
.view-row:hover .view-act { visibility: visible; }
.view-act:hover { color: var(--accent); }
.view-act.danger:hover { color: var(--danger); }
.new-view { display: block; width: 100%; text-align: left; background: none; border: none; border-top: 1px solid var(--border-main); margin-top: 4px; padding: 7px 6px 5px; color: var(--accent); cursor: pointer; font: inherit; }
.new-view .muted { color: var(--text-faint); }
.new-board { border-top: none; margin-top: 0; padding-top: 2px; }
.view-row.builtin .view-title { font-weight: 600; }
.hint-line { margin: 6px 6px 2px; color: var(--text-faint); font-size: 11px; line-height: 1.4; white-space: normal; max-width: 360px; }
.add-group { display: block; width: 100%; text-align: left; background: none; border: none; color: var(--accent); cursor: pointer; font: inherit; padding: 5px 6px; }
.cell-verdict { margin-left: 4px; }
/* GROUP HEADERS (Oct 17, the owner's pick from mockups): every level is a TINTED band
   with its own rule, so a group reads as a section and not as one more row — the outer
   level the deeper blue, the inner a lighter blue; every level a row's height (30px —
   Oct 30: the owner wants one height, told apart by size and colour); the names a
   size up (16px / 14.5px). Heights are GROUP_H in the script: the window maths
   reads them, so a change here is a change there. The rule above a band is a shade of
   the accent, never the grid-line grey, so it is told from the rows at a glance. */
.group-row td { padding: 0; background: var(--bg-group-0); border-top: 2px solid var(--group-rule-0); border-bottom: 1px solid var(--group-edge-0); height: 30px; }
.group-row.level-1 td, .group-row.level-2 td { background: var(--bg-group-1); border-top: 1px solid var(--group-rule-1); border-bottom: 1px solid var(--group-edge-1); height: 30px; }
.group-head { display: flex; align-items: center; gap: 8px; height: 27px; box-sizing: border-box; white-space: nowrap; position: sticky; left: 0; max-width: 100vw; }
.group-row.level-1 .group-head, .group-row.level-2 .group-head { height: 28px; }
.group-fold { background: none; border: none; color: var(--group-text-0); cursor: pointer; width: 16px; padding: 0; font: inherit; font-size: 10px; }
.group-field { color: var(--group-text-0); font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.06em; }
.group-row.level-1 .group-field, .group-row.level-2 .group-field { color: var(--group-text-1); }
.group-label { font-weight: 650; font-size: 16px; color: var(--group-label); letter-spacing: 0.01em; }
.group-row.level-1 .group-label, .group-row.level-2 .group-label { font-weight: 600; font-size: 14.5px; }
.group-label.empty { color: var(--group-text-1); font-weight: 400; font-style: italic; font-size: 14px; }
.group-count { color: var(--chip-text); font-size: 11.5px; background: var(--chip-bg); border: 1px solid var(--chip-line); border-radius: 9px; padding: 0 8px; line-height: 17px; }
.group-row.level-1 .group-count, .group-row.level-2 .group-count { background: var(--chip-bg-2); border-color: var(--chip-line-2); }
.group-add { background: none; border: 1px solid transparent; border-radius: 3px; color: var(--text-muted); cursor: pointer; padding: 0 6px; font: inherit; }
.group-add:hover { color: var(--accent); border-color: var(--accent); }
.scope-note { font-size: 11px; color: var(--accent); border: 1px solid var(--accent); border-radius: 3px; padding: 0 6px; white-space: nowrap; }
.scope-note.unscoped { color: var(--warning); border-color: var(--warning); }
.row:hover .num .expand { visibility: visible; }
.grid td.num, .grid th.num { color: var(--text-faint); font-size: 11px; text-align: right !important; }   /* the ROW NUMBER column only — a number VALUE is drawn like any value (Oct 1 asked, Oct 17 done: the bare .num rule had kept catching it) */
.act { width: 1%; white-space: nowrap; }
.open-board { background: none; border: 1px solid var(--border-main); color: var(--accent); border-radius: 3px; padding: 0 6px; margin-right: 4px; cursor: pointer; font: inherit; font-size: 11px; }

/* The selection ring is drawn on the CELL (td), inset, never on an input inside
   it. It used to be the browser's focus ring on the <input>, which the .cell
   wrapper clipped at the left and right edges — .cell must clip, to hold the
   fixed row height. An inset outline cannot be clipped by anything. */
.grid td.sel { outline: 2px solid var(--accent); outline-offset: -2px; }
.grid td.rng { background: var(--accent-ring); }          /* the range, the anchor's ring on top of it */
.grid td.sel.editing { outline-color: var(--success); background: var(--bg-app); }
.grid td.sized .cell :deep(.over) { width: 100%; }
.scroller:focus { outline: none; }
.scroller:not(:focus-within) td.sel { outline-color: var(--text-faint); }
.cell { position: relative; }
.shown { display: flex; align-items: center; gap: 2px; min-width: 0; flex: 1; }
.shown.under { visibility: hidden; }          /* still sizing the column; see template */
.cell :deep(.over) { position: absolute; inset: 0; }
.cell.sized { box-sizing: border-box; }
.value { overflow: hidden; text-overflow: ellipsis; }
.looked-up { color: var(--text-secondary); font-style: italic; }
.broken { color: var(--danger); font-size: 11px; }
.value.note { color: var(--text-secondary); }
/* Capsules side by side (a multi-select): 4px apart with .shown's own 2px gap. */
.shown .choice + .choice { margin-left: 2px; }
/* The selected select cell's arrow. It covers the last 16px of the cell with the row's
   own background (so a long value ends under it instead of running through it), the
   chevron drawn on top. */
.choice-arrow {
  position: absolute; top: 0; bottom: 0; right: 0; width: 16px; pointer-events: none;
  background: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'><path d='M1 1l4 4 4-4' fill='none' stroke='%23b0b0b0' stroke-width='1.5'/></svg>") no-repeat right 1px center, var(--cell-bg);
}
/* In a cell the pills do not wrap and do not shrink: the ones that do not fit are
   hidden (CellPills measures) and the +N says so — the one thing the cell must not hide. */
/* …and it takes the cell's whole width, so the actions that float past a pill's end
   (RecordPill) have the cell's room, not just the pills' own. */
.cell .cellpills { flex: 1 1 auto; flex-wrap: nowrap; overflow: hidden; min-width: 0; max-width: 100%; position: relative; }
.cell .cellpills :deep(.pill) { flex: none; }
.cell .cellpills :deep(.pill.cut) { visibility: hidden; }
.cell .cellpills:not(.measured) :deep(.pill) { visibility: hidden; }   /* no flash of the wrong count */
/* A junction column's one line (see the template): the pair may shrink — its name, then
   its status, end in an ellipsis — but the "+N" never does: it is the one thing the
   cell must not hide. */
.cell .pairline { flex: 1 1 auto; flex-wrap: nowrap; min-width: 0; max-width: 100%; gap: 6px; }
.cell .pairline :deep(.pill) { flex: 0 1 auto; min-width: 0; }
.more-pairs {
  flex: none; margin-left: auto; background: var(--controls-bg); border: 1px solid var(--accent); color: var(--accent); border-radius: 10px;
  font: inherit; font-size: 10px; font-weight: 600; line-height: 16px; padding: 0 6px; cursor: pointer;
}
.more-pairs:hover { background: var(--accent); color: var(--on-accent); }
.junc-add { background: none; border: 1px dashed var(--border-main); border-radius: 10px; color: var(--text-muted); cursor: pointer; font: inherit; line-height: 1; padding: 0 6px; visibility: hidden; }
td:hover .junc-add, td.sel .junc-add { visibility: visible; }
.junc-add:hover { color: var(--accent); border-color: var(--accent); }
.grid td { cursor: default; }

/* FIXED HEIGHT — the window maths depends on it. 29px + 1px border = ROW_H.
   Width: auto within 120–420px until the column is resized; then exact (inline
   style, .sized), so the value is what gives the column its width either way. */
.cell {
  height: 29px; min-width: 120px; max-width: 420px;
  display: flex; align-items: center; gap: 2px;
  overflow: hidden; white-space: nowrap;
}
.row.pending { opacity: 0.55; }
.hint { padding: 24px; color: var(--text-muted); }
.foot { flex: none; padding: 6px 12px; border-top: 1px solid var(--border-main); }
.ghost:disabled { opacity: 0.4; cursor: default; }
</style>
