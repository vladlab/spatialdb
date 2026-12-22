/**
 * ============================================================================
 *  The label contract — what a record is CALLED.
 * ============================================================================
 *
 *  A link chip, a canvas card's title, a row in the link picker and the tray all
 *  need one short string for a record. The rule:
 *
 *      A RECORD IS NAMED BY ITS TABLE'S PRIMARY FIELD, and the primary field is
 *      THE FIRST FIELD, by position, that holds a plain value.
 *
 *  Shared, because the server labels records too — the far ends of links to
 *  tables the client has not loaded (`labels` in GET …/records) — and a chip must
 *  not change its text the moment its table finishes loading.
 *
 *  What this replaced: "`data.name` if present, else the first non-empty string
 *  in `data`". Two things wrong with it. "First" meant first KEY, and jsonb does
 *  not preserve key order (it sorts by length, then bytes), so a record with no
 *  `name` could be labelled by one value before a reload and another after. And
 *  it was unexplainable: nobody could say which column names a record, or change
 *  it. Field POSITION is stored, ordered, user-controlled, and already streamed.
 *
 *  Why "first field" rather than a `primary_field_id` column: it needs no
 *  migration, no new mutation, no new undo capture, and it cannot dangle — there
 *  is no id to point at a deleted field. "Make this the primary field" is "move
 *  it first", which the schema could already express. It is also Airtable's rule,
 *  which is the model this app's owner already has in his head.
 *
 *  A NOTE CAN BE THE NAME (Dec 21 2026). Some tables hold things with no name to
 *  type — a Notes table is only its note. A rich text field (a canvas note is one)
 *  may be the primary field like any other: move it first. Its records are then
 *  called by the note's FIRST LINE, computed here and never stored, so the name
 *  follows the note as it is edited and nobody types a title to keep in step.
 */

import { isSystemKey } from './systemFields.js';
import { richTextFirstLine } from './richtext.js';

/** Types whose value reads as a name. Links, checkboxes and sets do not. */
export const LABEL_TYPES: ReadonlySet<string> =
  new Set(['text', 'long_text', 'number', 'date', 'select', 'file_path', 'dimensions']);

/** Types that can be a table's PRIMARY field: the plain ones, and a note — named by its first line. */
export const PRIMARY_TYPES: ReadonlySet<string> = new Set([...LABEL_TYPES, 'rich_text']);
/** The longest a note's first line runs as a name; past it, "…". */
export const NOTE_LABEL_MAX = 80;

export interface LabelField { key: string; type: string; position: number; name: string }

/**
 * THE ordering of fields, used everywhere fields are listed. Position, then
 * name — positions can tie (seeded data and scripted creates sit at 0), and a
 * tie broken differently on client and server would pick different primaries.
 * Plain code-point comparison, not localeCompare: the server may not share the
 * browser's locale, and "same answer everywhere" beats "correct for Swedish".
 */
export function compareFields(a: LabelField, b: LabelField): number {
  return a.position - b.position || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** The key of a table's primary field, given that table's fields (any order). */
export function primaryKeyOf(fields: LabelField[]): string | undefined {
  return [...fields].sort(compareFields).find((f) => PRIMARY_TYPES.has(f.type))?.key;
}

/**
 * The label. `fallback` is for a record whose primary cell is empty — callers
 * pass something that at least distinguishes it (the client uses a short id).
 */
export function labelFrom(data: unknown, primaryKey: string | undefined, fallback: string): string {
  const v = primaryKey ? (data as Record<string, unknown> | null)?.[primaryKey] : undefined;
  if (v !== null && typeof v === 'object') {
    // A note: its first line. (No other primary type stores an object.)
    const line = richTextFirstLine(v);
    return line === '' ? fallback : line.length > NOTE_LABEL_MAX ? `${line.slice(0, NOTE_LABEL_MAX - 1).trimEnd()}…` : line;
  }
  return v === undefined || v === null || v === '' ? fallback : String(v);
}

/**
 * The REST of a record on one line, for a search result — "ProRes 4444 XQ · UHD"
 * beside the name it was found by: its plain values (text and numbers), without the
 * name itself and without the SYSTEM fields. Created and Created by are in every
 * record's data (under reserved keys), and listing them made every hint end in a raw
 * timestamp and the same person's name — and made a search for that name match
 * everything they ever made.
 */
export function hintFrom(data: Record<string, unknown>, label: string): string {
  return Object.entries(data)
    .filter(([k, v]) => !isSystemKey(k) && (typeof v === 'string' || typeof v === 'number') && v !== '' && String(v) !== label)
    .map(([, v]) => String(v)).join(' · ');
}
