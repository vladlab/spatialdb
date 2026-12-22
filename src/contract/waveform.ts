/**
 * ============================================================================
 *  A waveform — the broad fingerprint of a file's audio, kept IN the record
 * ============================================================================
 *
 *  The owner, Dec 21 2026 (bringing back what viznotes had, re-engineered): the
 *  picture answers "is there any audio on this channel" and "what does it roughly
 *  look like" — a 5.1 has a look (L/R full, C punchy, LFE sparse, surrounds low),
 *  so it is easy to see whether the 5.1 sits where the layout says, or whether a
 *  track stops early. Roughly is the point.
 *
 *  So it is NUMBERS, not an image: no attachment, nothing in the asset store. The
 *  desktop reads every audio sample once (src-tauri tools/waveform.rs — by hand,
 *  ▶ in the record tray, never at a drop) and keeps, per channel, `columns` columns
 *  whatever the length. Each column is two levels, one hex digit each:
 *
 *    peak   the loudest sample in the column — a 2-pop is never missed, and where
 *           the audio stops is where the digits turn to 0
 *    rms    the average level — the DENSITY. At twenty seconds a column every peak
 *           of a dialogue track is high; it is the rms that makes it look punchy
 *           beside music
 *
 *  A level is 0–15 on ONE dB scale shared by every channel of every file: 0 is
 *  nothing (at or under `floor`, −60 dBFS), 15 is full scale, 4 dB a step. Shared,
 *  never normalised per channel — surrounds must read lower than the fronts, and
 *  an LFE must still be visible.
 *
 *  `tracks` is how the channels are grouped in the file: channels per audio stream
 *  (a channel set: per member file), in order. Channel NAMES are not here — they
 *  are the record's audio layout, another field; a shape never reads a second one.
 *  The views put the two together (`waveLanes`).
 *
 *  `of` is the file's size and date when it was read (the manifest's `stat`), so a
 *  waveform of a file that has since been replaced can say so (`waveIsStale`).
 *
 *  Being digits, it also prints as TEXT (`waveText`) — block characters, a line a
 *  channel — for a report or an export that must be readable without the app.
 *
 *  Pure: the server validates with it, the web app draws from it, the tests share it.
 */
import { z } from 'zod';

const digits = z.string().regex(/^[0-9a-f]*$/, 'levels are hex digits, one a column');
const count = z.number().int().nonnegative();

export const WAVE_MAX_COLUMNS = 2000;
export const Waveform = z.strictObject({
  columns: z.number().int().positive().max(WAVE_MAX_COLUMNS),
  /** What the columns span, in seconds: the longest audio stream. */
  seconds: z.number().nonnegative(),
  /** dBFS of level 0; level 15 is 0 dBFS. */
  floor: z.number().negative(),
  /** Channels per audio stream (or member file), in order; sums to `channels.length`. */
  tracks: z.array(z.number().int().positive()).max(128),
  channels: z.array(z.strictObject({ peak: digits, rms: digits })).max(128),
  of: z.strictObject({ files: count, bytes: count, modified: count.optional() }).optional(),
}).superRefine((w, ctx) => {
  w.channels.forEach((c, i) => {
    if (c.peak.length !== w.columns || c.rms.length !== w.columns) ctx.addIssue({ code: 'custom', path: ['channels', i], message: `every channel has ${w.columns} peak digits and ${w.columns} rms digits` });
  });
  if (w.tracks.reduce((a, b) => a + b, 0) !== w.channels.length) ctx.addIssue({ code: 'custom', path: ['tracks'], message: 'the tracks must add up to the channels' });
});
export type Waveform = z.infer<typeof Waveform>;

/** The digits of one lane as numbers 0–15. */
export const levelsOf = (digitsOf: string): number[] => Array.from(digitsOf, (d) => parseInt(d, 16) || 0);

/* ── what a channel says about itself ─────────────────────────────────────── */

/** A channel that stops this far (of the file's length) before the longest one "ends early". */
export const EARLY_SHARE = 0.03;

export interface ChannelFacts {
  /** Not one column above the floor. */
  silent: boolean;
  /** Columns from the start to the last one with anything in it. */
  until: number;
  /** Stops well before the channel that runs longest (and is not silent). */
  early: boolean;
}

/** Per channel: silent, where it stops, whether that is early. */
export function channelFacts(w: Waveform): ChannelFacts[] {
  const until = w.channels.map((c) => { let i = c.peak.length; while (i > 0 && c.peak[i - 1] === '0') i--; return i; });
  const longest = Math.max(0, ...until);
  const slack = Math.max(1, Math.ceil(w.columns * EARLY_SHARE));
  return until.map((u) => ({ silent: u === 0, until: u, early: u > 0 && longest - u > slack }));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "8 channels, all carry audio" · "8 channels, 2 silent, 2 end early" — the card's and the folded row's line. */
export function waveSummary(value: unknown): string {
  const r = Waveform.safeParse(value);
  if (!r.success) return 'invalid waveform';
  const facts = channelFacts(r.data);
  if (!facts.length) return 'no audio channels';
  const silent = facts.filter((f) => f.silent).length, early = facts.filter((f) => f.early).length;
  const said = [silent ? `${silent} silent` : '', early ? `${early} ${early === 1 ? 'ends' : 'end'} early` : ''].filter(Boolean);
  return `${plural(facts.length, 'channel')}, ${said.length ? said.join(', ') : facts.length === 1 ? 'carries audio' : 'all carry audio'}`;
}

/* ── lanes: the channels with their names and groups ──────────────────────── */

export interface WaveLane {
  /** "L", "LFE" — or the channel's number when the layout does not name it. */
  label: string;
  /** First lane of a track (a stream, a member file): the views put a little air above it. */
  first: boolean;
  peak: number[];
  rms: number[];
  facts: ChannelFacts;
}

/**
 * The lanes a view draws. `layout` — the record's audio layout, when it has one —
 * names the channels and groups them, but ONLY when it counts the same channels as
 * the waveform; a layout typed for a different file would label the wrong lanes.
 * Without it: the waveform's own grouping, channels numbered.
 */
export function waveLanes(w: Waveform, layout?: { tracks: Array<{ channels: string[] }> } | null): WaveLane[] {
  const facts = channelFacts(w);
  const named = layout && layout.tracks.reduce((n, t) => n + t.channels.length, 0) === w.channels.length ? layout : null;
  const groups: string[][] = named
    ? named.tracks.map((t) => t.channels)
    : (() => { let n = 0; return w.tracks.map((c) => Array.from({ length: c }, () => String(++n))); })();
  const out: WaveLane[] = [];
  for (const g of groups) g.forEach((label, i) => {
    const c = w.channels[out.length];
    out.push({ label, first: i === 0, peak: levelsOf(c.peak), rms: levelsOf(c.rms), facts: facts[out.length] });
  });
  return out;
}

/* ── drawing ──────────────────────────────────────────────────────────────── */

/** The SVG's height in its own units: a level L is a bar L tall on each side of the middle. */
export const WAVE_VIEW_H = 32;
/**
 * One lane as an SVG path in a `0 0 columns 32` box: a mirrored bar a column. A
 * level of 1–15 is drawn 1.5–16 units tall each side, so the quietest thing above
 * the floor is still a visible tick.
 */
export function wavePath(levels: number[]): string {
  let d = '';
  levels.forEach((l, i) => {
    if (l <= 0) return;
    const h = 0.5 + (l / 15) * 15.5;
    d += `M${i} ${(16 - h).toFixed(1)}h.84v${(2 * h).toFixed(1)}h-.84z`;
  });
  return d;
}

/** "1:47:18" / "4:05" — how long the columns span. */
export function waveDuration(seconds: number): string {
  const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

/* ── as text ──────────────────────────────────────────────────────────────── */

const BLOCKS = ' ▁▂▃▄▅▆▇█';
/**
 * The waveform as lines of block characters, a channel a line — for a text export,
 * a report, a paste into an email. `width` characters across (each the loudest of
 * the columns it covers), the rms level as the height: what reads as "full" or
 * "sparse" in a monospaced font. A blank line between tracks.
 */
export function waveText(w: Waveform, layout?: { tracks: Array<{ channels: string[] }> } | null, width = 60): string {
  const lanes = waveLanes(w, layout);
  const pad = Math.max(3, ...lanes.map((l) => l.label.length)) + 2;
  const n = Math.max(1, Math.min(width, w.columns));
  const lines: string[] = [];
  lanes.forEach((lane, i) => {
    if (lane.first && i > 0) lines.push('');
    let row = lane.label.padEnd(pad);
    for (let x = 0; x < n; x++) {
      const from = Math.floor((x * w.columns) / n), to = Math.max(from + 1, Math.floor(((x + 1) * w.columns) / n));
      let rms = 0, peak = 0;
      for (let c = from; c < to; c++) { rms = Math.max(rms, lane.rms[c] ?? 0); peak = Math.max(peak, lane.peak[c] ?? 0); }
      // Something only the peak saw (a pop in a quiet column) still shows as the lowest block.
      row += BLOCKS[rms > 0 ? Math.max(1, Math.round((rms / 15) * 8)) : peak > 0 ? 1 : 0];
    }
    lines.push(row.trimEnd());
  });
  return lines.join('\n');
}

/* ── is it still this file's? ─────────────────────────────────────────────── */

/**
 * Whether the waveform was read from a file that no longer measures what the
 * record's manifest says — a re-export dropped onto the record since. `stat` is the
 * manifest's. False when either side does not say (an older record): no evidence is
 * not a warning. The modified time gets the fingerprint's 2 s of tolerance.
 */
export function waveIsStale(w: Waveform, stat: { files: number; bytes: number; modified?: number } | null | undefined): boolean {
  if (!w.of || !stat) return false;
  if (w.of.bytes !== stat.bytes || w.of.files !== stat.files) return true;
  return w.of.modified !== undefined && stat.modified !== undefined && Math.abs(w.of.modified - stat.modified) > 2;
}
