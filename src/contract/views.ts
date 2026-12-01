/**
 * ============================================================================
 *  The view contract — what a saved grid view IS, and what it does to rows.
 * ============================================================================
 *
 *  The fourth shared contract file, and shared for the usual reason: the server
 *  validates a view's config on write with the same schema the client builds it
 *  from, so a config the grid cannot interpret can never be stored.
 *
 *  It also holds `applyView`, the pure function that turns (rows, config) into
 *  the rows a grid shows. That lives here rather than in a component because:
 *
 *  - SORTING AND FILTERING HAPPEN ON THE CLIENT, over the whole table held in
 *    the local store. The alternative — a query per view, server-side — was the
 *    first recommendation and was wrong for this codebase. The grid renders
 *    from the same store the stream and optimistic writes feed; that is why an
 *    edit shows instantly and a peer's new row simply appears. A server-side
 *    query result is a second source of truth: it needs a filter language on
 *    the wire and a "refetch on any event for this table" rule, and the client
 *    would STILL have to evaluate the filter locally to decide whether an
 *    optimistic edit keeps a row visible. One evaluator, in one place.
 *  - A pure function over plain data is testable in Node without a browser,
 *    and sort order is exactly the kind of thing that looks right and is not
 *    ("reel_10" before "reel_2"; empty cells floating to the top on descending).
 *
 *  The ceiling: whole-table loading is fine to the tens of thousands of rows
 *  (~25 MB of JSON at 50k) and not to the millions. If a table ever outgrows
 *  that, this function's semantics are the spec a server-side version must
 *  match — which is another reason they are written down and tested here.
 */

import { z } from 'zod';
import { richTextToPlain } from './richtext.js';
import { shapeOf, summarise } from './shapes.js';
import { leadsTo } from './backlinks.js';
// A CYCLE, on purpose: colorRules.ts builds its schema from FilterEntry (here) and
// evaluates with `passesFilters` (here); this file's ViewConfig holds a list of its
// rules. The `z.lazy` on `rules` is what keeps either load order from hitting an
// import before it is initialised.
import { ColorRule } from './colorRules.js';

const uuid = z.guid();

/** Column width bounds, px. Narrower than 40 hides the value; wider than 2000 is a mistake. */
export const MIN_COL_W = 40;
export const MAX_COL_W = 2000;

/**
 * Entries name fields by ID, never by key or name. A rename must not break a
 * view, and a key is only unique within a table while an id is unique, full
 * stop — so a config can be checked without knowing which table it is for.
 */
export const SortEntry = z.strictObject({
  fieldId: uuid,
  dir: z.enum(['asc', 'desc']),
});

/**
 * A closed set, deliberately small. Every op here has an obvious meaning for
 * every type it applies to; "is within the last N days" and friends can be
 * added when something needs them, and each addition is one case in `matches`.
 */
export const FILTER_OPS = [
  'contains',   // text-ish: case-insensitive substring. link: on the far label.
  'eq', 'neq',  // text, number, date, select, checkbox
  'gt', 'gte', 'lt', 'lte',   // number, date
  'has',        // multi_select: includes this choice
  'is',         // link or backlink: linked to THIS record (value = its id). Identity, where
                // `contains` is text: "Work is Episode 101" cannot also catch 1010.
  'empty', 'notEmpty',        // everything, links included
] as const;
export type FilterOp = typeof FILTER_OPS[number];

/** How each op reads in a filter line — one copy, for every filter editor. */
export const OP_LABEL: Record<FilterOp, string> = {
  contains: 'contains', eq: 'is', neq: 'is not',
  gt: '>', gte: '≥', lt: '<', lte: '≤',
  has: 'has', is: 'is', empty: 'is empty', notEmpty: 'is not empty',
};
/**
 * The table an `is` value is a record of — what a RecordSelect lists: a link's target,
 * a backlink's source table (contract/backlinks.ts `leadsTo`). Undefined for any other field.
 */
export const relationTargetOf = (
  f: { type: string; table_id: string; options?: Record<string, unknown> | null },
  getField: (id: string) => { type: string; table_id: string } | undefined,
): string | undefined => leadsTo(f, getField) ?? undefined;

export const FilterEntry = z.strictObject({
  fieldId: uuid,
  op: z.enum(FILTER_OPS),
  /** Absent for empty/notEmpty. Scalars only — a filter compares to one thing. */
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

/**
 * Filters are ANDed. No OR, no groups: that is a tree, a tree needs a tree
 * editor, and the honest use of this grid is "status is X and reel is 3".
 * If OR is ever needed, `filters` becoming a tree is a config migration, which
 * is why this is versionless today and should grow a `v` the day it changes.
 */
export const ViewConfig = z.strictObject({
  sort: z.array(SortEntry).max(8).default([]),
  filters: z.array(FilterEntry).max(32).default([]),
  /** Hidden rather than "shown": a field added later appears by default. */
  hidden: z.array(uuid).max(500).default([]),
  /**
   * Group rows by these fields, outermost first. Two levels at most: a third is
   * where a grid stops being readable and a REPORT is what is wanted.
   * OPTIONAL, not defaulted: every view already saved, and every config literal in
   * the code, predates it — absent must keep meaning "not grouped". Read it with
   * `config.groupBy ?? []`.
   */
  groupBy: z.array(uuid).max(2).optional(),
  /**
   * Present = this view is a KANBAN BOARD, not a grid. One STACK per value of
   * `fieldId`, plus "(none)"; a drag MOVES a card between them. Only SINGLE-VALUED
   * fields may make stacks, so every card is in exactly one and a drag has one
   * obvious meaning. (A first cut allowed multi-valued fields with cards in several
   * columns and a move/add setting; the owner pulled it the same day: "let's not
   * break things before we build them.")
   *
   * Which fields (VIEWS-BRIEF.md Part A, Oct 25 2026): a select (a stack per
   * choice), a link ticked "single" (a stack per target record) — and, since then,
   * any text-like or number field, one stack per distinct value: "a simple
   * horizontal canvas for searching and seeing multiple cards with data at once."
   * Dropping a card on such a stack WRITES that value.
   *
   * `hideEmpty`: draw no stack that has no cards. Absent = the field type's default
   * (`defaultHideEmpty`): off for a select, whose empty columns are the point of a
   * kanban; on for everything else. While the quick-search box is non-empty, empty
   * stacks are hidden whatever this says (`visibleColumns`).
   *
   * Filters, sort and hidden fields still apply: which cards, in what order, showing
   * what.
   */
  kanban: z.strictObject({ fieldId: uuid, hideEmpty: z.boolean().optional() }).optional(),
  /**
   * COLUMN ORDER, per view — like `hidden`, and for the same reason: two views of one
   * table are two ways of looking at it. Ids not listed follow, in schema order, so a
   * field added later appears at the end; ids that no longer exist are skipped. The
   * PRIMARY field is never moved by this: it is always the first column (see
   * `orderFields`). Schema `position` stays the DEFAULT order — the tray, cards and
   * the picker read it — and is what DEFINES the primary (contract/labels.ts), which
   * is exactly why a column drag must not write it: dragging a text column to the far
   * left would rename every record in the table.
   */
  order: z.array(uuid).max(500).optional(),
  /** Column widths in px, by field id. Absent = auto (sized by content). */
  widths: z.record(uuid, z.number().int().min(MIN_COL_W).max(MAX_COL_W)).optional(),
  /**
   * COLOUR RULES (contract/colorRules.ts): conditional colour, saved with the view
   * — "Accepted → green" is how THIS view reads the table, like its filters. Ordered;
   * first match wins per target. OPTIONAL, not defaulted, like `groupBy`: read it
   * with `config.rules ?? []`.
   */
  rules: z.array(z.lazy(() => ColorRule)).max(32).optional(),   // 32 = colorRules.ts MAX_RULES, which the cycle keeps out of reach here
});
export type ViewConfig = z.infer<typeof ViewConfig>;

export const EMPTY_VIEW: ViewConfig = { sort: [], filters: [], hidden: [] };

/* ────────────────────────────────────────────────────────────────────────────
 *  applyView
 * ──────────────────────────────────────────────────────────────────────────*/

export interface ViewField {
  id: string; key: string; type: string;
  options?: Record<string, unknown> | null;
}
export interface ViewRecord { id: string; data: Record<string, unknown> }

/**
 * Link AND lookup fields hold nothing in `record.data` — a link is rows in
 * `links`, a lookup is computed from them (contract/lookups.ts). The caller
 * supplies their text — far-end labels for a link, looked-up values for a lookup
 * — so this file needs no knowledge of the store. Returning [] for everything is
 * legal and just makes them "empty".
 */
export type LinkLabels = (recordId: string, fieldId: string) => string[];
/**
 * For a link / backlink field: the IDS behind the labels — a link's targets, a
 * backlink's sources (a junction column's: the other ends). Grouping needs both;
 * the `is` op compares records, not text, so it needs these — optional, and without
 * them `is` is inert (filters nothing), as a half-built filter is, never "hide all".
 */
export type LinkIds = (recordId: string, fieldId: string) => readonly string[];

/** Which ops make sense for which type — the filter builder reads this too. */
export function opsFor(type: string): FilterOp[] {
  switch (type) {
    case 'number':
    case 'date':         return ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'empty', 'notEmpty'];
    case 'checkbox':     return ['eq'];
    case 'select':       return ['eq', 'neq', 'empty', 'notEmpty'];
    case 'multi_select': return ['has', 'empty', 'notEmpty'];
    // A link and a backlink are the two faces of one relation: the same ops, both ways.
    case 'link':
    case 'backlink':     return ['is', 'contains', 'empty', 'notEmpty'];
    case 'lookup':
    case 'rich_text':    return ['contains', 'empty', 'notEmpty'];
    case 'attachment':   return ['empty', 'notEmpty'];
    // Matched on its one-line SUMMARY ("4 tracks / 12 ch (5.1, 2.0…)"): "contains 5.1" works.
    case 'structured':   return ['contains', 'empty', 'notEmpty'];
    default:             return ['contains', 'eq', 'neq', 'empty', 'notEmpty'];
  }
}

/** Value comes from the `links` callback rather than from record.data. */
const isDerived = (f: ViewField) => f.type === 'link' || f.type === 'lookup' || f.type === 'backlink';

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || v === ''
    || (Array.isArray(v) && v.length === 0);
}

const lower = (v: unknown) => String(v).toLowerCase();

function matches(
  rec: ViewRecord, field: ViewField,
  f: z.infer<typeof FilterEntry>, links: LinkLabels, linkIds?: LinkIds,
): boolean {
  if (isDerived(field)) {
    const labels = links(rec.id, field.id);
    if (f.op === 'empty') return labels.length === 0;
    if (f.op === 'notEmpty') return labels.length > 0;
    if (f.op === 'is') {
      if ((field.type !== 'link' && field.type !== 'backlink') || !linkIds || typeof f.value !== 'string') return true;
      return linkIds(rec.id, field.id).includes(f.value);
    }
    if (f.op === 'contains') {
      const needle = lower(f.value ?? '');
      return labels.some((l) => lower(l).includes(needle));
    }
    return true;   // an op that means nothing for links filters nothing
  }

  // A rich text value is a document; everything below compares its TEXT.
  const v = field.type === 'rich_text' ? richTextToPlain(rec.data[field.key])
    : field.type === 'structured' ? summarise(shapeOf(field), rec.data[field.key], true)
    : rec.data[field.key];

  // A checkbox never holds "empty" as a distinct visible state in the grid — an
  // unset checkbox renders unticked — so `eq false` matches unset too.
  // Otherwise "show me everything not approved" would hide every row nobody has
  // touched, which is precisely the rows that question is about.
  if (field.type === 'checkbox') {
    return f.op === 'eq' ? (v === true) === (f.value === true) : true;
  }

  if (f.op === 'empty') return isEmpty(v);
  if (f.op === 'notEmpty') return !isEmpty(v);
  if (f.op === 'is') return true;   // means nothing off a link field

  // Every remaining op compares against a value. An empty cell has none, so it
  // fails all of them EXCEPT neq — "status is not done" should include rows
  // with no status, for the same reason as the checkbox rule above.
  if (isEmpty(v)) return f.op === 'neq';
  if (f.value === undefined) return true;   // half-built filter: inert, not "hide all"

  switch (f.op) {
    case 'contains': return lower(v).includes(lower(f.value));
    case 'has':      return Array.isArray(v) && v.includes(f.value);
    case 'eq':
    case 'neq': {
      const same = field.type === 'number'
        ? Number(v) === Number(f.value)
        : lower(v) === lower(f.value);
      return f.op === 'eq' ? same : !same;
    }
    default: {
      // gt/gte/lt/lte. Dates are YYYY-MM-DD strings (see values.ts), which sort
      // correctly AS strings — no Date parsing, so no timezone can shift a day.
      const [a, b] = field.type === 'number'
        ? [Number(v), Number(f.value)]
        : [String(v), String(f.value)];
      if (f.op === 'gt') return a > b;
      if (f.op === 'gte') return a >= b;
      if (f.op === 'lt') return a < b;
      return a <= b;
    }
  }
}

/**
 * Does this record pass EVERY one of these filters — the reading `applyView` uses,
 * for anything else that asks the same question of a record (a colour rule,
 * contract/colorRules.ts). Entries naming a field that no longer exists are ignored,
 * as in `applyView`: a deleted field never bricks a rule, and its undo revives it.
 */
export function passesFilters(
  rec: ViewRecord, fields: ReadonlyMap<string, ViewField>, filters: readonly z.infer<typeof FilterEntry>[],
  links: LinkLabels = () => [], linkIds?: LinkIds,
): boolean {
  for (const f of filters) {
    const field = fields.get(f.fieldId);
    if (field && !matches(rec, field, f, links, linkIds)) return false;
  }
  return true;
}

/**
 * `numeric: true` is the point: it is natural sort, so "reel_2" < "reel_10" and
 * "v9" < "v10". For a database whose rows are largely filenames and versions,
 * plain lexicographic order is wrong on nearly every table.
 */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compare(a: unknown, b: unknown, field: ViewField): number {
  switch (field.type) {
    case 'number':   return Number(a) - Number(b);
    case 'checkbox': return Number(a === true) - Number(b === true);
    case 'select': {
      // By position in the configured choices, not alphabetically: a status
      // column sorts todo → doing → done, the order its owner wrote them in.
      const choices = Array.isArray(field.options?.choices) ? field.options!.choices as unknown[] : [];
      const ia = choices.indexOf(a), ib = choices.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== ib) return ia === -1 ? 1 : -1;   // off-list values after listed ones
      return collator.compare(String(a), String(b));
    }
    case 'attachment':
      return (a as unknown[]).length - (b as unknown[]).length;
    case 'multi_select':
      return collator.compare((a as unknown[]).join(', '), (b as unknown[]).join(', '));
    default:
      return collator.compare(String(a), String(b));
  }
}

/**
 * Filter, then sort. Pure: same inputs, same output, inputs untouched.
 *
 * Three behaviours worth knowing, each deliberate:
 *
 * - **Entries naming a field that no longer exists are ignored**, not errors.
 *   `field.delete` does not rewrite view configs, which means undoing the delete
 *   brings the sort/filter back to life for free — and means a view can never be
 *   bricked by a schema change.
 * - **Empty cells sort LAST in both directions.** Descending is not "reverse
 *   everything": nobody sorting by due date wants the undated rows first. It is
 *   also what keeps a freshly added blank row at the bottom of a sorted grid
 *   instead of teleporting to the top mid-typing.
 * - **The sort is stable over the incoming order**, which the store keeps as
 *   creation order. Ties — and the no-sort case — read oldest first.
 */
export function applyView<R extends ViewRecord>(
  records: R[], fields: ViewField[], config: ViewConfig,
  links: LinkLabels = () => [], linkIds?: LinkIds,
): R[] {
  const byId = new Map(fields.map((f) => [f.id, f]));

  const filters = config.filters
    .map((f) => ({ f, field: byId.get(f.fieldId) }))
    .filter((x): x is { f: typeof x.f; field: ViewField } => !!x.field);
  const sorts = config.sort
    .map((s) => ({ s, field: byId.get(s.fieldId) }))
    .filter((x): x is { s: typeof x.s; field: ViewField } => !!x.field);

  let out = filters.length
    ? records.filter((r) => filters.every(({ f, field }) => matches(r, field, f, links, linkIds)))
    : records.slice();

  if (sorts.length) {
    const valueOf = (r: R, field: ViewField): unknown =>
      isDerived(field) ? links(r.id, field.id).join(', ')
        : field.type === 'rich_text' ? richTextToPlain(r.data[field.key])
        : field.type === 'structured' ? summarise(shapeOf(field), r.data[field.key], true)
        : r.data[field.key];

    // Decorate with the original index so ties are broken explicitly rather than
    // by trusting the engine's sort stability.
    out = out
      .map((r, i) => ({ r, i }))
      .sort((x, y) => {
        for (const { s, field } of sorts) {
          const a = valueOf(x.r, field), b = valueOf(y.r, field);
          const ea = isEmpty(a), eb = isEmpty(b);
          if (ea || eb) {
            if (ea && eb) continue;
            return ea ? 1 : -1;               // empties last, regardless of dir
          }
          // Derived values are already text; natural collation orders "1920" before
          // "3840" and "v9" before "v10", which covers looked-up numbers well enough.
          const f = isDerived(field) ? { ...field, type: 'text' } : field;
          const c = compare(a, b, f);
          if (c !== 0) return s.dir === 'asc' ? c : -c;
        }
        return x.i - y.i;
      })
      .map((x) => x.r);
  }
  return out;
}

/* ────────────────────────────────────────────────────────────────────────────
 *  Column order
 * ──────────────────────────────────────────────────────────────────────────*/

/**
 * The table's fields (given in SCHEMA order) as the view's columns: the primary
 * first, then the fields named in `order` in that sequence, then everything the
 * view has never arranged, in schema order. Pure, and it never drops a field —
 * hiding is `hidden`'s job. Fields it returns are the same objects it was given.
 */
export function orderFields<F extends { id: string }>(
  fields: readonly F[], order: readonly string[] | undefined, primaryId?: string,
): F[] {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const out: F[] = [];
  const seen = new Set<string>();
  const take = (id: string) => { const f = byId.get(id); if (f && !seen.has(id)) { seen.add(id); out.push(f); } };
  if (primaryId) take(primaryId);
  for (const id of order ?? []) take(id);
  for (const f of fields) take(f.id);
  return out;
}

/**
 * The `order` to save after moving `fieldId` to index `to` among `columns` (the
 * list `orderFields` returned). Returns every id, in the new arrangement, so
 * hidden fields keep their place too. The primary cannot be moved and nothing
 * can be moved before it; such a move returns the order unchanged.
 */
export function moveColumn(
  columns: readonly { id: string }[], fieldId: string, to: number, primaryId?: string,
): string[] {
  const ids = columns.map((c) => c.id);
  const from = ids.indexOf(fieldId);
  const floor = primaryId && ids[0] === primaryId ? 1 : 0;
  const dest = Math.max(floor, Math.min(ids.length - 1, to));
  if (from === -1 || from < floor || dest === from) return ids;
  ids.splice(from, 1);
  ids.splice(dest, 0, fieldId);
  return ids;
}

/**
 * The quick-search box: ephemeral, never stored in a view. Matches any visible
 * scalar value or link label. Separate from `filters` because it is a different
 * gesture — "find that file" rather than "this view shows only QC failures".
 */
export function quickSearch<R extends ViewRecord>(
  records: R[], fields: ViewField[], query: string,
  links: LinkLabels = () => [],
): R[] {
  const q = query.trim().toLowerCase();
  if (!q) return records;
  return records.filter((r) => fields.some((f) => {
    if (isDerived(f)) return links(r.id, f.id).some((l) => l.toLowerCase().includes(q));
    const raw = r.data[f.key];
    const v = f.type === 'rich_text' ? richTextToPlain(raw) : f.type === 'attachment' ? ''
      : f.type === 'structured' ? summarise(shapeOf(f), raw, true) : raw;
    if (isEmpty(v) || typeof v === 'boolean') return false;
    return (Array.isArray(v) ? v.join(' ') : String(v)).toLowerCase().includes(q);
  }));
}

/* ────────────────────────────────────────────────────────────────────────────
 *  Grouping
 *
 *  `groupRows` turns an already-filtered, already-sorted list into the flat list a
 *  grid draws: group HEADERS interleaved with ROWS. Shared, like applyView, so
 *  anything else that needs "these records, grouped" (a report, the desktop
 *  client) groups exactly as the grid does.
 *
 *  A record is in ONE group per level. For a field that can hold several values
 *  (a link to two works, a multi-select), the group is the COMBINATION — "Ep 101,
 *  Ep 102" — not one group per value. That is Airtable's rule, and it is the one
 *  that keeps a record from appearing twice in one grid (which would break
 *  selection, numbering and "N records"). It also gives "add a record to this
 *  group" an exact meaning: the new record gets that combination.
 *
 *  Groups are ordered by their label, naturally ("Ep 2" before "Ep 10"); the empty
 *  group — records with no value — is always last, as empty cells are in a sort.
 *  Within a group, rows keep the order they arrived in: the view's sort.
 * ──────────────────────────────────────────────────────────────────────────*/

/** What a group stands for, so a record added inside it can be given the same value. */
export type GroupValue =
  | { kind: 'empty' }
  | { kind: 'links'; ids: string[] }          // a link field: link the new record to these
  | { kind: 'value'; value: unknown }         // a stored value: set it on the new record
  | { kind: 'derived' };                      // lookup / backlink: read-only, nothing to set

export interface GroupHeader {
  kind: 'group';
  /** 0 = outermost. */
  level: number;
  fieldId: string;
  /** Unique within the list: the path of group keys from the outermost level. */
  path: string;
  label: string;
  value: GroupValue;
  /** Records under this header, at any depth. */
  count: number;
}
export interface GroupedRow<R> { kind: 'row'; record: R; /** Headers this row sits under, outermost first. */ path: string }
export type GridItem<R> = GroupHeader | GroupedRow<R>;

const EMPTY_LABEL = '(empty)';

function groupKeyOf<R extends ViewRecord>(
  r: R, f: ViewField, links: LinkLabels, linkIds: LinkIds,
): { key: string; label: string; value: GroupValue } {
  if (f.type === 'link' || f.type === 'backlink' || f.type === 'lookup') {
    const labels = links(r.id, f.id);
    if (!labels.length) return { key: '\u0000', label: EMPTY_LABEL, value: { kind: 'empty' } };
    // A group is a SET: the order the links were made in is not part of it. So the
    // label is sorted, and the key is the record IDS (sorted) — two records holding
    // the same works in a different order are one group, and a renamed work does not
    // split it. Both faces of a relation: a backlink is keyed the same way (Dec 1 —
    // it was keyed by its labels in link order, and split). A lookup has no ids, and
    // a backlink whose ids were not supplied falls back to its sorted labels.
    const label = [...labels].sort(collator.compare).join(', ');
    const ids = f.type === 'lookup' ? [] : [...linkIds(r.id, f.id)].sort();
    if (f.type === 'link') return { key: 'l:' + ids.join(','), label, value: { kind: 'links', ids } };
    const sortedLabels = [...labels].sort(collator.compare);
    return { key: ids.length ? 'k:' + ids.join(',') : 'd:' + sortedLabels.join('\u0001'), label, value: { kind: 'derived' } };
  }
  const v = r.data[f.key];
  if (f.type === 'checkbox') return { key: v === true ? 'b:1' : 'b:0', label: v === true ? 'checked' : 'unchecked', value: { kind: 'value', value: v === true } };
  if (isEmpty(v)) return { key: '\u0000', label: EMPTY_LABEL, value: { kind: 'empty' } };
  if (f.type === 'rich_text') { const t = richTextToPlain(v).split('\n', 1)[0]; return { key: 'd:' + t, label: t || EMPTY_LABEL, value: { kind: 'derived' } }; }
  if (Array.isArray(v)) {
    const list = [...(v as unknown[])].map(String).sort(collator.compare);
    return { key: 'm:' + list.join('\u0001'), label: list.join(', '), value: { kind: 'value', value: list } };
  }
  return { key: 'v:' + String(v), label: String(v), value: { kind: 'value', value: v } };
}

export function groupRows<R extends ViewRecord>(
  records: R[], fields: ViewField[], groupBy: string[],
  links: LinkLabels = () => [], linkIds: LinkIds = () => [],
  /** Paths of collapsed groups: their headers stay, their contents go. */
  collapsed: ReadonlySet<string> = new Set(),
): GridItem<R>[] {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const levels = groupBy.map((id) => byId.get(id)).filter((f): f is ViewField => !!f);   // a deleted field is skipped
  if (!levels.length) return records.map((record) => ({ kind: 'row' as const, record, path: '' }));

  const out: GridItem<R>[] = [];
  const walk = (recs: R[], level: number, parentPath: string) => {
    if (level === levels.length) { for (const record of recs) out.push({ kind: 'row', record, path: parentPath }); return; }
    const f = levels[level];
    const buckets = new Map<string, { label: string; value: GroupValue; recs: R[] }>();
    for (const r of recs) {
      const g = groupKeyOf(r, f, links, linkIds);
      const b = buckets.get(g.key);
      if (b) b.recs.push(r); else buckets.set(g.key, { label: g.label, value: g.value, recs: [r] });
    }
    const ordered = [...buckets.entries()].sort(([ka, a], [kb, b]) =>
      (ka === '\u0000' ? 1 : 0) - (kb === '\u0000' ? 1 : 0) || collator.compare(a.label, b.label));
    for (const [key, b] of ordered) {
      const path = parentPath ? `${parentPath}\u0002${key}` : key;
      out.push({ kind: 'group', level, fieldId: f.id, path, label: b.label, value: b.value, count: b.recs.length });
      if (!collapsed.has(path)) walk(b.recs, level + 1, path);
    }
  };
  walk(records, 0, '');
  return out;
}

/** Every header above a row (or header) at `path`, outermost first — what a record added there inherits. */
export function ancestorsOf<R>(items: GridItem<R>[], path: string): GroupHeader[] {
  const want = new Set<string>();
  const parts = path.split('\u0002');
  for (let i = 1; i <= parts.length; i++) want.add(parts.slice(0, i).join('\u0002'));
  return items.filter((it): it is GroupHeader => it.kind === 'group' && want.has(it.path)).sort((a, b) => a.level - b.level);
}

/* ────────────────────────────────────────────────────────────────────────────
 *  Kanban columns
 * ──────────────────────────────────────────────────────────────────────────*/

/**
 * Field types whose stacks are DERIVED from the values the records hold — one per
 * distinct value — rather than from a fixed list (a select's choices, a link's
 * target records).
 */
const VALUE_STACK_TYPES = new Set(['text', 'number', 'file_path', 'dimensions']);

/** Which fields may make a board's stacks: single-valued ones (see `kanban` above). */
export const canMakeColumns = (f: ViewField): boolean =>
  f.type === 'select' || (f.type === 'link' && f.options?.single === true) || VALUE_STACK_TYPES.has(f.type);

/**
 * The field a NEW board stacks by: a select if there is one, then a single link,
 * then whatever else can. (Stacking a fresh board by the primary text field would
 * give one stack per record — technically a board, never what anyone wanted.)
 */
export function defaultColumnField<F extends ViewField>(fields: F[]): F | undefined {
  const ok = fields.filter(canMakeColumns);
  return ok.find((f) => f.type === 'select') ?? ok.find((f) => f.type === 'link') ?? ok[0];
}

/** `kanban.hideEmpty` when the view says nothing: off for a select, on otherwise. */
export const defaultHideEmpty = (f: ViewField): boolean => f.type !== 'select';

export interface KanbanColumn<R> {
  key: string;
  label: string;
  /** How to put a record IN this column (what a drop or a "+" writes). `derived` never occurs here. */
  value: GroupValue;
  records: R[];
}

/** A text-like value as a stack sees it: trimmed; blank = no value. Numbers as they are. */
function stackValue(f: ViewField, v: unknown): string | number | undefined {
  if (isEmpty(v)) return undefined;
  if (f.type === 'number') return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  const t = String(v).trim();
  return t === '' ? undefined : t;
}

/**
 * The columns of a board over `field`, "(none)" always last. Every record lands in
 * exactly one column.
 *
 *  - A SELECT: its CHOICES, in their order, empty ones too (a column is a place to
 *    drop things). A value that is no longer a choice (renamed, removed) still gets
 *    a column, so nothing disappears.
 *  - A "single" LINK: its target records, in the `targets` order given (the caller
 *    decides — usually by label). A record that somehow still has several links
 *    (linked before the field was ticked single) is shown under the first.
 *  - TEXT-LIKE / NUMBER: one column per distinct value — text trimmed and compared
 *    exactly (case counts), numbers numerically — taken from `universe` (default:
 *    `records`). Text sorts as people read it ("ep2" before "ep10"), numbers by
 *    value. The caller passes as `universe` the records the view lets through
 *    BEFORE the quick search, so a search narrows the cards without inventing or
 *    losing stacks, and a filtered board never shows stacks from outside its filter.
 */
export function kanbanColumns<R extends ViewRecord>(
  records: R[], field: ViewField, linkIds: LinkIds,
  targets: Array<{ id: string; label: string }> = [],
  universe?: R[],
): KanbanColumn<R>[] {
  const cols = new Map<string, KanbanColumn<R>>();
  const col = (key: string, label: string, value: GroupValue) => { if (!cols.has(key)) cols.set(key, { key, label, value, records: [] }); return cols.get(key)!; };
  const byValue = VALUE_STACK_TYPES.has(field.type);
  if (field.type === 'select') {
    for (const c of (field.options?.choices as string[] | undefined) ?? []) col('v:' + c, c, { kind: 'value', value: c });
  } else if (field.type === 'link') {
    for (const t of targets) col('l:' + t.id, t.label, { kind: 'links', ids: [t.id] });
  } else if (byValue) {
    const seen = new Map<string, string | number>();
    for (const r of universe ?? records) { const v = stackValue(field, r.data[field.key]); if (v !== undefined) seen.set(String(v), v); }
    const vals = [...seen.values()].sort((a, b) => (typeof a === 'number' && typeof b === 'number'
      ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true })));
    // The column keeps the value ITSELF — a number stays a number when a drop writes it.
    for (const v of vals) col('v:' + String(v), String(v), { kind: 'value', value: v });
  }
  const none = col('\u0000', '(none)', { kind: 'empty' });

  for (const r of records) {
    const v = r.data[field.key];
    let key: string | undefined;
    if (field.type === 'link') { const id = linkIds(r.id, field.id)[0]; if (id && cols.has('l:' + id)) key = 'l:' + id; }
    else if (byValue) { const sv = stackValue(field, v); if (sv !== undefined) key = 'v:' + String(sv); }
    else if (!isEmpty(v)) key = 'v:' + String(v);
    const home = key ? (cols.get(key) ?? col(key, key.slice(2), { kind: 'value', value: key.slice(2) })) : none;
    home.records.push(r);
  }
  const out = [...cols.values()];
  return [...out.filter((c) => c !== none), none];
}

/**
 * Which columns a board DRAWS. A column with cards is always drawn. An empty one is
 * drawn only when `hideEmpty` is off AND nothing is being searched for: a search is
 * "show me where X is", and a column where it is not is noise.
 */
export function visibleColumns<R>(cols: KanbanColumn<R>[], o: { hideEmpty: boolean; searching: boolean }): KanbanColumn<R>[] {
  return cols.filter((c) => c.records.length > 0 || (!o.hideEmpty && !o.searching));
}

/** Whether a field can hold only ONE value — then a board drag is always a move, and a picker replaces. */
export const isSingleValued = (f: ViewField): boolean =>
  f.type === 'select' || f.type === 'checkbox' || (f.type === 'link' && f.options?.single === true) || VALUE_STACK_TYPES.has(f.type);
