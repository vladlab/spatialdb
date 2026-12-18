/**
 * The app's own dialogs — instead of the browser's `prompt()` and `confirm()`.
 *
 * The native ones look like the operating system rather than the app, cannot hold
 * anything but one line of text (the new-table dialog needs a checkbox), block
 * the whole page — the stream included — while they are open, and Tauri's webview
 * does not reliably show them at all.
 *
 *     const name = await ask({ title: 'New canvas', label: 'Name' });        // string | null
 *     if (await confirmDialog({ title: 'Delete table?', body, danger: true })) …
 *
 * They are ASYNC where the native ones were synchronous, so every caller awaits.
 * One consequence worth knowing: mutations made after an `await` are in a later
 * tick than the ones before it, and an undo step is "one synchronous run"
 * (store.ts). So ask first, THEN mutate — never mutate, ask, mutate.
 *
 * One dialog at a time, queued. App.vue mounts <DialogHost/>, which renders
 * whatever is at the head of the queue.
 */

import { reactive } from 'vue';

export interface AskOptions {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  /** Hide what is typed (and keep it out of the browser's form history). */
  password?: boolean;
  okText?: string;
  /** Extra tick boxes under the text field; their values come back in `checks`. */
  checkboxes?: Array<{ key: string; label: string; hint?: string; initial?: boolean }>;
  /**
   * A choice to make as well as (or instead of) a name. `searchable`: instead of a
   * native <select>, a type-to-filter box over a list of fixed height — for long
   * lists (a Resolve project's timelines). The options are shown in the order given;
   * typing ranks them as the select picker does (fuzzy.ts `rankChoices`, on labels).
   */
  select?: { label: string; options: Array<{ value: string; label: string }>; initial?: string; searchable?: boolean };
  /** No text field at all — just the select and/or checkboxes. */
  noText?: boolean;
  /** A paragraph above the field (line breaks kept), as a confirm has. */
  body?: string;
  /** The OK button is the danger colour. */
  danger?: boolean;
  /**
   * OK stays disabled until exactly this has been typed. For the one kind of
   * confirmation a click must not be enough for: a delete that cannot be undone.
   */
  mustMatch?: string;
}
export interface AskResult { value: string; checks: Record<string, boolean>; choice: string }

/**
 * A before/after table inside a confirm: one row per property, one cell per side.
 * A row that `differs` is highlighted, so the eye lands on what changed. `verdict`
 * is the one line above it that says what the table adds up to.
 */
export interface CompareTable {
  head: string[];
  rows: Array<{ label: string; cells: string[]; differs?: boolean }>;
  verdict?: { text: string; tone: 'same' | 'differs' };
}

/** `cancelText`: what the second button says when it is not a cancel — "Close" beside an "Open". `noCancel`: one button only — a dialog that only TELLS (the Resolve tool's readout). `compare`: a before/after table above the body (a file dropped onto a record). */
export interface ConfirmOptions { title: string; body?: string; okText?: string; cancelText?: string; danger?: boolean; noCancel?: boolean; compare?: CompareTable }

type Pending =
  | { kind: 'ask'; opts: AskOptions; resolve: (r: AskResult | null) => void }
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (ok: boolean) => void };

export const dialogQueue = reactive<Pending[]>([]);

/** Full result, for dialogs with checkboxes or a select. Null = cancelled. */
export function askFull(opts: AskOptions): Promise<AskResult | null> {
  return new Promise((resolve) => { dialogQueue.push({ kind: 'ask', opts, resolve }); });
}
/** The common case: one trimmed line of text, or null if cancelled or left empty. */
export async function ask(opts: AskOptions): Promise<string | null> {
  const r = await askFull(opts);
  const v = r?.value.trim();
  return v ? v : null;
}
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => { dialogQueue.push({ kind: 'confirm', opts, resolve }); });
}

/** Called by DialogHost. */
export function settle(result: AskResult | boolean | null) {
  const d = dialogQueue.shift();
  if (!d) return;
  if (d.kind === 'confirm') d.resolve(result === true);
  else d.resolve(result && typeof result === 'object' ? result : null);
}
