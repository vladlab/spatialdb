/**
 * PILL ARROWS: a card that lists records as pills can draw THOSE records' links.
 *
 * "A Batch card lists its files; show me where they went." The batch is one compact
 * card — its Files row is a column of pills — and a file in it that is an input of an
 * edit ON THIS CANVAS gets an arrow from its pill's line on the Batch card to the
 * Edit's card. Nobody has to place twelve stems to see which of them were used; a
 * pill with no arrow is a file nothing here uses.
 *
 * The setting is part of a canvas's LOOK (canvasConfig.ts `pillArrows`): per card
 * table, per link field on the card, WHICH of the pills' own relations to draw.
 *
 *   - An arrow drawn this way is a REAL link (the file → the edit); only where one end
 *     is drawn is a stand-in: the pill's line on the card that lists it. So it has the
 *     link field's colour and direction, obeys the arrows switch and legend, and can
 *     be selected and removed like any other.
 *   - A pill whose record HAS a card on this canvas draws nothing: its card does. Drag
 *     a pill out to a card and the arrows move with it — nothing is ever drawn twice.
 *   - An arrow back to the listing card itself is never drawn (the list is that link).
 *   - A field with pill arrows on shows EVERY pill (no "+N more"): each is an origin.
 *
 * Pure: the canvas hands in what is linked and what is placed.
 */

export interface PillArrowField { id: string; table_id: string; type: string; options?: Record<string, unknown> | null }

/** One arrow: the real link, and which end is stood in for by a pill (`index` in `rowField`'s list on `card`). */
export interface PillArrow {
  field_id: string; from_record: string; to_record: string;
  stand: { end: 'from' | 'to'; card: string; rowField: string; index: number };
}

/** The table a card's link/backlink field lists records OF, or undefined (not a relation; a junction column). */
export function pillTableOf(f: PillArrowField, fields: PillArrowField[], isJunction: (tableId: string) => boolean): string | undefined {
  if (f.type === 'link') return typeof f.options?.target_table_id === 'string' ? f.options.target_table_id : undefined;
  if (f.type !== 'backlink') return undefined;
  const src = fields.find((x) => x.id === f.options?.source_field_id);
  return src && src.type === 'link' && !isJunction(src.table_id) ? src.table_id : undefined;
}

/**
 * What the pills of card field `f` could draw: every relation of the pills' own table —
 * its links, and its backlinks of ordinary links — EXCEPT the one `f` itself is a face
 * of (that is the list on the card). In schema order, as given.
 */
export function pillArrowChoices<F extends PillArrowField>(f: PillArrowField, fields: F[], isJunction: (tableId: string) => boolean = () => false): F[] {
  const table = pillTableOf(f, fields, isJunction);
  if (!table) return [];
  const relation = (x: PillArrowField) => (x.type === 'link' ? x.id : x.options?.source_field_id);
  return fields.filter((g) => g.table_id === table && g.id !== f.id && relation(g) !== relation(f)
    && (g.type === 'link' || (g.type === 'backlink' && !!pillTableOf(g, fields, isJunction))));
}

/**
 * The arrows of ONE card row. `pills` are the records the row lists, in the order it
 * draws them; `draw` the chosen relations of their table; `linked(record, field)` what
 * a record holds in a link or backlink field; `placed` whether a record has a card here.
 */
export function pillArrows(args: {
  card: string; rowField: string; pills: readonly string[]; draw: PillArrowField[];
  linked: (recordId: string, fieldId: string) => readonly string[]; placed: (recordId: string) => boolean;
}): PillArrow[] {
  const out: PillArrow[] = [], seen = new Set<string>();
  args.pills.forEach((pill, index) => {
    if (args.placed(pill)) return;                       // it has a card: the card draws its own
    for (const g of args.draw) {
      const real = g.type === 'link' ? g.id : g.options?.source_field_id;
      if (typeof real !== 'string') continue;
      for (const other of args.linked(pill, g.id)) {
        if (other === args.card || !args.placed(other)) continue;
        const a: PillArrow = g.type === 'link'
          ? { field_id: real, from_record: pill, to_record: other, stand: { end: 'from', card: args.card, rowField: args.rowField, index } }
          : { field_id: real, from_record: other, to_record: pill, stand: { end: 'to', card: args.card, rowField: args.rowField, index } };
        const key = `${a.field_id}|${a.from_record}|${a.to_record}`;
        if (!seen.has(key)) { seen.add(key); out.push(a); }
      }
    }
  });
  return out;
}
