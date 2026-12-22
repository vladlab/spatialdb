/**
 * THE INCOMING TRAY — files a helper has read, waiting to be put somewhere.
 * (contract/incoming.ts, HELPER-BRIEF.md H3, components/IncomingTray.vue.)
 *
 * A browser cannot learn a dropped file's path, so files are dropped on the HELPER
 * (a small native window, src-tauri/src/helper.rs), which reads them on that
 * computer and sends what it found. Here they appear as placeholders; dragging one
 * onto a table, a canvas or a record does what dropping the file there does in the
 * desktop client (tools/fileDrop.ts `runIncomingDrop`).
 *
 * Three things to keep straight:
 *
 *   AN ITEM IS NOT A RECORD. It is this person's, on the server, outside the
 *   mutation log: no undo, no stream replay. It leaves the tray when it is dropped
 *   somewhere (and that drop is finished with it) or dismissed — and that is all
 *   that ever happens to it.
 *
 *   NOTHING HERE TALKS TO A HELPER. The tray reads what helpers pushed. It has no
 *   way to ask one for anything.
 *
 *   THE DRAG IS THE FILE DRAG. While an item is carried, this module drives the
 *   same `fileDrag` state the desktop client's native drag does (client/desktop.ts),
 *   so the overlay, the ring on the record under the pointer and the sentence that
 *   says what letting go will do are ONE mechanism for both sources of files.
 */

import { reactive, ref, watch } from 'vue';
import type { Store } from './store';
import { isReady, type IncomingEvent, type IncomingRow } from '../contract/incoming';
import { fileDrag, notice } from './desktop';
import { dragGhost } from './recordDrag';

/** The tray, oldest first — the order things were dropped on the helper. */
export const incoming = ref<IncomingRow[]>([]);
/** Selected placeholders: a drag that starts on one of them carries them all. */
export const selected = reactive(new Set<string>());
/** The ones in the air right now (drawn faint in the tray). */
export const carrying = reactive(new Set<string>());

/** One stream event applied to the list. Pure. */
export function applyIncoming(list: IncomingRow[], e: IncomingEvent): IncomingRow[] {
  if (e.op === 'remove') { const gone = new Set(e.ids); return list.filter((i) => !gone.has(i.id)); }
  if (e.op === 'progress') return list.map((i) => (i.id === e.id ? { ...i, progress: e.progress } : i));
  // put: replace in place (the details came in), or join at the end
  return list.some((i) => i.id === e.item.id) ? list.map((i) => (i.id === e.item.id ? e.item : i)) : [...list, e.item];
}

function prune() { const here = new Set(incoming.value.map((i) => i.id)); for (const id of [...selected]) if (!here.has(id)) selected.delete(id); }

/**
 * Keep `incoming` true for as long as the app is up: read it now, follow the
 * stream, and read it AGAIN whenever the stream comes back — tray events are never
 * replayed (they are not log rows), so a gap can only be closed by asking.
 * Returns the stop function.
 */
export function followIncoming(store: Store): () => void {
  let alive = true;
  const load = async () => {
    const r = await store.call<{ items: IncomingRow[] }>('GET', '/api/incoming');
    if (alive && r.ok) { incoming.value = r.data.items; prune(); }
  };
  const off = store.onIncoming((e) => { incoming.value = applyIncoming(incoming.value, e); prune(); });
  const unwatch = watch(store.streamState, (s) => { if (s === 'connected') void load(); }, { immediate: true });
  return () => { alive = false; off(); unwatch(); };
}

/**
 * Let go of items: dropped somewhere, or dismissed. Gone from the list at once (the
 * server's own `remove` event follows and finds nothing to do); if the server
 * refuses, the list is read again so the tray never shows what is not there.
 */
export async function removeIncoming(store: Store, ids: string[]) {
  if (!ids.length) return;
  const gone = new Set(ids);
  incoming.value = incoming.value.filter((i) => !gone.has(i.id)); prune();
  const results = await Promise.all(ids.map((id) => store.call('DELETE', `/api/incoming/${id}`)));
  const failed = results.find((r) => !r.ok && !/no such item/.test(r.error));
  if (failed && !failed.ok) {
    notice(`Incoming: could not remove ${ids.length === 1 ? 'that item' : 'those items'} — ${failed.error}`, 'error');
    const r = await store.call<{ items: IncomingRow[] }>('GET', '/api/incoming');
    if (r.ok) { incoming.value = r.data.items; prune(); }
  }
}

/** Empty the tray (the component asks first). */
export async function clearIncoming(store: Store) {
  incoming.value = []; selected.clear();
  const r = await store.call('DELETE', '/api/incoming');
  if (!r.ok) notice(`Incoming: could not empty the tray — ${r.error}`, 'error');
}

/* ── carrying placeholders onto the view ──────────────────────────────────── */

type Drop = (items: IncomingRow[], clientX: number, clientY: number) => void;
let onDrop: Drop | null = null;
/** The shell (App.vue) says what a drop does. Returns the un-register function. */
export function onIncomingDrop(fn: Drop): () => void { onDrop = fn; return () => { if (onDrop === fn) onDrop = null; }; }

const THRESHOLD = 5;

/**
 * Call from a placeholder's `pointerdown`. Nothing happens until the pointer has
 * moved a few pixels (a plain click selects: `onClick`). Then the item — or, when
 * it is one of the selected, all of them — is carried: only the ones that are
 * WHOLE (`isReady`); one still being read stays where it is.
 *
 * `trayRect`: the tray's own box. Over it, the overlay is down and letting go does
 * nothing — that is how a drag is put back. Escape does the same from anywhere.
 */
export function beginIncomingDrag(e: PointerEvent, item: IncomingRow, trayRect: () => DOMRect | null, onClick?: () => void) {
  if (e.button !== 0) return;
  // From the press, not from the first move: otherwise the pointer sweeps a text
  // selection across the view on its way out of the tray.
  e.preventDefault();
  document.body.style.userSelect = 'none';
  const x0 = e.clientX, y0 = e.clientY;
  let carried: IncomingRow[] | null = null;
  const overTray = (x: number, y: number) => { const r = trayRect(); return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; };

  const move = (ev: PointerEvent) => {
    if (!carried) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < THRESHOLD) return;
      const picked = selected.has(item.id) ? incoming.value.filter((i) => selected.has(i.id)) : [item];
      carried = picked.filter(isReady);
      if (!carried.length) return stop();
      for (const i of carried) carrying.add(i.id);
      fileDrag.count = carried.length;
      // The browser draws nothing for a pointer drag (a native file drag brings its own
      // picture): the ghost every in-app drag uses (recordDrag.ts) says what is in hand.
      Object.assign(dragGhost, { active: true, label: carried[0].unit.name, count: carried.length });
    }
    const away = !overTray(ev.clientX, ev.clientY);
    fileDrag.x = dragGhost.x = ev.clientX; fileDrag.y = dragGhost.y = ev.clientY;
    fileDrag.active = dragGhost.over = away;
  };
  const up = (ev: PointerEvent) => {
    const items = carried, away = !overTray(ev.clientX, ev.clientY);
    stop();
    if (!items) { onClick?.(); return; }
    if (away) onDrop?.(items, ev.clientX, ev.clientY);
  };
  const cancel = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.stopPropagation(); stop(); } };
  function stop() {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('keydown', cancel, true);
    document.body.style.userSelect = '';
    carried = null;
    carrying.clear();
    Object.assign(dragGhost, { active: false, over: false });
    // Down BEFORE the drop handler runs, as the native stream does it: the shell
    // reads the record under the pointer from what it last saw (App.vue `dropTarget`).
    fileDrag.active = false;
  }
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('keydown', cancel, true);
}
