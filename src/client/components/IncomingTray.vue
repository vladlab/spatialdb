<!--
  THE INCOMING TRAY (client/incoming.ts, contract/incoming.ts, HELPER-BRIEF.md H3).

  Files dropped on a helper window, read on that computer, waiting here to be put
  somewhere. The hand's sibling: the hand is records you are keeping, along the
  BOTTOM; this is files that are not records yet, down the RIGHT — to the right of
  everything else in the app, full height, and only there while something is waiting
  (the owner, Dec 21–22). It takes its own width; it covers nothing.

    drag a placeholder    onto a table, a canvas, or a record: what dropping the
                          file there does in the desktop client. Back onto the tray,
                          or Escape: nothing.
    click                 select it; Ctrl/Shift+click adds. A drag that starts on a
                          selected one carries all the selected.
    ×                     dismiss it (it was never a record: nothing to undo)

  A placeholder is drawn like the head of a card that runs off the right edge, as the
  hand's stand on the bottom one — but in the neutral head colour, never a table's:
  it belongs to no table until it is dropped on one.

  WHILE THE HELPER IS STILL READING a file its placeholder is already here, with a bar
  ("I don't like invisible progress"): moving when the helper cannot say how far
  along it is (ffprobe), filling when it can (a hash). It can be dragged once whole.
-->
<template>
  <aside v-if="items.length" ref="root" class="incoming" aria-label="Incoming: files waiting to be placed" @pointerdown.self="selected.clear()">
    <header class="in-head">
      <span class="in-label" title="Files dropped on your spatialdb helper. Drag one onto a table, a canvas or a record.">Incoming</span>
      <span class="in-count">{{ items.length }}</span>
      <span class="in-spacer" />
      <button class="in-clear" type="button" title="Remove everything from the tray. No record is touched." @click="dismissAll">dismiss all</button>
    </header>
    <ul class="in-list" @pointerdown.self="selected.clear()">
      <li v-for="it in items" :key="it.id" class="in-item" :data-incoming="it.id"
          :class="{ ready: it.ready, sel: selected.has(it.id), carried: carrying.has(it.id), bad: !!it.problem }"
          :title="it.tip" @pointerdown="down($event, it)">
        <div class="in-strip">
          <svg class="in-icon" viewBox="0 0 24 24" aria-hidden="true"><path v-for="(d, i) in it.icon" :key="i" :d="d" /></svg>
          <span class="in-kind">{{ it.kind }}</span>
          <button class="in-x" type="button" title="Dismiss — remove it from the tray" @pointerdown.stop @click.stop="dismiss(it.id)">×</button>
        </div>
        <div class="in-name">{{ it.name }}</div>
        <div class="in-detail">{{ it.detail }}</div>
        <div v-if="it.problem" class="in-problem">{{ it.problem }}</div>
        <!-- The helper is still reading it. -->
        <div v-if="it.progress" class="in-progress" :class="{ unknown: it.progress.fraction === null }" role="progressbar"
             :aria-label="it.progress.label" :aria-valuenow="it.progress.fraction === null ? undefined : Math.round(it.progress.fraction * 100)" aria-valuemin="0" aria-valuemax="100">
          <span :style="it.progress.fraction === null ? undefined : { width: `${Math.round(it.progress.fraction * 100)}%` }" />
        </div>
      </li>
    </ul>
    <footer class="in-foot">{{ foot }}</footer>
  </aside>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Store } from '../store';
import type { IncomingRow } from '../../contract/incoming';
import { isReady } from '../../contract/incoming';
import { formatBytes } from '../../contract/shapes';
import { CARD_ICON_PATHS } from '../canvas/cardIcons';
import { confirmDialog } from '../dialogs';
import { beginIncomingDrag, carrying, clearIncoming, incoming, removeIncoming, selected } from '../incoming';

const props = defineProps<{ store: Store }>();
const root = ref<HTMLElement | null>(null);

/** Which of the card watermarks says what this is (canvas/cardIcons.ts). */
function iconOf(i: IncomingRow): string[] {
  const u = i.unit;
  const id = u.kind === 'sequence' ? 'sequence' : u.kind === 'bundle' ? 'package' : u.media === 'video' ? 'video' : u.media === 'audio' ? 'audio' : u.media === 'document' ? 'document' : 'generic';
  return CARD_ICON_PATHS[id];
}
const KIND: Record<string, string> = { file: '', bundle: 'package', sequence: 'sequence', channel_set: 'channel set' };

const items = computed(() => incoming.value.map((i) => {
  const u = i.unit;
  const kind = [u.media && u.media !== 'other' ? u.media : '', KIND[u.kind] ?? u.kind].filter(Boolean).join(' · ') || 'file';
  const size = u.file_count > 1 ? `${u.file_count.toLocaleString('en-US')} files · ${formatBytes(u.total_size)}` : formatBytes(u.total_size);
  const errors = Object.entries(i.errors);
  return {
    id: i.id, row: i, ready: isReady(i), icon: iconOf(i), kind, name: u.name,
    // While it is being read the line says by what; then, how big and from where (the path is that computer's).
    detail: i.progress ? `${i.progress.label}…` : [size, i.host].filter(Boolean).join(' · '),
    progress: i.progress,
    // An analyzer's sentence usually names it already ("ffprobe: …"); say the name only when it does not.
    problem: i.progress ? '' : errors.map(([a, why]) => (why.startsWith(a) ? why : `${a}: ${why}`)).join(' · '),
    tip: `${u.path}${i.host ? `\non ${i.host}` : ''}${errors.length && !i.progress ? `\n${errors.map(([a, why]) => (why.startsWith(a) ? why : `${a}: ${why}`)).join('\n')}` : ''}${i.progress ? `\n${i.progress.label} is still running — it can be placed when that is done` : '\nDrag onto a table, a canvas, or a record'}`,
  };
}));

const foot = computed(() => {
  const waiting = items.value.filter((i) => !i.ready).length;
  if (selected.size > 1) return `${selected.size} selected — drag one to place them all`;
  return waiting ? `${waiting} still being read` : 'Drag onto a table, a canvas or a record';
});

type Item = (typeof items.value)[number];
function down(e: PointerEvent, it: Item) {
  const add = e.ctrlKey || e.metaKey || e.shiftKey;
  beginIncomingDrag(e, it.row, () => root.value?.getBoundingClientRect() ?? null, () => {
    // A click, not a drag: select. Plain = this one alone (again: none); Ctrl/Shift = add or take away.
    if (add) { if (selected.has(it.id)) selected.delete(it.id); else selected.add(it.id); return; }
    const only = selected.size === 1 && selected.has(it.id);
    selected.clear();
    if (!only) selected.add(it.id);
  });
}

function dismiss(id: string) { void removeIncoming(props.store, [id]); }
async function dismissAll() {
  const n = incoming.value.length;
  const ok = await confirmDialog({ title: `Dismiss ${n === 1 ? 'this item' : `all ${n} items`}?`, okText: 'Dismiss', danger: true,
    body: 'They leave the Incoming tray. No record is touched and no file is — to bring one back, drop the file on the helper again.' });
  if (ok) await clearIncoming(props.store);
}
</script>

<style scoped>
/* A real column at the far right: it takes its own width (once, when the first file
   arrives) and covers nothing. The well's colour, like the hand's strip. */
.incoming { flex: none; width: 236px; min-height: 0; display: flex; flex-direction: column; box-sizing: border-box;
  background: var(--bg-well); border-left: 1px solid var(--border-main); font-size: 12px; user-select: none; }
.in-head { flex: none; display: flex; align-items: center; gap: 6px; height: 38px; box-sizing: border-box; padding: 0 8px 0 12px; border-bottom: 1px solid var(--border-main); }
.in-label { font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--text-muted); cursor: default; }
.in-count { font-size: 11px; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
.in-spacer { flex: 1; }
.in-clear { height: 22px; padding: 0 8px; background: none; border: 1px solid var(--border-main); border-radius: 4px; color: var(--text-secondary); font: inherit; font-size: 11px; cursor: pointer; }
.in-clear:hover { color: var(--text-primary); border-color: var(--text-muted); }

.in-list { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; margin: 0; padding: 8px 0 8px 10px; list-style: none; display: flex; flex-direction: column; gap: 6px; }
/* A CARD HEAD running off the right edge: rounded at the left, open at the right —
   the rest of the card is past the edge, as the hand's are below the bottom one.
   Pointed at, a whole one comes out a little, as a card does when you thumb it. */
.in-item { position: relative; flex: none; box-sizing: border-box; border: 1px solid var(--card-border); border-right: 0; border-radius: 7px 0 0 7px; overflow: hidden;
  background: var(--card-bg); color: var(--text-primary); box-shadow: var(--card-shadow); opacity: 0.8; transition: transform 0.12s ease-out, opacity 0.12s; }
.in-item.ready { opacity: 1; cursor: grab; }
.in-item.ready:hover { transform: translateX(-4px); }
.in-item.sel { outline: 2px solid var(--accent); outline-offset: -2px; }
.in-item.carried { opacity: 0.35; }
.in-strip { display: flex; align-items: center; gap: 5px; height: 18px; padding: 0 2px 0 7px; background: var(--card-head-bg); color: var(--text-secondary); }
.in-icon { flex: none; width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.in-kind { flex: 1; min-width: 0; font-size: 9px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.in-x { flex: none; width: 18px; height: 18px; padding: 0; background: none; border: 0; color: inherit; font: inherit; font-size: 14px; line-height: 1; cursor: pointer; opacity: 0.6; }
.in-x:hover { opacity: 1; }
/* File names have no word breaks: they wrap anywhere (the card title rule), to three lines. */
.in-name { padding: 5px 8px 0; font-size: 12px; font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
.in-detail { padding: 2px 8px 6px; font-size: 11px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.in-problem { margin: 0 8px 6px; font-size: 11px; line-height: 1.3; color: var(--danger); overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
/* The bar: filling when the helper knows how far along it is; a moving piece when it
   does not — work is going on, with no pretence of a number. */
.in-progress { height: 3px; background: var(--border-main); overflow: hidden; }
.in-progress > span { display: block; height: 100%; background: var(--accent); transition: width 0.2s linear; }
.in-progress.unknown > span { width: 35%; animation: in-slide 1.1s ease-in-out infinite; }
@keyframes in-slide { from { transform: translateX(-100%); } to { transform: translateX(290%); } }
@media (prefers-reduced-motion: reduce) { .in-progress.unknown > span { animation: none; width: 100%; opacity: 0.5; } .in-item { transition: none; } }
.in-foot { flex: none; padding: 6px 12px; border-top: 1px solid var(--border-main); color: var(--text-muted); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
