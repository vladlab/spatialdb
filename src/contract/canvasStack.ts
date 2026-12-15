/**
 * ============================================================================
 *  A STACK on a canvas — a saved view, placed.
 * ============================================================================
 *
 *  "All the deliverables of Episode 101, here, in a column — and when one is added
 *  next week, it appears." A stack is a TABLE plus a FILTER (and a sort), drawn as a
 *  labelled well on the canvas with the matching records' cards inside it, in
 *  order. It is the grid's own filter contract (views.ts), so there is no second
 *  query language: a stack can say anything a view can, and a typo is a filter
 *  line you can read, not a search you cannot.
 *
 *  THE RULES, each one pinned by test/stacks.ts:
 *
 *  - ONE PLACEMENT PER RECORD, still. A card is on a canvas once (001_schema.sql),
 *    either by hand or inside a stack — its placement's `style.stack` names which.
 *    So a stack never duplicates a card you placed yourself; it BADGES it ("2
 *    placed elsewhere") and offers to gather them. Nothing moves until you say so:
 *    a card you put somewhere on purpose does not jump into a column because a
 *    filter happened to match it.
 *  - NEW TO THE CANVAS → IN. A matching record with no card here at all is placed
 *    into the stack, by the client, without an undo step (undoing it would only
 *    have it placed again). That is the point of the thing.
 *  - STOPS MATCHING → STAYS, DIMMED. Un-assign a deliverable and its card is not
 *    thrown off the canvas (you may have notes on it, arrows to it): it goes to
 *    the bottom of the stack marked "no longer matches", until cleared or dragged
 *    out — where it becomes a card placed by hand.
 *  - DRAG OUT = placed by hand (the stack badges it again). DRAG IN = the record
 *    is given what the filter asks for, when the filter is something a drop can
 *    satisfy: every line an `is` on a link field. Anything else is refused with a
 *    flash — a stack cannot make a record's status "QC Rejected" by being dropped
 *    on, and should not pretend to.
 *  - A CAP. A stack over an unfiltered Files table would place 5,000 cards; it
 *    stops at STACK_MAX and says so. Narrow the filter.
 *  - PREVIEW BEFORE COMMIT. The editor shows what the filter matches NOW — how many
 *    are new to the canvas, how many are already placed — before the stack exists.
 *
 *  Stacks live in the canvas's config (canvasConfig.ts `stacks`), beside its card
 *  fields and defaults: a property of the board, shared, replaced whole on update.
 *  No migration — every saved config predates them, and `optional` reads as none.
 */

import { z } from 'zod';
import { applyView, FilterEntry, SortEntry, type LinkIds, type LinkLabels, type ViewField, type ViewRecord } from './views.js';

const uuid = z.guid();

export const STACK_MAX = 200;
export const STACK_MIN_W = 256;
export const STACK_MAX_W = 2000;

export const StackDef = z.strictObject({
  id: uuid,
  tableId: uuid,
  /** A name of the person's own. Absent: the stack is labelled by what it filters for (`describeStack`). */
  name: z.string().max(80).optional(),
  filters: z.array(FilterEntry).max(32).default([]),
  sort: z.array(SortEntry).max(8).default([]),
  x: z.number(),
  y: z.number(),
  /** Null = as wide as its widest card wants (cardLayout `defaultCardWidth`); a number is a hand resize. */
  w: z.number().min(STACK_MIN_W).max(STACK_MAX_W).nullable().default(null),
  collapsed: z.boolean().default(false),
});
export type StackDef = z.infer<typeof StackDef>;

/* ── geometry ──────────────────────────────────────────────────────────────── */

export const STACK_HEAD_H = 40;   // the label bar of an UNNAMED stack: its table, then what it filters for
export const STACK_NAMED_HEAD_H = 28;   // a NAMED stack's bar is its name, one line — the filter is in its menu
export const headHeightOf = (stack: { name?: string }) => (stack.name ? STACK_NAMED_HEAD_H : STACK_HEAD_H);
export const STACK_PAD = 8;       // around the column of cards
export const STACK_GAP = 8;       // between cards
export const STACK_EMPTY_H = 36;  // the "nothing matches" line, when there are no cards

export interface StackCard { recordId: string; /** The card's height at the stack's card width. */ h: number; /** Its own default width — what the stack is as wide as, with no `w` of its own. */ w: number }
export interface StackLayout { rect: { x: number; y: number; w: number; h: number }; /** The stack's card width. */ cardW: number; cards: Map<string, { x: number; y: number; w: number }> }

/**
 * Where everything in a stack is. Cards sit in a column under the label bar, in
 * the order given (`stackCensus` decides it: matching first in sort order, then the
 * stale), all at the stack's card width. Pure arithmetic over the cards' heights,
 * like cardLayout.ts: arrows and selection work from these numbers.
 */
/** The width of a stack's CARDS: its own width less padding, or its widest card's default. A card's height depends on it (its title wraps), so it is asked before the layout. */
export function stackCardWidth(stack: Pick<StackDef, 'w'>, cardWidths: number[]): number {
  return Math.max(STACK_MIN_W, stack.w ?? Math.max(STACK_MIN_W, ...cardWidths.map((w) => w + 2 * STACK_PAD))) - 2 * STACK_PAD;
}

export function stackLayout(stack: Pick<StackDef, 'x' | 'y' | 'w' | 'collapsed'> & { name?: string }, cards: StackCard[]): StackLayout {
  const cardW = stackCardWidth(stack, cards.map((c) => c.w));
  const w = cardW + 2 * STACK_PAD;
  const out = new Map<string, { x: number; y: number; w: number }>();
  const headH = headHeightOf(stack);
  let y = stack.y + headH;
  if (stack.collapsed) return { rect: { x: stack.x, y: stack.y, w, h: headH }, cardW, cards: out };
  if (!cards.length) return { rect: { x: stack.x, y: stack.y, w, h: headH + STACK_EMPTY_H }, cardW, cards: out };
  y += STACK_PAD;
  for (const c of cards) {
    out.set(c.recordId, { x: stack.x + STACK_PAD, y, w: cardW });
    y += c.h + STACK_GAP;
  }
  return { rect: { x: stack.x, y: stack.y, w, h: y - STACK_GAP + STACK_PAD - stack.y }, cardW, cards: out };
}

/* ── who belongs ───────────────────────────────────────────────────────────── */

export interface StackCensus {
  /** Every record the filter matches, in the stack's order — capped at STACK_MAX. */
  matching: string[];
  /** How many the filter matched before the cap. */
  total: number;
  /** Matching, placed in THIS stack. */
  inStack: string[];
  /** Matching, placed on the canvas by hand (or in another stack): badged, gatherable. */
  elsewhere: string[];
  /** Matching, not on the canvas at all: what the client places into the stack. */
  missing: string[];
  /** In this stack, but no longer matching: shown dimmed at the bottom. */
  stale: string[];
  /** The order the stack draws: `inStack` then `stale`. */
  order: string[];
}

/**
 * The stack's view of the world, from the table's records and the canvas's
 * placements. `placedIn` says where a record's card is: this stack's id, another
 * stack's, '' for by hand, undefined for not on the canvas.
 */
export function stackCensus<R extends ViewRecord>(
  stack: Pick<StackDef, 'id' | 'filters' | 'sort'>, records: R[], fields: ViewField[],
  placedIn: (recordId: string) => string | undefined,
  links: LinkLabels = () => [], linkIds?: LinkIds,
): StackCensus {
  const all = applyView(records, fields, { sort: stack.sort, filters: stack.filters, hidden: [] }, links, linkIds);
  const matching = all.slice(0, STACK_MAX).map((r) => r.id);
  const matched = new Set(matching);
  const inStack: string[] = [], elsewhere: string[] = [], missing: string[] = [];
  for (const id of matching) {
    const at = placedIn(id);
    if (at === stack.id) inStack.push(id); else if (at === undefined) missing.push(id); else elsewhere.push(id);
  }
  const stale = records.filter((r) => !matched.has(r.id) && placedIn(r.id) === stack.id).map((r) => r.id);
  return { matching, total: all.length, inStack, elsewhere, missing, stale, order: [...inStack, ...stale] };
}

/* ── what a drop into the stack can do ─────────────────────────────────────── */

/**
 * A card dropped into the stack: the links its filter asks for, IF every line of
 * the filter is "<link> is <record>" (and the card is of the stack's table). Null
 * otherwise — the drop is refused, because a stack cannot give a record a status
 * or a date by being dropped on, and must not look as if it could.
 *
 * A line on a BACKLINK is the same relation read from the other end: the link is
 * written on the filter's record, pointing at the dropped one (`back`).
 */
export interface DropLink { fieldId: string; recordId: string; /** The link field is on `recordId`'s table: write it there, pointing at the dropped record. */ back?: boolean }
export function stackDropLinks(stack: Pick<StackDef, 'tableId' | 'filters'>, fields: Array<ViewField & { table_id?: string }>, droppedTable: string): DropLink[] | null {
  if (droppedTable !== stack.tableId || !stack.filters.length) return null;
  const out: DropLink[] = [];
  for (const f of stack.filters) {
    const field = fields.find((x) => x.id === f.fieldId);
    if (!field || f.op !== 'is' || typeof f.value !== 'string') return null;
    if (field.type === 'link') { out.push({ fieldId: f.fieldId, recordId: f.value }); continue; }
    if (field.type === 'backlink') {
      const src = fields.find((x) => x.id === field.options?.source_field_id);
      if (!src || src.type !== 'link') return null;
      out.push({ fieldId: src.id, recordId: f.value, back: true });
      continue;
    }
    return null;
  }
  return out;
}

/* ── the record a stack is ABOUT, and the stacks a record can deal out ─────── */

/**
 * "The files of THIS batch." A stack whose whole filter is one "<link> is <record>"
 * line is about that record: its bar wears the record as a pill (so the stack leads
 * back to it), a second "stack its files here" from the same card goes to the stack
 * that is already there, and files dropped into it are linked to the record. DERIVED
 * from the filter, never stored — a stack made by hand in the editor with that one
 * line is the same thing as one dealt from a card's menu.
 */
export function stackAbout(stack: Pick<StackDef, 'filters'>, fields: ViewField[]): { fieldId: string; recordId: string } | null {
  if (stack.filters.length !== 1) return null;
  const f = stack.filters[0], field = fields.find((x) => x.id === f.fieldId);
  if (!field || f.op !== 'is' || typeof f.value !== 'string' || (field.type !== 'link' && field.type !== 'backlink')) return null;
  return { fieldId: f.fieldId, recordId: f.value };
}

/**
 * What a card of `tableId` can deal out as a stack: one offer per relation it has a
 * face of. `via` is the field ON THE CARD's table (its name is what the menu says:
 * "Stack its Files here"); `fieldId` is the other face, on the stack's table, which
 * the stack's filter reads. A one-way link has no far face to filter on, so it offers
 * nothing — make it two-way first. A relation that can only ever give ONE card is not
 * offered either (a single link from the card; a backlink of a single-target link): the
 * pill on the card already says it. Junction tables are never stacked (as the editor).
 */
export interface StackOffer { via: string; tableId: string; fieldId: string }
type OfferField = ViewField & { table_id: string };
export function stackOffers(tableId: string, fields: OfferField[], isJunction: (tableId: string) => boolean = () => false): StackOffer[] {
  const out: StackOffer[] = [];
  for (const f of fields) {
    if (f.table_id !== tableId) continue;
    if (f.type === 'link') {
      if (f.options?.single === true) continue;
      const back = fields.find((b) => b.type === 'backlink' && b.options?.source_field_id === f.id);
      if (back && !isJunction(back.table_id)) out.push({ via: f.id, tableId: back.table_id, fieldId: back.id });
    } else if (f.type === 'backlink') {
      const src = fields.find((x) => x.id === f.options?.source_field_id);
      if (src && src.type === 'link' && src.options?.single_target !== true && !isJunction(src.table_id)) out.push({ via: f.id, tableId: src.table_id, fieldId: src.id });
    }
  }
  return out;
}

/* ── what the canvas already says ──────────────────────────────────────────── */

/**
 * THE CANVAS'S CONTEXT, as filter lines: "Project is Duke", "Work is Ep 101" — what a
 * record made on this canvas would be linked to (the project scope, the defaults bar,
 * the canvas's own record), said as a stack of some table would have to say it
 * (canvasConfig.ts `stackContextFilters` works them out). A NEW stack starts with them
 * already in its filter, as ordinary stored lines: a stack never changes what it shows
 * because someone switched the scope or edited the bar.
 *
 * `specificFilters` is the other half: the lines of a stack that are NOT the canvas's
 * context — what its bar reads aloud, since the rest is true of everything here. A
 * stack that is nothing but context keeps all its lines (a bar must say something).
 * Derived by comparing lines, never stored: a context line that stops being the
 * canvas's (the scope moved on) is simply read aloud again.
 */
type Line = z.infer<typeof FilterEntry>;
const sameLine = (a: Line, b: Line) => a.fieldId === b.fieldId && a.op === b.op && a.value === b.value;
export const isContextLine = (f: Line, context: Line[]) => context.some((c) => sameLine(c, f));
export function specificFilters(filters: Line[], context: Line[]): Line[] {
  const rest = filters.filter((f) => !isContextLine(f, context));
  return rest.length ? rest : filters;
}

/* ── the label ─────────────────────────────────────────────────────────────── */

const OP_TEXT: Record<string, string> = {
  contains: 'contains', eq: 'is', neq: 'is not', gt: '>', gte: '≥', lt: '<', lte: '≤', has: 'has', is: 'is', empty: 'is empty', notEmpty: 'is not empty',
};

/**
 * "Work is Episode 101 · Status is not Done" — the filter, read aloud, for the
 * stack's label bar and the editor. With no filter: "every record" (and the cap
 * will have something to say).
 */
export function describeFilters(
  filters: z.infer<typeof FilterEntry>[], fieldName: (id: string) => string | undefined, recordLabel: (id: string) => string,
): string {
  if (!filters.length) return 'every record';
  return filters.map((f) => {
    const name = fieldName(f.fieldId) ?? '?';
    const op = OP_TEXT[f.op] ?? f.op;
    if (f.op === 'empty' || f.op === 'notEmpty') return `${name} ${op}`;
    if (f.value === undefined) return `${name} ${op} …`;
    const v = f.op === 'is' && typeof f.value === 'string' ? recordLabel(f.value) : typeof f.value === 'boolean' ? (f.value ? 'ticked' : 'not ticked') : String(f.value);
    return `${name} ${op} ${v}`;
  }).join(' · ');
}
