/**
 * File drop — the first desktop tool. It RUNS THE TABLE'S RECIPE (contract/tools.ts):
 * an ordered list of steps, each an analyzer, what it runs on, and where its
 * outputs go. Three stages, all ordinary mutations tagged `via: "file_drop"`:
 *
 *   1. CLASSIFY  the shell says what physically arrived (units: file / bundle /
 *                sequence / channel_set, with a media class). Nothing written yet.
 *   2. CREATE    at once, in ONE synchronous run — one Ctrl+Z for a drop of 45
 *                files. The IMMEDIATE steps (filesystem, sequence, imf — everything
 *                the classifier already knows) are applied here, with the context
 *                links `createRecord` adds (scope, board defaults) and, on a canvas,
 *                the placements. A unit whose `path` already IS a record of this
 *                table is SKIPPED and named (with the record to open); a unit
 *                dropped ONTO a record is compared with it and updates it only by
 *                the rules at `runFileDrop` — nothing invisible (Oct 18).
 *   3. ANALYZE   afterwards, per unit, per remaining step that applies to it
 *                (ffprobe) in recipe order — each its own `record.update`,
 *                queued `undoable: false` so Ctrl+Z on the drop takes the results
 *                with it instead of peeling them off one at a time.
 *
 * What is written is only what a step's map names, and only values
 * `validateValue` accepts: a select output whose value is not one of the field's
 * choices is skipped and reported, never written, never turned into a schema
 * change.
 *
 * NOTHING IS HASHED AT A DROP (the owner, Nov 23): a hash of a large file off the
 * NAS is ten minutes of reading. A file is matched to a record by size and
 * modified date (contract/fingerprint.ts); md5 / xxh3 / sha256 run by hand from
 * the record (`runChecksum`).
 *
 * The pure parts (`immediateOutputs`, `mappedData`) are what test/filedrop.ts pins
 * down; the shell is faked there.
 */

import type { Store, MutateOptions } from '../store';
import type { FieldRow, RecordRow } from '../state';
export type { Step };
import { fieldsOf, linkKey, primaryKeys, recordsOf } from '../state';
import { validateValue } from '../../contract/values';
import { CHECKSUMS, MANUAL_ONLY, analyzerOf, hashStep, isManual, resolveMap, stepApplies, stepsOf, type Recipe, type Step, type TablesTools } from '../../contract/tools';
import { compareFingerprints, fingerprintOf, formatModified, looksSame, type Comparison, type Fingerprint } from '../../contract/fingerprint';
import { AudioLayout, Manifest, formatBytes } from '../../contract/shapes';
import { runHash } from './hashJobs';
import { ALIASES_KEY, lookup, rawSpelling, resolveRow, type VocabRow } from '../../contract/vocab';
import { available, invoke, jobs, notice } from '../desktop';
import { confirmDialog, askFull, type CompareTable } from '../dialogs';

/** What src-tauri/src/tools/classify.rs returns per unit — declared in the contract, since a helper sends the same value (contract/incoming.ts). */
export type { Unit } from '../../contract/incoming';
import type { IncomingRow, Unit } from '../../contract/incoming';

export const VIA: MutateOptions = { via: 'file_drop' };
const FOLLOW_UP: MutateOptions = { via: 'file_drop', undoable: false };
/** Steps the classifier has already answered: applied at creation, no shell call. */
const IMMEDIATE = new Set(['filesystem', 'sequence', 'imf']);
/** Above this many units, ask before creating. The shell caps at 500 regardless. */
export const ASK_ABOVE = 50;

/* ── pure: outputs and mapping ────────────────────────────────────────────── */

/** An IMMEDIATE analyzer's outputs for a unit — everything the classifier already knows. */
export function immediateOutputs(analyzer: string, u: Unit): Record<string, unknown> {
  switch (analyzer) {
    case 'filesystem':
      return { path: u.path, name: u.name, kind: u.kind, manifest: u.manifest, file_count: u.file_count,
               total_size: u.total_size, extension: u.extension, modified: u.modified, media: u.media };
    case 'sequence': {
      if (u.kind !== 'sequence') return {};
      const m = u.manifest as { first: number; last: number; count: number; gaps: [number, number][] };
      return { first_frame: m.first, last_frame: m.last, frame_count: m.count, gaps: m.gaps.reduce((n, [a, b]) => n + (b - a + 1), 0) };
    }
    case 'imf': {
      if (u.kind !== 'bundle') return {};
      const o: Record<string, unknown> = {};
      if (u.bundle_type) o.bundle_type = u.bundle_type;
      if (u.cpl_title) o.cpl_title = u.cpl_title;
      return o;
    }
    default: return {};
  }
}

/**
 * The canonical outputs: each is looked up in a vocabulary (contract/vocab.ts) from
 * the RAW outputs the analyzer reported — here, not in Rust, so the lookup table
 * exists once. The `extension` the container lookup reads is the unit's.
 */
const CANONICAL: ReadonlyArray<{ key: string; name: string; vocabulary: string; raw: Record<string, string> }> = [
  { key: 'codec',           name: 'Codec',       vocabulary: 'video_codec',     raw: { codec: 'video_codec', profile: 'codec_profile' } },
  { key: 'audio_codec',     name: 'Audio codec', vocabulary: 'audio_codec',     raw: { codec: 'audio_codec_raw' } },
  { key: 'container',       name: 'Container',   vocabulary: 'container',       raw: { format: 'container_raw', brand: 'major_brand', extension: 'extension', op: 'mxf_op' } },
  { key: 'color_primaries', name: 'Primaries',   vocabulary: 'color_primaries', raw: { primaries: 'color_primaries_raw' } },
  { key: 'color_transfer',  name: 'Transfer',    vocabulary: 'color_transfer',  raw: { transfer: 'color_transfer_raw' } },
  { key: 'color_matrix',    name: 'Matrix',      vocabulary: 'color_matrix',    raw: { matrix: 'color_matrix_raw' } },
];

/**
 * Outputs an analyzer reports RAW, normalised through the contract's vocabularies.
 * An unknown raw value yields no canonical output; the raw value stays, and the
 * caller reports it (`unknown`, keyed by the canonical output so only a table that
 * WANTED the canonical name hears about it). `raws` keeps, per canonical output,
 * the raw values the lookup read — what a vocabulary TABLE's aliases are matched
 * against (`routeLinks`), and the spelling a notice tells the person to add.
 */
export function withVocabulary(analyzer: string, outputs: Record<string, unknown>, unit?: { extension?: string }): { outputs: Record<string, unknown>; unknown: Array<{ key: string; message: string }>; raws: Record<string, string[]> } {
  const out = { ...outputs };
  const unknown: Array<{ key: string; message: string }> = [];
  const raws: Record<string, string[]> = {};
  if (analyzer !== 'ffprobe') return { outputs: out, unknown, raws };
  for (const c of CANONICAL) {
    const raw: Record<string, string | undefined> = {};
    for (const [k, from] of Object.entries(c.raw)) {
      const v = from === 'extension' ? unit?.extension : out[from];
      if (typeof v === 'string' && v !== '') raw[k] = v;
    }
    // Nothing raw to look up (an audio-only file has no primaries): nothing to say.
    const primary = Object.keys(c.raw)[0];
    if (raw[primary] === undefined) continue;
    raws[c.key] = Object.keys(c.raw).map((k) => raw[k]).filter((v): v is string => v !== undefined);
    const hit = lookup(c.vocabulary, raw);
    if (hit) out[c.key] = hit.name;
    else unknown.push({ key: c.key, message: `${c.name}: ${Object.entries(raw).map(([k, v]) => `${k} ${v}`).join(' / ')} is not in the ${c.vocabulary} vocabulary (contract/vocab.ts)` });
  }
  return { outputs: out, unknown, raws };
}

/* ── vocabulary outputs into LINK fields ───────────────────────────────────── */

/** A vocabulary table's rows as the resolver reads them: `rowsOf(tableId)`. */
export type RowsOf = (tableId: string) => VocabRow[];

export interface RoutedLinks {
  /** The outputs with the link-routed keys TAKEN OUT (a link is not a value). */
  outputs: Record<string, unknown>;
  /** One link per resolved vocabulary output: the field, and the row to link. */
  links: Array<{ fieldId: string; toRecord: string; name: string }>;
  /** What found no row — one line each, naming what to add. Keyed by the output. */
  unresolved: Array<{ key: string; message: string }>;
}

/**
 * The canonical outputs that this recipe step maps to LINK fields, resolved to
 * rows of the fields' target tables (contract/vocab.ts `resolveRow`): by the
 * canonical name, else by an alias on a row — which is how the table teaches the
 * drop a spelling the code does not know. Pure: the rows come from `rowsOf`.
 * `tableNameOf` only names tables in the messages.
 */
export function routeLinks(outputs: Record<string, unknown>, raws: Record<string, string[]>, map: Map<string, string>, fields: FieldRow[], rowsOf: RowsOf, tableNameOf: (id: string) => string = (id) => id): RoutedLinks {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const out = { ...outputs };
  const links: RoutedLinks['links'] = [];
  const unresolved: RoutedLinks['unresolved'] = [];
  for (const c of CANONICAL) {
    const key = map.get(c.key);
    const field = key === undefined ? undefined : byKey.get(key);
    if (!field || field.type !== 'link') continue;
    const canonical = typeof out[c.key] === 'string' ? (out[c.key] as string) : undefined;
    delete out[c.key];
    const raw = raws[c.key];
    if (!raw) continue;                         // nothing was read for it (an audio-only file has no codec): nothing to say
    const target = String(field.options?.target_table_id ?? '');
    const row = resolveRow(rowsOf(target), canonical, raw);
    if (row) { links.push({ fieldId: field.id, toRecord: row.id, name: row.name }); continue; }
    const table = tableNameOf(target);
    unresolved.push({ key: c.key, message: canonical !== undefined
      ? `${field.name}: ${table} has no row named “${canonical}” — add one, or give a row the alias “${canonical}”`
      : `${field.name}: ${rawSpelling(raw)} is not in the built-in ${c.vocabulary} list, and no ${table} row has it as an alias — add a row with the alias “${rawSpelling(raw)}”` });
  }
  return { outputs: out, links, unresolved };
}

/** The link fields a recipe's vocabulary outputs are mapped to — whose target tables a drop must have loaded. */
export function vocabularyLinkFields(recipe: Recipe, fields: FieldRow[]): FieldRow[] {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const keys = new Set(CANONICAL.map((c) => c.key));
  const out: FieldRow[] = [];
  for (const step of recipe.steps) for (const [k, id] of Object.entries(step.map)) {
    const f = byId.get(id);
    if (keys.has(k) && f?.type === 'link' && !out.includes(f)) out.push(f);
  }
  return out;
}

/** Load the vocabulary tables a recipe links into, so their rows are there to resolve against. */
async function loadVocabularyTables(store: Store, recipe: Recipe, fields: FieldRow[]) {
  for (const f of vocabularyLinkFields(recipe, fields)) {
    const target = String(f.options?.target_table_id ?? '');
    if (store.state.tables.has(target)) await store.loadTable(target);
  }
}

/** A table's rows as `resolveRow` reads them: the primary text and the Aliases column (key `aliases`), when there is one. */
export function vocabRowsOf(store: Store): RowsOf {
  const primary = primaryKeys(store.state);
  return (tableId) => {
    const nameKey = primary.get(tableId);
    const aliasKey = fieldsOf(store.state, tableId).find((f) => f.key === ALIASES_KEY && (f.type === 'text' || f.type === 'long_text'))?.key;
    return recordsOf(store.state, tableId).map((r) => ({ id: r.id, name: nameKey ? String(r.data[nameKey] ?? '') : '', aliases: aliasKey ? r.data[aliasKey] : undefined }));
  };
}

/**
 * Write a resolved link the way a drop writes a select value: the ONE row, replacing
 * whatever the field held (a re-drop corrects, it does not accumulate). Same
 * synchronous run as the values, so the same batch and the same undo.
 */
function writeLinks(store: Store, recordId: string, links: RoutedLinks['links'], options: MutateOptions) {
  for (const l of links) {
    for (const x of store.state.links.values()) {
      if (x.field_id === l.fieldId && x.from_record === recordId && x.to_record !== l.toRecord) store.mutate({ type: 'link.remove', fieldId: l.fieldId, fromRecord: recordId, toRecord: x.to_record }, options);
    }
    if (!store.state.links.has(linkKey(l.fieldId, recordId, l.toRecord))) store.mutate({ type: 'link.add', id: crypto.randomUUID(), fieldId: l.fieldId, fromRecord: recordId, toRecord: l.toRecord }, options);
  }
}

/**
 * A hash step's outputs, placed: a single file's `hash` is also written into its
 * manifest's `hashes` map under its algorithm (`{ kind: 'file', size, hashes: { xxh3 } }`);
 * a set's `member_hashes` go beside the members of the manifest — the record's
 * CURRENT one when it has it, else the unit's fresh one. An md5 run after an xxh3
 * sits BESIDE it; the older single `hash` slot is left as it was. A record whose
 * manifest has no `stat` yet (made before Nov 23, 2026) is given the fresh one in
 * the same write, so the hash is tied to the size and date it was read at.
 * The manifest is written through the field the FILESYSTEM step maps, since the
 * hash step has no manifest output of its own. Pure.
 */
export function withHashes(outputs: Record<string, unknown>, unit: Unit, current: unknown): Record<string, unknown> {
  const out = { ...outputs };
  const members = out.member_hashes as Array<{ path: string; hash: string }> | undefined;
  delete out.member_hashes;
  const base = (current && typeof current === 'object' ? current : unit.manifest) as Record<string, unknown>;
  const add = (thing: Record<string, unknown>, hash: string) => ({ ...thing, hashes: { ...(thing.hashes as Record<string, string> | undefined), [hash.split(':')[0]]: hash } });
  const fresh = (unit.manifest as Record<string, unknown> | undefined)?.stat;
  const stat = base.stat === undefined && fresh !== undefined ? { stat: fresh } : {};
  if (typeof out.hash === 'string' && base.kind === 'file') out.manifest = { ...add(base, out.hash), ...stat };
  else if (members?.length && Array.isArray(base.members)) {
    const byPath = new Map(members.map((m) => [m.path, m.hash]));
    out.manifest = { ...base, members: (base.members as Array<Record<string, unknown>>).map((m) => (byPath.has(String(m.path)) ? add(m, byPath.get(String(m.path))!) : m)), ...stat };
  }
  return out;
}
/** Where a hash is written: the Manifest field the filesystem step maps, and nowhere else (contract/tools.ts). */
const hashMap = (manifestKey: string | undefined) => new Map<string, string>(manifestKey ? [['manifest', manifestKey]] : []);

/**
 * Why a hash that was computed could not be put into the record's manifest, in
 * words the person can act on — or null when it could. `current` is the record's
 * stored manifest; `unit` is what the shell found at the path just now. Pure.
 */
export function hashPlacementProblem(placed: Record<string, unknown>, unit: Unit, current: unknown): string | null {
  if (placed.manifest !== undefined) return null;
  const kind = (k: unknown) => String(k ?? 'file').replace('_', ' ');
  const stored = current && typeof current === 'object' ? (current as { kind?: string }).kind : undefined;
  const found = (unit.manifest as { kind?: string } | undefined)?.kind ?? unit.kind;
  if (found === 'sequence') return 'an image sequence is not hashed';
  if (stored && stored !== found) return `the record's manifest describes a ${kind(stored)}, but what is at its path now is a ${kind(found)} — drop the file onto the record to replace its file info`;
  return 'the hash came back empty (an empty folder?)';
}

/**
 * Outputs → the `data` a record.create/update takes, through the table's mapping.
 * Unmapped outputs are dropped silently (the table has no column for them); a
 * mapped value the field would refuse is dropped and NAMED, so the person learns
 * their select is missing a choice rather than finding a blank cell.
 */
export function mappedData(outputs: Record<string, unknown>, map: Map<string, string>, fields: FieldRow[]): { data: Record<string, unknown>; skipped: string[] } {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const data: Record<string, unknown> = {};
  const skipped: string[] = [];
  for (const [out, raw] of Object.entries(outputs)) {
    const key = map.get(out);
    if (key === undefined || raw === undefined || raw === null) continue;
    const field = byKey.get(key);
    if (!field) continue;
    // A tag read off a file can carry NULs (a C string's padding); the database
    // cannot store one (contract/values.ts). They mean nothing: taken out, not refused.
    const value = typeof raw === 'string' && raw.includes('\u0000') ? raw.replace(/\u0000/g, '') : raw;
    if (value === '' && raw !== '') continue;
    const problem = validateValue(field as never, value);
    if (problem) skipped.push(`${field.name}: ${problem}`); else data[key] = value;
  }
  return { data, skipped };
}

/* ── the run ──────────────────────────────────────────────────────────────── */

export interface DropTarget {
  /** The grid: files go into this table; `onto` is the row under the pointer, if any. */
  tableId?: string;
  /** The canvas: files become cards here; `onto` is the card under the pointer, if any. */
  canvas?: { id: string; clientX: number; clientY: number;
             place: (records: RecordRow[], clientX: number, clientY: number, options: MutateOptions) => void };
  /** The record under the pointer — a card, a grid row — when the drop was ONTO one. */
  onto?: { recordId: string; tableId: string } | null;
}

export interface DropContext {
  store: Store;
  createRecord: (tableId: string, data: Record<string, unknown>, id: string, context: { defaults?: Array<{ tableId: string; recordId: string }> }, options: MutateOptions) => string;
  /** The canvas's active defaults (the bar), when dropping there. */
  defaults?: Array<{ tableId: string; recordId: string }>;
  /** Open a record in the tray — what every conflict offers, without leaving the view. */
  openRecord?: (recordId: string) => void;
  /** What to call a record in a dialog or notice. */
  labelOf?: (recordId: string) => string;
}

/**
 * What a drop came to. `refused` names a record that flashed the drop away (too many
 * files onto one record). `handled`: the units this drop is FINISHED with — each
 * became a record, updated one, or was found to be the record it was dropped on.
 * A unit that was skipped, refused or cancelled is not in it (the Incoming tray
 * keeps those: `runIncomingDrop`).
 */
export interface DropOutcome { refused?: string; handled?: Unit[] }

/**
 * Where a drop's units and their analyzers' outputs COME FROM. Two sources, one set
 * of rules (`runUnits`):
 *
 *   the desktop client   the shell classifies the dropped paths and runs each
 *                        program when asked (`runFileDrop`)
 *   the Incoming tray    a helper already did both, on the computer the files are
 *                        on, and sent the answers with the unit (`runIncomingDrop`)
 */
export type Analyze = (unit: Unit, analyzer: string) => Promise<{ outputs: Record<string, unknown> }>;

const enabledTables = (store: Store) => [...store.state.tables.values()]
  .filter((t) => (t.tools as Partial<TablesTools> | undefined)?.file_drop && (!t.kind || t.kind === 'records'))
  .sort((a, b) => a.position - b.position);

/** Which table takes this drop, or null (with the reason already shown). */
async function chooseTable(store: Store, target: DropTarget): Promise<string | null> {
  const enabled = enabledTables(store);
  if (target.onto) {
    if (enabled.some((t) => t.id === target.onto!.tableId)) return target.onto.tableId;
    notice(`File drop is not enabled on that record's table`, 'warn');
    return null;
  }
  if (target.tableId) {
    if (enabled.some((t) => t.id === target.tableId)) return target.tableId;
    notice(`File drop is not enabled on this table — turn it on under ⚙ Table settings → Desktop tools`, 'warn');
    return null;
  }
  if (!enabled.length) { notice(`No table has File drop enabled yet — ⚙ Table settings → Desktop tools on the table the files belong in`, 'warn'); return null; }
  if (enabled.length === 1) return enabled[0].id;
  const r = await askFull({ title: 'Which table?', noText: true, okText: 'Add',
    select: { label: 'Files become records of', options: enabled.map((t) => ({ value: t.id, label: t.name })), initial: enabled[0].id } });
  return r?.choice ?? null;
}

const DIFFERENCE_WORDS: Record<string, string> = { kind: 'kind', files: 'file count', size: 'size', modified: 'modified date' };
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const kindWord = (k: string) => k.replace('_', ' ');

/**
 * A file dropped onto a record, as the dialog shows it: both sides row by row —
 * name, path, size, modified, and the kind / file count when they say anything —
 * the rows that differ marked, and one line saying what it adds up to. Sizes are
 * given to the byte when they differ, since two files can both be "12.4 GB".
 * Pure (the date is formatted in the local time zone).
 */
export function comparisonTable(before: { name: string; path: string; print: Fingerprint | null }, after: { name: string; path: string; print: Fingerprint | null }, cmp: Comparison): CompareTable {
  const a = before.print, b = after.print;
  const differs = new Set<string>(cmp.differs);
  const size = (f: Fingerprint | null) => (f?.bytes === null || f?.bytes === undefined ? 'not recorded' : differs.has('size') ? `${formatBytes(f.bytes)} (${f.bytes.toLocaleString('en-US')} bytes)` : formatBytes(f.bytes));
  const modified = (f: Fingerprint | null) => (f?.modified === null || f?.modified === undefined ? 'not recorded' : formatModified(f.modified));
  const rows: CompareTable['rows'] = [
    { label: 'Name', cells: [before.name || '(none)', after.name], differs: before.name !== after.name },
    { label: 'Path', cells: [before.path || '(no path)', after.path], differs: before.path !== after.path },
  ];
  if (differs.has('kind')) rows.push({ label: 'Kind', cells: [a ? kindWord(a.kind) : '—', b ? kindWord(b.kind) : '—'], differs: true });
  if (differs.has('files') || (a?.files ?? 1) > 1 || (b?.files ?? 1) > 1) rows.push({ label: 'Files', cells: [a?.files?.toLocaleString('en-US') ?? 'not recorded', b?.files?.toLocaleString('en-US') ?? 'not recorded'], differs: differs.has('files') });
  rows.push({ label: 'Size', cells: [size(a), size(b)], differs: differs.has('size') });
  rows.push({ label: 'Modified', cells: [modified(a), modified(b)], differs: differs.has('modified') });
  const text = cmp.verdict === 'same' ? 'Same size and modified date — this looks like the same file, moved or renamed.'
    : cmp.verdict === 'same-size' ? `Same size. ${a?.modified === null || a?.modified === undefined ? 'This record has no modified date to compare (it was made before dates were kept)' : 'The dropped file has no modified date to compare'}, so this is by size alone.`
    : cmp.verdict === 'differs' ? `A different file: the ${list(cmp.differs.map((d) => DIFFERENCE_WORDS[d]))} ${cmp.differs.length === 1 ? 'differs' : 'differ'}.`
    : !a ? 'This record has no manifest to compare with.' : 'This record has no size to compare with.';
  return { head: ['This record', 'Dropped'], rows, verdict: { text, tone: looksSame(cmp) ? 'same' : 'differs' } };
}

/**
 * The rules of a drop (the owner, Oct 18 — no path history, nothing invisible;
 * Nov 23 — matched by size and date, never by a hash):
 *
 *   ON EMPTY SPACE (the grid, the canvas between cards): a file whose path is
 *   already a record of the table is NOT touched — it is skipped and the person
 *   is told, with the record to open. Everything else becomes a new record.
 *
 *   ONTO A RECORD (one file only; more flash the card and do nothing): the file's
 *   fingerprint — size and modified date, and the file count of a set — is compared
 *   with the record's (contract/fingerprint.ts). A stat; nothing is read.
 *
 *     same path, same size and date   "nothing to update". No dialog.
 *     anything else                   ONE dialog, both sides row by row, what
 *                                     differs marked — and the person decides:
 *
 *       looks the same (another path)   "Update path?" → the name and path follow;
 *                                       details and hashes are kept; no recipe.
 *       differs, or cannot be told      "Replace file info?" → every field the
 *                                       recipe writes is cleared and it runs
 *                                       again; the manifest is the new file's, so
 *                                       the old file's hashes go with it.
 *
 *   Never silent: size and date are evidence, not proof, and a drop onto a record
 *   is already a deliberate gesture — one Enter is cheap. A path already held by
 *   ANOTHER record is refused with that record to open, so two records never
 *   claim one file.
 */
export function runFileDrop(ctx: DropContext, paths: string[], target: DropTarget): Promise<DropOutcome> {
  return runUnits(ctx, () => invoke<Unit[]>('classify', { paths }), (unit, analyzer) => invoke<{ outputs: Record<string, unknown> }>('analyze', { unit, analyzer }), target);
}

/**
 * Items from the INCOMING TRAY (contract/incoming.ts, client/incoming.ts) dropped
 * on a table, a canvas or a record: the same rules as a file dropped there in the
 * desktop client, with nothing asked of any shell — the helper classified and
 * probed each file where it lives, and the item carries the answers. The recipe,
 * the vocabulary and the mapping are applied HERE, now, by the table it landed on.
 *
 * `placed`: the ids of the items this drop is finished with, for the tray to let go
 * of. An item that was skipped (its path is already a record), refused or cancelled
 * stays in the tray.
 *
 * An analyzer the table's recipe wants and the helper did not run (ffprobe missing
 * on that computer, or a kind of file it does not probe) is said per file, exactly
 * as a failed probe is in the desktop client; the record is still made.
 */
export async function runIncomingDrop(ctx: DropContext, items: IncomingRow[], target: DropTarget): Promise<{ refused?: string; placed: string[] }> {
  const byUnit = new Map<Unit, IncomingRow>(items.map((i) => [i.unit, i]));
  const analyze: Analyze = async (unit, analyzer) => {
    const item = byUnit.get(unit);
    const outputs = item?.outputs[analyzer];
    if (outputs) return { outputs };
    throw item?.errors[analyzer] ?? `the helper on ${item?.host || 'that computer'} did not run it on this file`;
  };
  const r = await runUnits(ctx, async () => items.map((i) => i.unit), analyze, target);
  return { refused: r.refused, placed: (r.handled ?? []).flatMap((u) => byUnit.get(u)?.id ?? []) };
}

/** The rules above, for units from either source (`Analyze`). */
export async function runUnits(ctx: DropContext, classify: () => Promise<Unit[]>, analyze: Analyze, target: DropTarget): Promise<DropOutcome> {
  const { store } = ctx;
  const tableId = await chooseTable(store, target);
  if (!tableId) return {};
  const table = store.state.tables.get(tableId)!;
  const recipe: Recipe = (table.tools as TablesTools).file_drop!;
  const fields = fieldsOf(store.state, tableId);
  const steps = stepsOf(recipe).map((step) => ({ step, map: resolveMap(step, fields) }));
  const pathKey = steps.find((s) => s.step.analyzer === 'filesystem')?.map.get('path');
  if (!pathKey) { notice(`File drop on ${table.name}: its Path output is mapped to a field that no longer exists`, 'error'); return {}; }
  const manifestKey = steps.find((s) => s.step.analyzer === 'filesystem')?.map.get('manifest');
  if (!manifestKey) notice(`File drop on ${table.name}: no Manifest field is mapped, so a file's size and date are not kept and a file dropped onto a record cannot be compared with it — map one in ⚙ Table settings → Desktop tools`, 'warn');
  // A MANUAL step is the record's to ask for (`runManualStep`), not the drop's.
  // A step with nothing to write is skipped. (`stepsOf` leaves out any hash step a
  // stored recipe still carries: nothing is hashed at a drop.)
  const applying = (u: Unit) => steps.filter(({ step, map }) => map.size > 0 && !isManual(step) && stepApplies(step, u));
  const labelOf = ctx.labelOf ?? ((id: string) => String(store.state.records.get(id)?.data[pathKey] ?? id));

  let units: Unit[];
  try { units = await classify(); }
  catch (e) { notice(`file drop: ${String(e)}`, 'error'); return {}; }
  if (!units.length) { notice('nothing droppable in that (empty folder?)', 'warn'); return {}; }

  await store.loadTable(tableId);
  // The vocabulary tables the recipe links into (Containers, Codecs…): their rows
  // are what the canonical names are resolved against, so they have to be here.
  await loadVocabularyTables(store, recipe, fields);
  const rowsOf = vocabRowsOf(store);
  const tableNameOf = (id: string) => store.state.tables.get(id)?.name ?? 'the target table';
  const byPath = new Map<string, RecordRow>();
  for (const r of recordsOf(store.state, tableId)) { const p = r.data[pathKey]; if (typeof p === 'string') byPath.set(p, r); }

  /* ── onto a record ── */
  const onto = target.onto && target.onto.tableId === tableId ? store.state.records.get(target.onto.recordId) : undefined;
  if (onto) {
    if (units.length !== 1) { notice(`Only one file can replace a record — ${units.length} were dropped onto ${labelOf(onto.id)}`, 'warn'); return { refused: onto.id }; }
    const u = units[0];
    const holder = byPath.get(u.path);
    if (holder && holder.id !== onto.id) {
      notice(`${u.name} is already the file of another ${table.name} record — a path belongs to one record`, 'warn', [{ id: holder.id, label: labelOf(holder.id) }]);
      return {};
    }
    const recorded = manifestKey ? (Manifest.safeParse(onto.data[manifestKey]).data ?? null) : null;
    const dropped = Manifest.safeParse(u.manifest).data ?? null;
    const cmp = compareFingerprints(recorded, dropped);
    const current = String(onto.data[pathKey] ?? '');
    const fs = steps.find((s) => s.step.analyzer === 'filesystem')!;
    if (cmp.verdict === 'same' && current === u.path) { notice(`${u.name}: nothing to update — same path, size and modified date as this record`); return { handled: [u] }; }
    // Looks the same AND sits somewhere else: a move or a rename. (The same path
    // with only a size to go by is offered as a Replace — a refresh is the one
    // thing dropping a file onto its own record can be asking for.)
    const moved = looksSame(cmp) && current !== u.path;
    const compare = comparisonTable(
      { name: String(onto.data[fs.map.get('name') ?? ''] ?? labelOf(onto.id)), path: current, print: fingerprintOf(recorded) },
      { name: u.name, path: u.path, print: fingerprintOf(dropped) }, cmp);
    const ok = await confirmDialog(moved
      ? { title: 'Update path?', okText: 'Update path', compare, body: 'Update path changes this record\'s name and path. Its details and hashes are kept, and everything else — status, notes, links.' }
      : { title: 'Replace file info?', okText: 'Replace', danger: true, compare, body: 'Replace reads the file\'s details again and keeps everything else — status, notes, links. Hashes are cleared: they describe the file that was here before.' });
    if (!ok) return {};
    if (!store.state.records.has(onto.id)) return {};
    if (moved) {
      // The path and name follow; the manifest keeps its hashes and takes the dropped file's stat (a record from before dates were kept gets its date here).
      const m = mappedData(immediateOutputs('filesystem', u), fs.map, fields);
      const raw = manifestKey ? onto.data[manifestKey] : undefined;
      if (manifestKey && dropped?.stat && raw && typeof raw === 'object') m.data[manifestKey] = { ...(raw as Record<string, unknown>), stat: dropped.stat };
      else delete m.data[manifestKey ?? '\0'];
      store.mutate({ type: 'record.update', id: onto.id, set: m.data, unset: [] }, VIA);
      notice(`${labelOf(onto.id)}: path updated to ${u.path}`);
      return { handled: [u] };
    }
    if (!store.state.records.has(onto.id)) return {};
    // ── one synchronous run: clear what the recipe owns, write what is known now ──
    const data: Record<string, unknown> = {};
    const allSkipped: string[] = [];
    for (const { step, map } of applying(u)) {
      if (!IMMEDIATE.has(step.analyzer)) continue;
      const m = mappedData(immediateOutputs(step.analyzer, u), map, fields);
      Object.assign(data, m.data); allSkipped.push(...m.skipped);
    }
    const owned = new Set<string>();
    for (const { map } of steps) for (const key of map.values()) owned.add(key);
    const unset = [...owned].filter((k) => !(k in data) && onto.data[k] !== undefined);
    store.mutate({ type: 'record.update', id: onto.id, set: data, unset }, VIA);
    for (const f of vocabularyLinkFields(recipe, fields)) {
      for (const x of store.state.links.values()) if (x.field_id === f.id && x.from_record === onto.id) store.mutate({ type: 'link.remove', fieldId: f.id, fromRecord: onto.id, toRecord: x.to_record }, VIA);
    }
    // ── end of the undo step ──
    notice(`${u.name}: file info replaced on ${labelOf(onto.id)}`);
    for (const sk of new Set(allSkipped)) notice(`not written — ${sk}`, 'warn');
    await followUp(store, [{ id: onto.id, unit: u }], applying, fields, rowsOf, tableNameOf, analyze);
    return { handled: [u] };
  }

  /* ── on empty space ── */
  const existing = units.filter((u) => byPath.has(u.path));
  const creates = units.filter((u) => !byPath.has(u.path));
  if (existing.length && !creates.length && units.length === 1) {
    const r = byPath.get(existing[0].path)!;
    const open = await confirmDialog({ title: `Already in ${table.name}`, okText: 'Open', cancelText: 'Close',
      body: `${existing[0].name} is already a record of ${table.name}:\n  ${labelOf(r.id)}\n  ${existing[0].path}\n\nTo update that record with this file, drop the file onto it.` });
    if (open) ctx.openRecord?.(r.id);
    return {};
  }
  if (creates.length > ASK_ABOVE) {
    const ok = await confirmDialog({ title: `Create ${creates.length} records?`, body: `${units.length} items were dropped (${creates.length} new). One Ctrl+Z undoes them all.`, okText: `Create ${creates.length}` });
    if (!ok) return {};
  }

  // ── stage 2: one synchronous run from here to the end of the loop ──
  const made: RecordRow[] = [];
  const touched: Array<{ id: string; unit: Unit }> = [];
  const allSkipped: string[] = [];
  for (const u of creates) {
    const data: Record<string, unknown> = {};
    for (const { step, map } of applying(u)) {
      if (!IMMEDIATE.has(step.analyzer)) continue;
      const m = mappedData(immediateOutputs(step.analyzer, u), map, fields);
      Object.assign(data, m.data); allSkipped.push(...m.skipped);
    }
    const id = crypto.randomUUID();
    ctx.createRecord(tableId, data, id, { defaults: ctx.defaults }, VIA);
    const row = store.state.records.get(id);
    if (row) made.push(row);
    touched.push({ id, unit: u });
  }
  if (target.canvas && made.length) target.canvas.place(made, target.canvas.clientX, target.canvas.clientY, VIA);
  // ── end of the undo step ──

  if (made.length) notice(`File drop → ${table.name}: ${made.length} new`);
  if (existing.length) {
    notice(`${existing.length === 1 ? `${existing[0].name} is` : `${existing.length} files are`} already in ${table.name} — not added again. To update a record with its file, drop the file onto it.`, 'warn',
      existing.map((u) => ({ id: byPath.get(u.path)!.id, label: labelOf(byPath.get(u.path)!.id) })));
  }
  for (const s of new Set(allSkipped)) notice(`not written — ${s}`, 'warn');
  await followUp(store, touched, applying, fields, rowsOf, tableNameOf, analyze);
  return { handled: touched.map((t) => t.unit) };
}

/**
 * Stage 3: the analyzers that run a program (ffprobe), each its own small update,
 * not undoable — file by file, in recipe order. Nothing here reads a whole file:
 * no hash runs at a drop (the owner, Nov 23), so twenty files have their details
 * in seconds and nothing waits behind a 100 GB read.
 */
async function followUp(store: Store, touched: Array<{ id: string; unit: Unit }>, applying: (u: Unit) => Array<{ step: Step; map: Map<string, string> }>,
                        fields: FieldRow[], rowsOf: RowsOf, tableNameOf: (id: string) => string, analyze: Analyze) {
  const run = async (id: string, unit: Unit, step: Step, map: Map<string, string>) => {
    if (!store.state.records.has(id)) return;   // undone meanwhile: write nothing
    const a = analyzerOf(step.analyzer);
    jobs.set(id, { label: a?.program ?? a?.name ?? step.analyzer, manual: false });
    try {
      const raw = await analyze(unit, step.analyzer);
      const { outputs, unknown, raws } = withVocabulary(step.analyzer, raw.outputs as Record<string, unknown>, unit);
      const routed = routeLinks(outputs, raws, map, fields, rowsOf, tableNameOf);
      const { data, skipped } = mappedData(routed.outputs, map, fields);
      if (store.state.records.has(id)) {
        if (Object.keys(data).length) store.mutate({ type: 'record.update', id, set: data, unset: [] }, FOLLOW_UP);
        writeLinks(store, id, routed.links, FOLLOW_UP);
      }
      for (const sk of skipped) notice(`${unit.name}: not written — ${sk}`, 'warn');
      for (const u of routed.unresolved) notice(`${unit.name}: not linked — ${u.message}`, 'warn');
      // Only worth saying when the table wanted the canonical name — and a link
      // field has already had its say above (an alias may even have resolved it).
      const linked = new Set(routed.links.map((l) => l.fieldId)), said = new Set(routed.unresolved.map((u) => u.key));
      for (const u of unknown) if (map.has(u.key) && !said.has(u.key) && !linked.has(fields.find((f) => f.key === map.get(u.key))?.id ?? '')) notice(`${unit.name}: not written — ${u.message}`, 'warn');
    } catch (e) {
      notice(`${unit.name}: ${a?.name ?? step.analyzer} — ${String(e)}`, 'error');
    }
    jobs.delete(id);
  };
  for (const { id, unit } of touched) {
    for (const { step, map } of applying(unit)) if (!IMMEDIATE.has(step.analyzer)) await run(id, unit, step, map);
  }
}

/* ── a manual step, from the record ──────────────────────────────────────── */

const recipeOf = (store: Store, tableId: string): Recipe | undefined => (store.state.tables.get(tableId)?.tools as Partial<TablesTools> | undefined)?.file_drop;
/** The KEY of the field the filesystem step maps an output to (`path`, `manifest`), or undefined. */
function filesystemKey(store: Store, tableId: string, output: string): string | undefined {
  const fs = recipeOf(store, tableId)?.steps.find((s) => s.analyzer === 'filesystem');
  return fs ? resolveMap(fs, fieldsOf(store.state, tableId)).get(output) : undefined;
}
export const pathKeyOf = (store: Store, tableId: string) => filesystemKey(store, tableId, 'path');

/** The recipe's manual steps on this table — what the record offers to run. */
export function manualSteps(store: Store, tableId: string): Array<{ index: number; step: Step; name: string }> {
  const recipe = recipeOf(store, tableId);
  if (!recipe) return [];
  // Not the waveform's: its ▶ sits on the Waveform field itself (`waveformStep`).
  return recipe.steps.flatMap((step, index) => (isManual(step) && !step.analyzer.startsWith('hash-') && step.analyzer !== 'waveform' && Object.keys(step.map).length ? [{ index, step, name: analyzerOf(step.analyzer)?.name ?? step.analyzer }] : []));
}

/**
 * WHICH unit at its path a record is, for `analyze_path`. A folder is not an
 * identity: three mixes delivered as mono WAVs in one folder are three records
 * with the same path, and so are two sequences in one folder — and the shell,
 * classifying the folder afresh, would otherwise take the first for all of them
 * (a 5.1's record got the stereo's waveform, Dec 22). The record's own manifest
 * tells them apart: a channel set's member paths, a sequence's pattern. Undefined
 * for a plain file, a package, or a record with no manifest — then the path is all
 * there is, as before.
 */
export function whichUnit(store: Store, recordId: string): { members?: string[]; pattern?: string } | undefined {
  const record = store.state.records.get(recordId);
  const key = record && filesystemKey(store, record.table_id, 'manifest');
  const m = key ? Manifest.safeParse(record!.data[key]).data : undefined;
  if (m?.kind === 'channel_set') return { members: m.members.map((x) => x.path) };
  if (m?.kind === 'sequence') return { pattern: m.pattern };
  return undefined;
}

/**
 * The recipe step that writes a waveform into THIS field — what the field's own
 * ▶ in the record tray runs (`runManualStep`) — or null when no step does.
 */
export function waveformStep(store: Store, tableId: string, fieldId: string): number | null {
  const i = recipeOf(store, tableId)?.steps.findIndex((s) => s.analyzer === 'waveform' && s.map.waveform === fieldId) ?? -1;
  return i >= 0 ? i : null;
}
/** Why this desktop app cannot draw a waveform, or null: an older build, or no ffmpeg on the machine. */
export function waveformUnavailable(): string | null {
  const a = available.value?.analyzers;
  if (!a || !('waveform' in a)) return 'this desktop app is older than the waveform tool — rebuild it (npm run desktop:install)';
  return a.waveform === null ? 'ffmpeg was not found on this computer (ffprobe alone cannot decode audio)' : null;
}
/** The record's audio layout, as the ffprobe step of the table's recipe maps it — what names a waveform's lanes. */
export function audioLayoutOf(store: Store, recordId: string): AudioLayout | null {
  const record = store.state.records.get(recordId);
  const probe = record && recipeOf(store, record.table_id)?.steps.find((s) => s.analyzer === 'ffprobe');
  const key = probe ? resolveMap(probe, fieldsOf(store.state, record!.table_id)).get('audio_layout') : undefined;
  return (key && AudioLayout.safeParse(record!.data[key]).data) || null;
}
/** The record's manifest `stat` (size, date, file count), for `waveIsStale`. */
export function manifestStatOf(store: Store, recordId: string): { files: number; bytes: number; modified?: number } | null {
  const record = store.state.records.get(recordId);
  const key = record && filesystemKey(store, record.table_id, 'manifest');
  return (key && Manifest.safeParse(record!.data[key]).data?.stat) || null;
}

/**
 * The checksums this table's records offer to run by hand — md5, xxh3 and sha256,
 * on EVERY File-drop table with a Manifest field to keep them in. Nothing to
 * enable (contract/tools.ts). The only way a file is ever hashed.
 */
export function checksumsOf(store: Store, tableId: string): Array<{ algo: string; name: string }> {
  if (!recipeOf(store, tableId) || !filesystemKey(store, tableId, 'manifest')) return [];
  return CHECKSUMS.map((algo) => ({ algo, name: algo }));
}

/**
 * Where the ▶ buttons live in the record tray: the Manifest field the recipe maps
 * (a checksum lands there), else the first field a manual step writes.
 */
export function manualHomeField(store: Store, tableId: string): string | null {
  const fields = fieldsOf(store.state, tableId);
  const manifestKey = filesystemKey(store, tableId, 'manifest');
  const byKey = fields.find((f) => f.key === manifestKey);
  if (byKey) return byKey.id;
  for (const m of manualSteps(store, tableId)) { const id = Object.values(m.step.map).find((x) => fields.some((f) => f.id === x)); if (id) return id; }
  return null;
}

/**
 * Run ONE manual step of the table's recipe on one record, from its path — the
 * ▶ beside the path in the record tray. The shell classifies the path afresh and
 * runs the analyzer (`analyze_path`; for a file not dropped this session it asks
 * the person in a native dialog first). One undoable `record.update`: a hash asked
 * for by hand is a deliberate change, not a drop's follow-up.
 */
export async function runManualStep(store: Store, recordId: string, stepIndex: number): Promise<void> {
  const record = store.state.records.get(recordId);
  if (!record) return;
  const table = store.state.tables.get(record.table_id);
  const recipe = (table?.tools as Partial<TablesTools> | undefined)?.file_drop;
  const step = recipe?.steps[stepIndex];
  if (!table || !recipe || !step || step.analyzer.startsWith('hash-')) { notice('That step is no longer in the recipe', 'warn'); return; }
  const fields = fieldsOf(store.state, record.table_id);
  const steps = recipe.steps.map((st) => ({ step: st, map: resolveMap(st, fields) }));
  const pathKey = steps.find((s) => s.step.analyzer === 'filesystem')?.map.get('path');
  const path = pathKey ? record.data[pathKey] : undefined;
  if (typeof path !== 'string' || !path) { notice('This record has no path to run it on', 'warn'); return; }
  const map = resolveMap(step, fields);
  const a = analyzerOf(step.analyzer);
  const label = a?.name ?? step.analyzer;
  jobs.set(recordId, { label: a?.program ?? label, manual: true });
  try {
    await loadVocabularyTables(store, { steps: [step] }, fields);
    // A waveform reads all of the file's audio: on the hash line (one long read at a
    // time; progress and cancel in the sidebar footer), not straight to the shell.
    const long = MANUAL_ONLY.has(step.analyzer);
    if (long) { const why = waveformUnavailable(); if (why) { notice(`${label} — ${why}`, 'warn'); return; } }
    const which = whichUnit(store, recordId);
    const r = long
      ? await runHash({ kind: 'path', path, analyzer: step.analyzer, which }, { recordId, name: path.split('/').pop() ?? path, total: 0, label }) as { unit: Unit; outputs: Record<string, unknown> }
      : await invoke<{ unit: Unit; outputs: Record<string, unknown> }>('analyze_path', { path, analyzer: step.analyzer, ...(which ? { which } : {}) });
    if (!stepApplies(step, r.unit)) { notice(`${r.unit.name}: ${label} does not run on ${r.unit.media} ${r.unit.kind.replace('_', ' ')}s (the step's "runs on")`, 'warn'); return; }
    const { outputs, unknown, raws } = withVocabulary(step.analyzer, r.outputs, r.unit);
    const routed = routeLinks(outputs, raws, map, fields, vocabRowsOf(store), (id) => store.state.tables.get(id)?.name ?? 'the target table');
    const { data, skipped } = mappedData(routed.outputs, map, fields);
    if ((Object.keys(data).length || routed.links.length) && store.state.records.has(recordId)) {
      if (Object.keys(data).length) store.mutate({ type: 'record.update', id: recordId, set: data, unset: [] }, VIA);
      writeLinks(store, recordId, routed.links, VIA);
      notice(`${r.unit.name}: ${label} done`);
    }
    else if (!skipped.length && !routed.unresolved.length) notice(`${r.unit.name}: ${label} produced nothing for this table's fields`, 'warn');
    for (const sk of skipped) notice(`${r.unit.name}: not written — ${sk}`, 'warn');
    for (const u of routed.unresolved) notice(`${r.unit.name}: not linked — ${u.message}`, 'warn');
    const said = new Set(routed.unresolved.map((u) => u.key)), linked = new Set(routed.links.map((l) => l.fieldId));
    for (const u of unknown) if (map.has(u.key) && !said.has(u.key) && !linked.has(fields.find((f) => f.key === map.get(u.key))?.id ?? '')) notice(`${r.unit.name}: not written — ${u.message}`, 'warn');
  } catch (e) { if (!/cancelled/.test(String(e))) notice(`${label} — ${String(e)}`, 'error'); }
  finally { jobs.delete(recordId); }
}

/**
 * Why a checksum must not be stored: the file at the record's path is no longer
 * the one the record describes — its size, date or file count has changed since
 * (a re-export over the same name). Null when nothing known differs. Pure.
 */
export function changedSinceRecorded(stored: unknown, fresh: unknown): string | null {
  const cmp = compareFingerprints(Manifest.safeParse(stored).data ?? null, Manifest.safeParse(fresh).data ?? null);
  if (cmp.verdict !== 'differs' || cmp.differs.includes('kind')) return null;   // a different KIND has its own, clearer message (`hashPlacementProblem`)
  return `its ${list(cmp.differs.map((d) => DIFFERENCE_WORDS[d]))} ${cmp.differs.length === 1 ? 'has' : 'have'} changed since it was recorded`;
}

/**
 * Run ONE checksum (md5, xxh3, sha256) on one record, from its path — the ▶ on
 * its Manifest in the record tray, offered on every File-drop table. Through the
 * hash line (progress, cancel); for a file not dropped this session the shell
 * asks in a native dialog first. The result goes into the record's manifest
 * beside any other hash, as one undoable `record.update`: a checksum asked for
 * by hand is a deliberate change.
 *
 * A hash is only stored while the file still has the size and date the record
 * holds (contract/fingerprint.ts) — otherwise it would describe a file the record
 * does not. The shell checks BEFORE it reads (`expect`), so a changed file costs
 * a stat, not ten minutes; the same check is made again here on what came back,
 * for a desktop build that does not know `expect`.
 */
export async function runChecksum(store: Store, recordId: string, algo: string): Promise<void> {
  const record = store.state.records.get(recordId);
  if (!record) return;
  const pathKey = filesystemKey(store, record.table_id, 'path'), manifestKey = filesystemKey(store, record.table_id, 'manifest');
  if (!manifestKey) { notice(`${algo}: this table has no Manifest field to keep it in — map one in ⚙ Table settings → Desktop tools`, 'warn'); return; }
  const path = pathKey ? record.data[pathKey] : undefined;
  if (typeof path !== 'string' || !path) { notice('This record has no path to run it on', 'warn'); return; }
  const fields = fieldsOf(store.state, record.table_id);
  const step = hashStep(algo);
  const label = analyzerOf(step.analyzer)?.name ?? algo;
  const name = path.split('/').pop() ?? path;
  const refresh = 'Drop the file onto the record to refresh its file info, then run it again.';
  const print = fingerprintOf(Manifest.safeParse(record.data[manifestKey]).data ?? null);
  const expect = print && print.bytes !== null ? { files: print.files, bytes: print.bytes, modified: print.modified } : undefined;
  jobs.set(recordId, { label, manual: true });
  try {
    const r = await runHash({ kind: 'path', path, analyzer: step.analyzer, expect, which: whichUnit(store, recordId) }, { recordId, name, total: Number(record.data[filesystemKey(store, record.table_id, 'total_size') ?? ''] ?? 0) || 0 }) as { unit: Unit; outputs: Record<string, unknown> };
    if (!stepApplies(step, r.unit)) { notice(`${r.unit.name}: an image sequence is not hashed`, 'warn'); return; }
    const current = store.state.records.get(recordId)?.data[manifestKey];
    const placed = withHashes(r.outputs, r.unit, current);
    const problem = hashPlacementProblem(placed, r.unit, current);
    if (problem) { notice(`${r.unit.name}: ${label} not stored — ${problem}`, 'warn', [{ id: recordId, label: r.unit.name }]); return; }
    const changed = changedSinceRecorded(current, r.unit.manifest);
    if (changed) { notice(`${r.unit.name}: ${label} not stored — the file at this record's path is not the one recorded (${changed}). ${refresh}`, 'warn', [{ id: recordId, label: r.unit.name }]); return; }
    const { data, skipped } = mappedData(placed, hashMap(manifestKey), fields);
    if (Object.keys(data).length && store.state.records.has(recordId)) {
      store.mutate({ type: 'record.update', id: recordId, set: data, unset: [] }, VIA);
      notice(`${r.unit.name}: ${label} done`);
    }
    for (const sk of skipped) notice(`${r.unit.name}: not written — ${sk}`, 'warn');
  } catch (e) {
    const msg = String(e);
    // The shell's early refusal (lib.rs `analyze_path`, `expect`): nothing was read.
    const early = /changed since it was recorded/.exec(msg) ? msg.replace(/^.*?: (?=its |the )/, '') : null;
    if (early) notice(`${name}: ${label} not run — the file at this record's path is not the one recorded (${early}). ${refresh}`, 'warn', [{ id: recordId, label: name }]);
    else if (!/cancelled/.test(msg)) notice(`${label} — ${msg}`, 'error');
  }
  finally { jobs.delete(recordId); }
}
