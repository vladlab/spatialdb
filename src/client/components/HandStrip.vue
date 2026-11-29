<!--
  THE HAND (client/hand.ts): the records you are keeping track of, as the TOPS OF CARDS
  standing along the bottom edge of every view — a card's coloured strip with its
  table's name, the record's name under it, the rest of the card below the edge.

    click a card top    bring that card UP (alone); what was up goes down
    Ctrl/Shift+click    bring it up BESIDE what is up — one or many
    "all up"            the whole hand, side by side
    pin                 float the card at the right, above the view
    ×                   out of the hand for good

  A card is in the hand OR up OR pinned — never two (Nov 28 2026). Up or pinned, its
  top is GONE from here; put down or unpinned, it comes back to the place it left. That
  place is kept by a zero-width SLOT, so the flight has somewhere to land, and the tail
  of the strip says what is out ("1 up · 2 pinned") — an empty hand with cards out
  keeps its strip, so the view above does not change height as cards come and go.

  While a lifted card is being dragged (RecordPanel's strip → `handDrag`), the strip is
  the drop target — and shows itself even when nothing is held.
-->
<template>
  <div v-if="held.length || handDrag" class="hand" :class="{ dropping: !!handDrag, over: handDrag?.over }" role="toolbar" aria-label="Hand: records you are keeping track of">
    <span class="hand-label" title="Your hand: cards kept here are one click away on every view. H on a canvas card, Ctrl+H on a grid row, a lifted card's “to hand” chip — or drag a lifted card down here.">Hand</span>
    <div class="hand-cards">
      <template v-for="s in held" :key="s.id">
        <div v-if="s.out" class="stub-slot" :data-record="s.id" aria-hidden="true" />
        <div v-else class="stub" :data-record="s.id">
          <button class="stub-main" type="button" :title="`${s.table} · ${s.name || 'untitled'} — click to bring it up (Ctrl+click: beside what is up)`" @click="onStub(s, $event)">
            <span class="stub-table" :style="{ background: s.color, color: textOn(s.color) }">{{ s.table }}</span>
            <span class="stub-name" :class="{ empty: !s.name }">{{ s.name || 'untitled' }}</span>
          </button>
          <span class="stub-tools" :style="{ color: textOn(s.color) }">
            <button class="stub-pin" type="button" title="Pin: float this card at the right, above the view" @click="pin(s.id, s.tableId)">pin</button>
            <button class="stub-x" type="button" title="Take it out of the hand" @click="drop(s.id)">×</button>
          </span>
        </div>
      </template>
      <span v-if="handDrag" class="hand-drop">{{ handDrag.over ? 'Let go: it stays in your hand' : 'Drop the card here to keep it in your hand' }}</span>
    </div>
    <span v-if="outNote" class="hand-out" title="Cards of your hand that are out of it right now: put down or unpinned, they come back here">{{ outNote }}</span>
    <button v-if="inStripCount > 1" class="hand-all" type="button" title="Bring every card in the hand up, side by side" @click="allUp">all up</button>
  </div>
  <!-- The card top that follows the pointer while a lifted card is dragged here. -->
  <div v-if="handDrag && ghost" class="stub hand-ghost" :style="{ left: handDrag.x + 12 + 'px', top: handDrag.y + 10 + 'px' }" aria-hidden="true">
    <span class="stub-main"><span class="stub-table" :style="{ background: ghost.color, color: textOn(ghost.color) }">{{ ghost.table }}</span><span class="stub-name">{{ ghost.name || 'untitled' }}</span></span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { Store } from '../store';
import { textOn } from '../colorText';
import { STUB_W, drop, hand, handDrag, isUp, lift, lifted, pin } from '../hand';

const props = defineProps<{ store: Store; labelOf: (recordId: string) => string }>();

function look(id: string) {
  const rec = props.store.state.records.get(id);
  const t = rec ? props.store.state.tables.get(rec.table_id) : undefined;
  return { table: t?.name ?? 'record', color: t?.color || 'var(--card-head-bg)', name: rec ? props.labelOf(id) : '' };
}
/** Every held record that is here (one whose table is still loading after a reload is not yet), in the hand's order; `out`: its card is up or pinned, so only its slot is in the strip. */
const held = computed(() => hand.value.filter((h) => props.store.state.records.has(h.id))
  .map((h) => ({ id: h.id, tableId: h.table, pinned: !!h.pinned, up: isUp(h.id), out: !!h.pinned || isUp(h.id), ...look(h.id) })));
const inStripCount = computed(() => held.value.filter((s) => !s.out).length);
const outNote = computed(() => {
  const up = held.value.filter((s) => s.up && !s.pinned).length, pinned = held.value.filter((s) => s.pinned).length;
  return [up ? `${up} up` : '', pinned ? `${pinned} pinned` : ''].filter(Boolean).join(' · ');
});
const ghost = computed(() => (handDrag.value ? look(handDrag.value.id) : null));

type Stub = (typeof held.value)[number];
function onStub(s: Stub, e: MouseEvent) { lift(s.id, e.ctrlKey || e.metaKey || e.shiftKey); }
/** The whole hand up: what is up already stays where it is in the line, the rest join at the right. */
function allUp() { lifted.value = [...lifted.value, ...held.value.filter((s) => !s.out).map((s) => s.id)]; }
const W = STUB_W + 'px';
</script>

<style scoped>
/* A real strip, in the stage's last row: it takes its own height (once, when the hand
   gets its first card) and covers nothing. The cards STAND in it — their tops in view,
   the rest below the bottom edge, which clips them. */
.hand { display: flex; align-items: flex-end; gap: 10px; height: 50px; padding: 0 10px; box-sizing: border-box; min-width: 0; overflow: hidden;
  background: var(--bg-well); border-top: 1px solid var(--border-main); font-size: 12px; }
.hand.dropping { box-shadow: inset 0 2px 0 var(--accent); }
.hand.over { background: var(--bg-chrome); }
.hand-label, .hand-out, .hand-all { align-self: center; }
.hand-label { flex: none; font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--text-muted); cursor: default; }
.hand-cards { flex: 1; min-width: 0; align-self: stretch; display: flex; align-items: flex-end; gap: 6px; overflow: hidden; }
/* A CARD TOP: the head of a card — rounded upper corners, the table's strip, the record's
   name — as wide as a card in the hand is (they narrow together when the hand is full),
   cut off at the strip's bottom edge: the rest of the card is below it. Pointed at, it
   rises a little, as a card does when you thumb it. */
.stub { position: relative; flex: 0 1 v-bind(W); min-width: 84px; height: 38px; box-sizing: border-box;
  border: 1px solid var(--card-border); border-bottom: 0; border-radius: 7px 7px 0 0; overflow: hidden;
  background: var(--card-bg); color: var(--text-primary); box-shadow: var(--card-shadow); transition: height 0.12s ease-out; }
/* It stands on the strip's bottom edge, so growing is rising: more of the card comes up from below. */
.stub:hover, .stub:focus-within { height: 44px; }
.stub button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
.stub-main { display: flex; flex-direction: column; align-items: stretch; width: 100%; height: 100%; text-align: left; }
.stub-table { flex: none; display: block; height: 16px; line-height: 16px; padding: 0 44px 0 7px; font-size: 9px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stub-name { flex: none; display: block; padding: 4px 7px 0; font-size: 12px; font-weight: 600; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stub-name.empty { color: var(--text-faint); font-weight: 400; font-style: italic; }
/* "pin" and × sit in the coloured strip, at its right, in the strip's own text colour. */
.stub-tools { position: absolute; top: 0; right: 2px; height: 16px; display: inline-flex; align-items: center; gap: 1px; }
.stub-pin { padding: 0 4px !important; font-size: 9px !important; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; opacity: 0.75; }
.stub-x { width: 14px; font-size: 13px !important; line-height: 1; opacity: 0.75; }
.stub-pin:hover, .stub-x:hover { opacity: 1; }
/* The place of a card that is up or pinned: no width, so the cards after it close up — but there, so the card has somewhere to fly back to. */
.stub-slot { flex: none; width: 0; height: 38px; margin-left: -6px; }
.hand-drop { align-self: center; flex: none; padding: 0 10px; color: var(--text-muted); font-style: italic; white-space: nowrap; }
.hand-out { flex: none; color: var(--text-muted); font-size: 11px; white-space: nowrap; cursor: default; }
.hand-all { flex: none; height: 22px; padding: 0 9px; background: none; border: 1px solid var(--border-main); border-radius: 4px; color: var(--text-secondary); font: inherit; font-size: 11px; cursor: pointer; }
.hand-all:hover { color: var(--text-primary); border-color: var(--text-muted); }
.hand-ghost { position: fixed; z-index: 400; width: v-bind(W); height: 40px; border-bottom: 1px solid var(--card-border); border-radius: 7px; pointer-events: none; opacity: 0.95; transform: none; }
</style>
