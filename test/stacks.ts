/**
 * Canvas STACKS — a saved view, placed (contract/canvasStack.ts).
 *
 *   S1  the rules, without a server: layout arithmetic, the census (who is in, who is
 *       elsewhere, who is missing, who is stale, the cap), what a drop can set, the
 *       label, and the `is` filter op in applyView
 *   S2  on the canvas: a stack in the config draws a frame, and its matching records
 *       are PLACED into it — with no undo step; a record that comes to match later
 *       appears; one that stops matching stays, dimmed; a matching card placed by
 *       hand is counted as elsewhere and gathered on request
 *   S3  the stack's own menu: break out keeps the cards; remove unplaces them (asked)
 *   S4  a card dragged out of its stack is placed by hand where it was let go; a card
 *       dropped into a link-filtered stack is given the link and joins
 *   S5  the editor: table, filter lines, a preview that counts, and Make stack
 *   S6  DEALT FROM A CARD: "Stack its Deliverables here" on a Work's card makes the
 *       stack under it, about that record (its bar wears the record as a pill, which
 *       opens it); asked again, it goes to the stack that is there; one Ctrl+Z
 *   S7  A NEW STACK STARTS FROM THE CANVAS'S CONTEXT: the menu asks which table (as
 *       swatches), the editor opens with the canvas's default already a filter line,
 *       marked "from this canvas"; the bar reads only the stack's own lines
 *
 * happy-dom has no layout: the canvas's rectangle is faked (800×600 at 0,0) so world
 * coordinates are real, as the other canvas suites do.
 */
import { randomUUID } from 'node:crypto';
import { mountApp, sleep } from './uiHarness.js';
import { boardsTableMutations } from './harness.js';
import { applyView, type ViewField, type ViewRecord } from '../src/contract/views.js';
import { STACK_HEAD_H, STACK_MAX, STACK_MIN_W, STACK_PAD, STACK_GAP, describeFilters, isContextLine, specificFilters, stackAbout, stackCensus, stackDropLinks, stackLayout, stackOffers } from '../src/contract/canvasStack.js';
import { CanvasConfig, stackContextFilters } from '../src/contract/canvasConfig.js';

let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

function pure() {
  console.log('\nS1. The rules, without a server');
  const id = randomUUID;
  const works = id(), delivs = id();
  const fName: ViewField = { id: id(), key: 'name', type: 'text' };
  const fWork: ViewField = { id: id(), key: 'work', type: 'link', options: { target_table_id: works } };
  const fStatus: ViewField = { id: id(), key: 'status', type: 'select', options: { choices: ['todo', 'done'] } };
  const fields = [fName, fWork, fStatus];
  const ep101 = id(), ep102 = id();
  const rec = (name: string, status?: string): ViewRecord => ({ id: id(), data: { name, ...(status ? { status } : {}) } });
  const a = rec('DCP', 'todo'), b = rec('ProRes', 'done'), c = rec('Trailer'), d = rec('Stills');
  const linksOf = new Map<string, string[]>([[a.id, [ep101]], [b.id, [ep101]], [c.id, [ep102]]]);
  const linkIds = (r: string, f: string) => (f === fWork.id ? linksOf.get(r) ?? [] : []);
  const labels = (r: string, f: string) => linkIds(r, f).map((x) => (x === ep101 ? 'Ep 101' : 'Ep 102'));
  const records = [a, b, c, d];

  // The `is` op.
  const isEp101 = { fieldId: fWork.id, op: 'is' as const, value: ep101 };
  check('`is` on a link keeps the records linked to THAT record — identity, not text',
    applyView(records, fields, { sort: [], filters: [isEp101], hidden: [] }, labels, linkIds).map((r) => r.data.name).join() === 'DCP,ProRes');
  check('`is` without link ids is inert (filters nothing), like a half-built filter',
    applyView(records, fields, { sort: [], filters: [isEp101], hidden: [] }, labels).length === 4);
  check('`is` on a non-link field is inert', applyView(records, fields, { sort: [], filters: [{ fieldId: fStatus.id, op: 'is', value: 'x' }], hidden: [] }, labels, linkIds).length === 4);

  // The census.
  const stack = { id: id(), tableId: delivs, filters: [isEp101], sort: [{ fieldId: fName.id, dir: 'desc' as const }] };
  const placed = new Map<string, string | undefined>([[a.id, stack.id], [b.id, ''], [d.id, stack.id]]);
  const census = stackCensus(stack, records, fields, (r) => placed.get(r), labels, linkIds);
  check('matching, in the stack\'s order', census.matching.map((x) => x === a.id ? 'a' : 'b').join() === 'b,a' && census.total === 2);
  check('in the stack / placed elsewhere / missing: told apart by where each card is', census.inStack.join() === a.id && census.elsewhere.join() === b.id && census.missing.length === 0);
  check('a card IN the stack that no longer matches is stale', census.stale.join() === d.id);
  check('the stack draws its own first, then the stale', census.order.join() === [a.id, d.id].join());
  const empty = stackCensus({ ...stack, filters: [] }, records, fields, () => undefined, labels, linkIds);
  check('no filter: everything matches, nothing is placed → all missing', empty.total === 4 && empty.missing.length === 4);
  const many = Array.from({ length: STACK_MAX + 7 }, (_, i) => rec(`r${i}`));
  const capped = stackCensus({ ...stack, filters: [] }, many, fields, () => undefined, labels, linkIds);
  check(`the cap: ${STACK_MAX} placed of ${STACK_MAX + 7} matched — and the total is still said`, capped.matching.length === STACK_MAX && capped.total === STACK_MAX + 7 && capped.missing.length === STACK_MAX);

  // Layout.
  const L = stackLayout({ x: 100, y: 50, w: null, collapsed: false }, [{ recordId: 'p', h: 80, w: 240 }, { recordId: 'q', h: 120, w: 300 }]);
  check('as wide as its widest card wants (+ padding); the frame is the bar, the cards, the gaps and the padding',
    L.rect.w === 300 + 2 * STACK_PAD && L.cardW === 300 && L.rect.h === STACK_HEAD_H + STACK_PAD + 80 + STACK_GAP + 120 + STACK_PAD, JSON.stringify(L.rect));
  check('cards sit in a column under the bar, each at the stack\'s card width',
    L.cards.get('p')!.x === 100 + STACK_PAD && L.cards.get('p')!.y === 50 + STACK_HEAD_H + STACK_PAD && L.cards.get('q')!.y === L.cards.get('p')!.y + 80 + STACK_GAP && L.cards.get('q')!.w === 300);
  const hand = stackLayout({ x: 0, y: 0, w: 400, collapsed: false }, [{ recordId: 'p', h: 80, w: 240 }]);
  check('a hand-set width wins, and the cards take it', hand.rect.w === 400 && hand.cards.get('p')!.w === 400 - 2 * STACK_PAD);
  check('never narrower than the minimum', stackLayout({ x: 0, y: 0, w: null, collapsed: false }, [{ recordId: 'p', h: 80, w: 100 }]).rect.w === STACK_MIN_W);
  const folded = stackLayout({ x: 0, y: 0, w: null, collapsed: true }, [{ recordId: 'p', h: 80, w: 240 }]);
  check('folded: the bar alone, no card placed', folded.rect.h === STACK_HEAD_H && folded.cards.size === 0);
  check('empty: the bar and a line to say so', stackLayout({ x: 0, y: 0, w: null, collapsed: false }, []).rect.h > STACK_HEAD_H);

  // What a drop can set.
  check('a filter of "<link> is <record>" lines is something a drop can set — the links',
    JSON.stringify(stackDropLinks(stack, fields, delivs)) === JSON.stringify([{ fieldId: fWork.id, recordId: ep101 }]));
  check('…a record of another table: not', stackDropLinks(stack, fields, works) === null);
  check('…a filter with any other kind of line: not', stackDropLinks({ ...stack, filters: [isEp101, { fieldId: fStatus.id, op: 'eq', value: 'done' }] }, fields, delivs) === null);
  check('…no filter at all: not (nothing to set)', stackDropLinks({ ...stack, filters: [] }, fields, delivs) === null);

  // The record a stack is ABOUT, and what a card can deal out.
  const about = stackAbout(stack, fields);
  check('a stack whose whole filter is one "<link> is <record>" line is ABOUT that record', about?.recordId === ep101 && about.fieldId === fWork.id);
  check('…two lines, another op, or no filter: about nothing',
    stackAbout({ filters: [isEp101, { fieldId: fStatus.id, op: 'eq', value: 'done' }] }, fields) === null
      && stackAbout({ filters: [{ fieldId: fWork.id, op: 'contains', value: 'Ep' }] }, fields) === null && stackAbout({ filters: [] }, fields) === null);
  {
    const files = id(), batches = id(), edits = id(), pairs = id();
    const of = (table_id: string, type: string, options: Record<string, unknown> = {}) => ({ id: id(), key: 'k', type, options, table_id });
    const fBatch = of(files, 'link', { target_table_id: batches, single: true }), bFiles = of(batches, 'backlink', { source_field_id: fBatch.id });
    const fInputs = of(edits, 'link', { target_table_id: files }), bUsedIn = of(files, 'backlink', { source_field_id: fInputs.id });
    const fOut = of(edits, 'link', { target_table_id: files, single_target: true }), bOutOf = of(files, 'backlink', { source_field_id: fOut.id });
    const fOneWay = of(edits, 'link', { target_table_id: batches });
    const fPair = of(pairs, 'link', { target_table_id: files }), bPair = of(files, 'backlink', { source_field_id: fPair.id });
    const all = [fBatch, bFiles, fInputs, bUsedIn, fOut, bOutOf, fOneWay, fPair, bPair];
    const offers = (t: string) => stackOffers(t, all, (x) => x === pairs);
    check('a Batch card can deal out its Files: the stack is of Files, filtered on the link\'s own face',
      JSON.stringify(offers(batches)) === JSON.stringify([{ via: bFiles.id, tableId: files, fieldId: fBatch.id }]));
    check('an Edit card deals its Inputs and its Output (through the far backlinks); a one-way link offers nothing',
      JSON.stringify(offers(edits)) === JSON.stringify([{ via: fInputs.id, tableId: files, fieldId: bUsedIn.id }, { via: fOut.id, tableId: files, fieldId: bOutOf.id }]));
    check('a File card: the edits it is used in — not its single Batch, not the one edit it is the output of, not a junction',
      JSON.stringify(offers(files)) === JSON.stringify([{ via: bUsedIn.id, tableId: edits, fieldId: fInputs.id }]));
  }

  // The canvas's context, as filter lines — and a stack's own lines.
  {
    const files = id(), works2 = id(), projects = id();
    const lf = (table_id: string, target: string, extra: Record<string, unknown> = {}) => ({ id: id(), name: 'x', table_id, type: 'link', options: { target_table_id: target, ...extra } });
    const fProj = lf(files, projects, { membership: true }), fW = lf(files, works2), fW1 = lf(works2, projects), fAmbA = lf(projects, works2), fAmbB = lf(projects, works2);
    const all = [fProj, fW, fW1, fAmbA, fAmbB];
    const duke = id(), ep = id();
    const ctx = stackContextFilters(all, files, { scope: { fieldId: fProj.id, recordId: duke }, defaults: [{ tableId: works2, recordId: ep }, { tableId: projects, recordId: duke }] });
    check('the context of a Files stack: the scope\'s line, then the default it has a link for — the same record never twice',
      JSON.stringify(ctx) === JSON.stringify([{ fieldId: fProj.id, op: 'is', value: duke }, { fieldId: fW.id, op: 'is', value: ep }]));
    check('…a table with no link to a default, or two to choose from: no line', stackContextFilters(all, projects, { defaults: [{ tableId: works2, recordId: ep }, { tableId: files, recordId: id() }] }).length === 0);
    const own = { fieldId: fStatus.id, op: 'eq' as const, value: 'done' };
    check('a stack\'s OWN lines are the ones that are not the canvas\'s context', JSON.stringify(specificFilters([...ctx, own], ctx)) === JSON.stringify([own]) && isContextLine(ctx[1], ctx) && !isContextLine(own, ctx));
    check('…a stack that is nothing but context keeps them all (a bar must say something)', specificFilters(ctx, ctx).length === 2);
    check('…a line for another record of the same field is the stack\'s own', specificFilters([{ ...ctx[1], value: id() }, own], ctx).length === 2);
  }

  // The label.
  const nameOf = (f: string) => fields.find((x) => x.id === f) && (f === fWork.id ? 'Work' : f === fStatus.id ? 'Status' : 'Name');
  check('the filter, read aloud', describeFilters([isEp101, { fieldId: fStatus.id, op: 'neq', value: 'done' }, { fieldId: fName.id, op: 'notEmpty' }], nameOf, (r) => (r === ep101 ? 'Ep 101' : '?')) === 'Work is Ep 101 · Status is not done · Name is not empty');
  check('no filter reads as every record', describeFilters([], nameOf, () => '') === 'every record');

  // The config.
  const cfg = CanvasConfig.safeParse({ cardFields: {}, stacks: [{ id: stack.id, tableId: delivs, filters: [isEp101], sort: [], x: 1, y: 2 }] });
  check('a stack in the canvas config parses, with its defaults', cfg.success && cfg.data.stacks![0].w === null && cfg.data.stacks![0].collapsed === false);
  check('…and a bad one is refused', !CanvasConfig.safeParse({ cardFields: {}, stacks: [{ id: 'x', tableId: delivs, x: 1, y: 2 }] }).success);
}

async function main() {
  pure();
  const ui = await mountApp(Number(process.env.TEST_PORT ?? 8846));
  const { w, win, pool, until, untilDb, post, nav } = ui;
  try {
    const tWorks = randomUUID(), tDelivs = randomUUID(), tBoards = randomUUID();
    const fWName = randomUUID(), fDName = randomUUID(), fWork = randomUUID(), fStatus = randomUUID();
    const ep101 = randomUUID(), ep102 = randomUUID(), dcp = randomUUID(), prores = randomUUID(), trailer = randomUUID(), stills = randomUUID(), board = randomUUID();
    const pos = (id: string, position: number) => ({ type: 'field.update', id, position });
    const setup = await post([
      { type: 'table.create', id: tWorks, name: 'Works', singularName: 'Work' }, { type: 'table.create', id: tDelivs, name: 'Deliverables', singularName: 'Deliverable' }, ...boardsTableMutations(tBoards),
      { type: 'field.create', id: fWName, tableId: tWorks, name: 'Name', key: 'name', fieldType: 'text' }, pos(fWName, 0),
      { type: 'field.create', id: fDName, tableId: tDelivs, name: 'Name', key: 'name', fieldType: 'text' }, pos(fDName, 0),
      { type: 'field.create', id: fWork, tableId: tDelivs, name: 'Work', key: 'work', fieldType: 'link', options: { target_table_id: tWorks } }, pos(fWork, 1),
      { type: 'field.create', id: fStatus, tableId: tDelivs, name: 'Status', key: 'status', fieldType: 'select', options: { choices: ['todo', 'done'] } }, pos(fStatus, 2),
      { type: 'record.create', id: ep101, tableId: tWorks, data: { name: 'Ep 101' } }, { type: 'record.create', id: ep102, tableId: tWorks, data: { name: 'Ep 102' } },
      { type: 'record.create', id: dcp, tableId: tDelivs, data: { name: 'DCP', status: 'todo' } }, { type: 'record.create', id: prores, tableId: tDelivs, data: { name: 'ProRes', status: 'done' } },
      { type: 'record.create', id: trailer, tableId: tDelivs, data: { name: 'Trailer' } }, { type: 'record.create', id: stills, tableId: tDelivs, data: { name: 'Stills' } },
      { type: 'link.add', id: randomUUID(), fieldId: fWork, fromRecord: dcp, toRecord: ep101 },
      { type: 'link.add', id: randomUUID(), fieldId: fWork, fromRecord: prores, toRecord: ep101 },
      { type: 'link.add', id: randomUUID(), fieldId: fWork, fromRecord: trailer, toRecord: ep102 },
      { type: 'record.create', id: board, tableId: tBoards, data: { name: 'Ep 101 board' } },
      // The ProRes is on the canvas BY HAND, far from where the stack will be.
      { type: 'placement.add', id: randomUUID(), canvasId: board, recordId: prores, x: 900, y: 700, w: null, h: null, z: 1 },
    ]);
    check('fixture accepted', setup.status === 200, (await setup.text()).slice(0, 300));

    const PE = (win as any).PointerEvent ?? (win as any).MouseEvent;
    const winEv = (type: string, init: Record<string, unknown>) => win.dispatchEvent(new PE(type, { bubbles: true, ...init }));
    const cardOf = (name: string) => w.findAll('.canvas-world .card').find((x: any) => x.find('.card-label').text() === name)!;
    const frames = () => w.findAll('.canvas-world .stack');
    const frame = () => frames()[0];
    // The save queue flushes a moment after the UI moves: DB checks WAIT for the expected state.
    const stackOf = async (recordId: string) => (await pool.query(`select style->>'stack' as s from placements where canvas_id = $1 and record_id = $2`, [board, recordId])).rows[0]?.s ?? null;
    const stackIs = async (recordId: string, expected: string | null) => { const t = Date.now(); while (Date.now() - t < 5000) { if ((await stackOf(recordId)) === expected) return true; await sleep(100); } return false; };
    const placedCountNow = async () => Number((await pool.query(`select count(*)::int as n from placements where canvas_id = $1`, [board])).rows[0].n);
    const placedCount = async (expected: number) => { const t = Date.now(); let n = -1; while (Date.now() - t < 5000) { n = await placedCountNow(); if (n === expected) return n; await sleep(100); } return n; };
    const box = (el: any, r: { left: number; top: number; right: number; bottom: number }) => { (el.element as HTMLElement).getBoundingClientRect = () => ({ ...r, width: r.right - r.left, height: r.bottom - r.top, x: r.left, y: r.top, toJSON() {} }) as DOMRect; };
    const world = () => w.find('.canvas-world').attributes('style') ?? '';
    const tf = () => { const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*scale\(([\d.]+)\)/.exec(world())!; return { x: Number(m[1]), y: Number(m[2]), s: Number(m[3]) }; };
    const toClient = (wx: number, wy: number) => { const t = tf(); return { clientX: t.x + wx * t.s, clientY: t.y + wy * t.s }; };
    const rectOf = (el: any) => { const st = el.attributes('style') ?? ''; const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(st)!; const wm = /width:\s*([\d.]+)px/.exec(st)!; const hm = /height:\s*([\d.]+)px/.exec(st)!; return { x: Number(m[1]), y: Number(m[2]), w: Number(wm[1]), h: Number(hm[1]) }; };
    const menu = () => w.find('.canvas-container .ctx');

    /* ───────────────────────────────────────────────────────────────────── */
    console.log('\nS2. A stack in the config: a frame, and its records placed into it');
    win.location.hash = `#/all/canvas/${board}`; win.dispatchEvent(new (win as any).HashChangeEvent('hashchange'));
    await until(() => !!cardOf('ProRes'), 12000);
    void nav;
    const stackId = randomUUID();
    const stackDef = { id: stackId, tableId: tDelivs, filters: [{ fieldId: fWork, op: 'is', value: ep101 }], sort: [{ fieldId: fDName, dir: 'asc' }], x: 100, y: 100, w: null, collapsed: false };
    const set = await post([{ type: 'canvas.update', id: board, config: { cardFields: {}, stacks: [stackDef] } }]);
    check('a stack is accepted into the canvas config', set.status === 200, (await set.text()).slice(0, 200));
    check('the frame is drawn, labelled with its table and its filter', await until(() => frames().length === 1, 8000) && frame().find('.stack-table').text() === 'Deliverables' && frame().find('.stack-label').text() === 'Work is' && frame().find('.stack-about').text() === 'Ep 101', frame()?.text());
    check('the DCP — matching, not on the canvas — is placed INTO the stack', await untilDb(`select 1 from placements where canvas_id = '${board}' and record_id = '${dcp}' and style->>'stack' = '${stackId}'`, (r) => r.length === 1, 8000).then((r) => r.length === 1));
    await until(() => !!cardOf('DCP'), 4000);
    check('…and drawn inside the frame, as a stacked card', cardOf('DCP').classes('stacked') && (() => { const f = rectOf(frame()), c = rectOf(cardOf('DCP')); return c.x === f.x + STACK_PAD && c.y === f.y + STACK_HEAD_H + STACK_PAD && c.w === f.w - 2 * STACK_PAD; })(), `${rectOf(frame()) && JSON.stringify(rectOf(frame()))} ${JSON.stringify(rectOf(cardOf('DCP')))}`);
    check('the ProRes, placed BY HAND, is not moved: counted as elsewhere, with a gather button', !cardOf('ProRes').classes('stacked') && frame().find('.stack-gather').exists() && frame().find('.stack-gather').text().startsWith('1 elsewhere'), frame().text());
    check('the count is what the stack holds', frame().find('.stack-n').text() === '1');
    check('a stacked card has no × and no sideways resize', !cardOf('DCP').find('.card-unplace').exists() && !cardOf('DCP').find('.handle-e').exists() && cardOf('ProRes').find('.card-unplace').exists());
    await w.find('.canvas-container').trigger('keydown', { key: 'z', ctrlKey: true });
    await sleep(300);
    check('placing it was not an undo step: Ctrl+Z has nothing to take back', !!cardOf('DCP') && (await stackOf(dcp)) === stackId);

    // A deliverable that comes to match later appears.
    const bonus = randomUUID();
    await post([{ type: 'record.create', id: bonus, tableId: tDelivs, data: { name: 'Bonus' } }, { type: 'link.add', id: randomUUID(), fieldId: fWork, fromRecord: bonus, toRecord: ep101 }]);
    check('a deliverable assigned to Ep 101 LATER appears in the stack', await until(() => !!cardOf('Bonus') && cardOf('Bonus').classes('stacked'), 8000) && await stackIs(bonus, stackId),
      `card=${!!cardOf('Bonus')} stacked=${cardOf('Bonus')?.classes('stacked')} db=${await stackOf(bonus)} frame=${frame().text()}`);
    check('…in the stack\'s order (by name): Bonus above DCP', rectOf(cardOf('Bonus')).y < rectOf(cardOf('DCP')).y);
    check('the Trailer (Ep 102) and the Stills (no work) are not placed', !cardOf('Trailer') && !cardOf('Stills'));

    // Added while AWAY from the canvas — in the table's grid — then back: the race the
    // owner hit (the stack's table already loaded, the scene not yet) — the card must be
    // there, in this tab, not only on the server.
    win.location.hash = `#/all/table/${tDelivs}`; win.dispatchEvent(new (win as any).HashChangeEvent('hashchange'));
    await until(() => w.find('.gridview').exists() && !w.find('.canvas-container').exists(), 8000);
    const away = randomUUID();
    await post([{ type: 'record.create', id: away, tableId: tDelivs, data: { name: 'Away' } }, { type: 'link.add', id: randomUUID(), fieldId: fWork, fromRecord: away, toRecord: ep101 }]);
    await until(() => w.findAll('.gridview tr.row').some((r: any) => r.text().includes('Away')), 8000);
    win.location.hash = `#/all/canvas/${board}`; win.dispatchEvent(new (win as any).HashChangeEvent('hashchange'));
    check('a deliverable added while in the grid is in the stack when the canvas is opened again — and stays',
      await until(() => !!cardOf('Away') && cardOf('Away').classes('stacked'), 8000) && await stackIs(away, stackId) && await (async () => { await sleep(1500); return !!cardOf('Away') && cardOf('Away').classes('stacked'); })());
    await until(() => !!cardOf('Bonus') && !!cardOf('DCP'), 4000);

    // Gather.
    await frame().find('.stack-gather').trigger('click');
    check('gather: the ProRes joins the stack', await until(() => cardOf('ProRes').classes('stacked'), 4000) && await stackIs(prores, stackId) && !frame().find('.stack-gather').exists());
    check('…undoable: Ctrl+Z puts it back by hand', await (async () => { await w.find('.canvas-container').trigger('keydown', { key: 'z', ctrlKey: true }); return until(() => !cardOf('ProRes').classes('stacked'), 4000); })() && await stackIs(prores, null));
    await w.find('.canvas-container').trigger('keydown', { key: 'y', ctrlKey: true });
    await until(() => cardOf('ProRes').classes('stacked'), 4000);

    // Stops matching → stale.
    await post([{ type: 'link.remove', fieldId: fWork, fromRecord: dcp, toRecord: ep101 }]);
    check('un-assigning the DCP leaves its card in the stack, dimmed, and says so', await until(() => cardOf('DCP')?.classes('stale'), 8000) && cardOf('DCP').find('.card-stale').text() === 'no longer matches' && frame().find('.stack-stale').text().startsWith('1'));
    check('…at the BOTTOM, under the matching ones', rectOf(cardOf('DCP')).y > rectOf(cardOf('ProRes')).y);
    check('…and it has its × back', cardOf('DCP').find('.card-unplace').exists());
    await post([{ type: 'link.add', id: randomUUID(), fieldId: fWork, fromRecord: dcp, toRecord: ep101 }]);
    await until(() => !cardOf('DCP').classes('stale'), 8000);

    /* ───────────────────────────────────────────────────────────────────── */
    console.log('\nS3. The stack\'s menu: break out keeps the cards; remove unplaces them');
    await frame().trigger('contextmenu', { clientX: 20, clientY: 20 });
    check('right-click on the frame: its menu', await until(() => menu().exists() && menu().find('.stack-breakout').exists()), menu()?.text());
    const before = { bonus: rectOf(cardOf('Bonus')), dcp: rectOf(cardOf('DCP')) };
    await menu().find('.stack-breakout').trigger('click');
    check('break out: the frame is gone, the cards stay — by hand, where they were drawn',
      await until(() => frames().length === 0 && !cardOf('Bonus').classes('stacked'), 4000)
        && rectOf(cardOf('Bonus')).x === before.bonus.x && rectOf(cardOf('Bonus')).y === before.bonus.y && rectOf(cardOf('DCP')).y === before.dcp.y
        && await stackIs(bonus, null) && (await placedCount(4)) === 4);
    await w.find('.canvas-container').trigger('keydown', { key: 'z', ctrlKey: true });
    check('…one Ctrl+Z: the stack is back with its cards', await until(() => frames().length === 1 && cardOf('Bonus').classes('stacked') && cardOf('DCP').classes('stacked'), 4000));

    await frame().trigger('contextmenu', { clientX: 20, clientY: 20 });
    await until(() => menu().exists());
    await menu().find('.stack-remove').trigger('click');
    check('remove: asked first, naming how many cards', await until(() => nav.dialogs.seen.some((t) => t.startsWith('Remove this stack and its 4 cards')), 4000));
    check('…the frame and its cards are gone; the records are not', await until(() => frames().length === 0 && !cardOf('Bonus') && !cardOf('DCP') && !cardOf('ProRes'), 4000) && (await placedCount(0)) === 0
      && (await pool.query(`select count(*)::int as n from records where table_id = $1`, [tDelivs])).rows[0].n === 6);
    await w.find('.canvas-container').trigger('keydown', { key: 'z', ctrlKey: true });
    check('…one Ctrl+Z brings all of it back', await until(() => frames().length === 1 && !!cardOf('Bonus') && !!cardOf('DCP') && !!cardOf('ProRes') && cardOf('ProRes').classes('stacked'), 6000) && (await placedCount(4)) === 4);

    /* ───────────────────────────────────────────────────────────────────── */
    console.log('\nS4. Dragging out of, and into, a stack');
    box(w.find('.canvas-container'), { left: 0, top: 0, right: 800, bottom: 600 });
    const dragCard = async (name: string, toWorld: { x: number; y: number }) => {
      const r = rectOf(cardOf(name));
      const from = toClient(r.x + 10, r.y + 10), to = toClient(toWorld.x + 10, toWorld.y + 10);
      await cardOf(name).trigger('pointerdown', { button: 0, pointerId: 1, ...from });
      winEv('pointermove', { ...from, clientX: from.clientX + 6, pointerId: 1 });
      await sleep(30);
      winEv('pointermove', { ...to, pointerId: 1 });
      await sleep(30);
      winEv('pointerup', { ...to, pointerId: 1 });
    };
    await dragCard('DCP', { x: 600, y: 400 });
    check('a card dragged OUT of the stack is placed by hand where it was let go',
      await until(() => !cardOf('DCP').classes('stacked'), 4000) && rectOf(cardOf('DCP')).x === 600 && rectOf(cardOf('DCP')).y === 400 && await stackIs(dcp, null));
    check('…and the stack now counts it as elsewhere', await until(() => frame().find('.stack-gather').exists() && frame().find('.stack-gather').text().startsWith('1 elsewhere'), 4000));
    const fr = rectOf(frame());
    await dragCard('DCP', { x: fr.x + 20, y: fr.y + 60 });
    check('dropped back INTO the stack (it matches): it joins', await until(() => cardOf('DCP').classes('stacked'), 4000) && await stackIs(dcp, stackId));
    // Trailer (Ep 102) placed by hand, then dropped on the Ep 101 stack: given the link, joins.
    await post([{ type: 'placement.add', id: randomUUID(), canvasId: board, recordId: trailer, x: 700, y: 100, w: null, h: null, z: 9 }]);
    await until(() => !!cardOf('Trailer'), 4000);
    const fr2 = rectOf(frame());
    await dragCard('Trailer', { x: fr2.x + 20, y: fr2.y + 60 });
    check('a Trailer dropped on "Work is Ep 101": it is LINKED to Ep 101 and joins',
      await until(() => cardOf('Trailer').classes('stacked'), 4000) && await stackIs(trailer, stackId)
        && (await untilDb(`select 1 from links where field_id = '${fWork}' and from_record = '${trailer}' and to_record = '${ep101}'`, (r) => r.length === 1)).length === 1);
    await w.find('.canvas-container').trigger('keydown', { key: 'z', ctrlKey: true });
    check('…one Ctrl+Z: unlinked and out again', await until(() => !cardOf('Trailer').classes('stacked'), 4000)
      && (await untilDb(`select 1 from links where field_id = '${fWork}' and from_record = '${trailer}' and to_record = '${ep101}'`, (r) => r.length === 0)).length === 0);
    // A Work dropped on a Deliverables stack: refused, flashed, left by hand where it fell.
    await post([{ type: 'placement.add', id: randomUUID(), canvasId: board, recordId: ep102, x: 700, y: 300, w: null, h: null, z: 10 }]);
    await until(() => !!cardOf('Ep 102'), 4000);
    const fr3 = rectOf(frame());
    await dragCard('Ep 102', { x: fr3.x + 20, y: fr3.y + 60 });
    check('a Work dropped on the Deliverables stack is refused — the frame flashes, the card is placed where it fell',
      await until(() => frame().classes('refused'), 2000) && await until(() => !cardOf('Ep 102').classes('stacked') && rectOf(cardOf('Ep 102')).x === fr3.x + 20, 4000) && await stackIs(ep102, null));

    // Several cards selected: no ⊕ on any of them (a link cannot be dragged from "several").
    await cardOf('DCP').trigger('pointerdown', { button: 0, clientX: 5, clientY: 5 }); winEv('pointerup', { clientX: 5, clientY: 5 });
    await until(() => cardOf('DCP').classes('selected'));
    check('one card selected: it has its ⊕', cardOf('DCP').find('.link-handle').exists());
    await cardOf('ProRes').trigger('pointerdown', { button: 0, shiftKey: true, clientX: 5, clientY: 5 }); winEv('pointerup', { clientX: 5, clientY: 5 });
    check('two selected: neither has one', await until(() => cardOf('ProRes').classes('selected') && cardOf('DCP').classes('selected')) && !cardOf('DCP').find('.link-handle').exists() && !cardOf('ProRes').find('.link-handle').exists());
    await w.find('.canvas-container').trigger('keydown', { key: 'Escape' });
    check('…and back when the selection is one again', await until(() => !cardOf('DCP').classes('selected')) && cardOf('DCP').find('.link-handle').exists());

    /* ───────────────────────────────────────────────────────────────────── */
    console.log('\nS5. The editor');
    await w.find('.canvas-controls .new-stack').trigger('click');
    const ed = () => w.find('.stack-editor');
    check('"+ stack" opens the editor', await until(() => ed().exists()));
    // A table nothing has loaded yet (Works): the editor loads it itself — the preview must not sit on "loading…".
    await ed().find('.stack-table').setValue(tWorks);
    check('a table the canvas has not loaded: the preview counts it anyway', await until(() => ed().find('.preview-line').text().includes('2 records match'), 8000), ed().find('.preview-line')?.text());
    await ed().find('.stack-table').setValue(tDelivs);
    await until(() => ed().find('.add-filter').exists());
    await ed().find('.add-filter').trigger('click');
    await until(() => ed().findAll('.filter-lines .line').length === 1);
    const line = () => ed().find('.filter-lines .line');
    await line().findAll('select')[0].setValue(fWork);
    await until(() => line().findAll('select')[1].exists());
    await line().findAll('select')[1].setValue('is');
    check('"Work is": a record select of Works', await until(() => line().find('.record-select').exists(), 4000) && await until(() => line().find('.record-select').findAll('option').length === 3, 4000));
    await line().find('.record-select').setValue(ep102);
    check('the preview counts what matches now, and says what is new to the canvas',
      await until(() => ed().find('.preview-line').text().includes('1 record matches'), 4000) && ed().find('.preview-line').text().includes('0 new to the canvas') && ed().find('.preview-line').text().includes('1 placed elsewhere'), ed().find('.preview-line')?.text());
    check('…and lists them with where they are', ed().findAll('.preview-list li').length === 1 && ed().find('.preview-list li').text().includes('Trailer') && ed().find('.preview-list li .preview-tag').text() === 'placed elsewhere');
    await ed().find('.gather-check input').setValue(true);
    await ed().find('.stack-name').setValue('Ep 102 masters');
    await ed().find('.stack-ok').trigger('click');
    check('Make stack: a second frame whose bar is just the name — no table, no filter on it', await until(() => frames().length === 2, 4000) && frames()[1].find('.stack-label').text() === 'Ep 102 masters' && !frames()[1].find('.stack-table').exists() && !frames()[1].text().includes('Work is Ep 102'), frames()[1]?.text());
    check('…a named bar is the short one', rectOf(frames()[1]).h < rectOf(frames()[0]).h);
    await frames()[1].trigger('contextmenu', { clientX: 20, clientY: 20 });
    check('…its menu has the table and the filter, read aloud', await until(() => menu().exists()) && menu().find('.stack-ctx-table').text().startsWith('Deliverables') && menu().find('.stack-ctx-filter').text() === 'Work is Ep 102', menu()?.text());
    await w.find('.canvas-container').trigger('keydown', { key: 'Escape' });
    check('…gathered on request: the Trailer is in it', await until(() => cardOf('Trailer').classes('stacked'), 4000) && await (async () => { const t = Date.now(); while (Date.now() - t < 5000) { const v = await stackOf(trailer); if (v && v !== stackId) return true; await sleep(100); } return false; })());
    // Z fits the selection (the second stack, selected by its bar); Shift+Z fits everything.
    const barOf = (i: number) => frames()[i].find('.stack-head');
    await barOf(1).trigger('pointerdown', { button: 0, clientX: 5, clientY: 5 });
    winEv('pointerup', { clientX: 5, clientY: 5 });
    await until(() => frames()[1].classes('selected'));
    await w.find('.canvas-container').trigger('keydown', { key: 'z' });
    const sel = tf(), f2 = rectOf(frames()[1]);
    check('Z with a stack selected: the view is on that stack, zoomed in no further than 125%',
      Math.abs((f2.x + f2.w / 2) * sel.s + sel.x - 400) < 1 && Math.abs((f2.y + f2.h / 2) * sel.s + sel.y - 300) < 1 && sel.s <= 1.25, JSON.stringify(sel));
    await w.find('.canvas-container').trigger('keydown', { key: 'Z', shiftKey: true });
    const all = tf();
    check('Shift+Z: everything — further out', all.s < sel.s, JSON.stringify(all));
    check('…saved to the canvas, for everyone', (await untilDb(`select jsonb_array_length(config->'stacks') as n from canvases where id = '${board}'`, (r) => r[0]?.n === 2)).length === 1);
    // Tab folds the selected stack, like a card; Tab again opens it.
    await w.find('.canvas-container').trigger('keydown', { key: 'Tab' });
    check('Tab with a stack selected folds it — saved to the canvas', await until(() => frames()[1].classes('collapsed'))
      && (await untilDb(`select config->'stacks'->1->>'collapsed' as c from canvases where id = '${board}'`, (r) => r[0]?.c === 'true')).length === 1);
    await w.find('.canvas-container').trigger('keydown', { key: 'Tab' });
    check('…Tab again opens it', await until(() => !frames()[1].classes('collapsed'))
      && (await untilDb(`select config->'stacks'->1->>'collapsed' as c from canvases where id = '${board}'`, (r) => r[0]?.c === 'false')).length === 1);

    /* ───────────────────────────────────────────────────────────────────── */
    console.log('\nS6. Dealt from a card: "Stack its Deliverables here"');
    const fBack = randomUUID();
    await post([
      { type: 'field.create', id: fBack, tableId: tWorks, name: 'Deliverables', key: 'deliverables', fieldType: 'backlink', options: { source_field_id: fWork } },
      { type: 'placement.add', id: randomUUID(), canvasId: board, recordId: ep102, x: 2000, y: 100, w: null, h: null, z: 50 },
      { type: 'placement.add', id: randomUUID(), canvasId: board, recordId: ep101, x: 2600, y: 100, w: null, h: null, z: 51 },
    ]);
    await until(() => !!cardOf('Ep 102') && !!cardOf('Ep 101'), 6000);
    await cardOf('Ep 102').trigger('contextmenu', { clientX: 20, clientY: 20 });
    check('a Work card\'s menu: its Deliverables stack is already here (made by hand in S5) — go to it',
      await until(() => menu().exists() && menu().find('.deal-stack').exists(), 4000) && menu().find('.deal-stack').text() === 'Go to its Deliverables stack', menu()?.text());
    await menu().find('.deal-stack').trigger('click');
    check('…which selects that stack and makes no third', await until(() => frames()[1].classes('selected'), 4000) && frames().length === 2);
    // Remove the hand-made first stack ("Work is Ep 101"): then the Ep 101 card can deal it again.
    await frames()[0].trigger('contextmenu', { clientX: 20, clientY: 20 });
    await until(() => menu().exists() && menu().find('.stack-remove').exists());
    await menu().find('.stack-remove').trigger('click');
    await until(() => frames().length === 1, 6000);
    await cardOf('Ep 101').trigger('contextmenu', { clientX: 20, clientY: 20 });
    check('with its stack gone, the Ep 101 card offers to stack its Deliverables here',
      await until(() => menu().exists() && menu().find('.deal-stack').exists(), 4000) && menu().find('.deal-stack').text() === 'Stack its Deliverables here', menu()?.text());
    const cardRect = rectOf(cardOf('Ep 101'));
    await menu().find('.deal-stack').trigger('click');
    check('…made at once, UNDER the card, about that record: its bar reads "Work is" and wears Ep 101 as a pill',
      await until(() => frames().length === 2, 4000) && (() => { const f = frames().find((x: any) => x.find('.stack-about').exists() && x.find('.stack-about').text() === 'Ep 101'); if (!f) return false; const r = rectOf(f); return r.x === cardRect.x && r.y === cardRect.y + cardRect.h + 16 && f.find('.stack-label').text() === 'Work is'; })(), frames().map((f: any) => f.text()).join(' | '));
    check('…and its matching records are placed into it', await until(() => !!cardOf('DCP') && cardOf('DCP').classes('stacked') && !!cardOf('ProRes') && cardOf('ProRes').classes('stacked'), 8000));
    const dealt = frames().find((x: any) => x.find('.stack-about').exists() && x.find('.stack-about').text() === 'Ep 101')!;
    await dealt.find('.stack-about').trigger('dblclick');
    check('double-click the pill on the bar: the record it is about comes up', await until(() => w.find('.ex').exists() && w.find('.ex').text().includes('Ep 101'), 4000), w.find('.ex')?.text?.().slice(0, 80));
    await w.find('.canvas-container').trigger('keydown', { key: 'Escape' });

    /* ───────────────────────────────────────────────────────────────────── */
    console.log('\nS7. A new stack starts from the canvas\'s context');
    // The client's own saves (the stack dealt in S6) must have landed first, or its queued update would replace this one.
    await untilDb(`select jsonb_array_length(config->'stacks') as n from canvases where id = '${board}'`, (r) => r[0]?.n === frames().length, 6000);
    await sleep(500);
    const cfgNow = (await pool.query(`select config from canvases where id = $1`, [board])).rows[0].config;
    const withDefault = await post([{ type: 'canvas.update', id: board, config: { ...cfgNow, defaults: [{ tableId: tWorks, recordId: ep102 }] } }]);
    check('the canvas is given a default: new records here are linked to Ep 102', withDefault.status === 200, (await withDefault.text()).slice(0, 200));
    check('…the bar shows it', await until(() => w.find('.defaults-bar').text().includes('Ep 102'), 6000), w.find('.defaults-bar')?.text());
    const before7 = frames().length;
    await w.find('.canvas-container').trigger('contextmenu', { clientX: 700, clientY: 560 });
    await until(() => menu().exists() && menu().find('.new-stack-here').exists(), 4000);
    await menu().find('.new-stack-here').trigger('click');
    check('"New stack here…" asks WHICH TABLE, as swatches', await until(() => menu().exists() && menu().findAll('.stack-of').length >= 2, 4000) && menu().findAll('.stack-of').some((b: any) => b.text() === 'Deliverables'), menu()?.text());
    await menu().findAll('.stack-of').find((b: any) => b.text() === 'Deliverables')!.trigger('click');
    check('the editor opens with that table chosen and the canvas\'s default already a filter line, marked',
      await until(() => ed().exists() && ed().findAll('.filter-lines .line').length === 1, 4000)
        && (ed().find('.stack-table').element as HTMLSelectElement).value === tDelivs && ed().find('.filter-lines .line .line-tag').text() === 'from this canvas'
        && await until(() => ed().find('.preview-line').text().includes('1 record matches'), 4000), ed()?.text().slice(0, 300));
    await ed().find('.add-filter').trigger('click');
    await until(() => ed().findAll('.filter-lines .line').length === 2);
    const l2 = () => ed().findAll('.filter-lines .line')[1];
    await l2().findAll('select')[0].setValue(fStatus);
    await until(() => l2().findAll('select').length >= 3);
    await l2().findAll('select')[1].setValue('eq');
    await l2().findAll('select')[2].setValue('todo');
    check('a line added by hand is not marked', await until(() => ed().findAll('.filter-lines .line .line-tag').length === 1) && !l2().find('.line-tag').exists());
    await ed().find('.stack-ok').trigger('click');
    check('Make stack: its bar reads only its OWN line — the context is true of everything here',
      await until(() => frames().length === before7 + 1, 4000) && await until(() => frames().some((f: any) => f.find('.stack-label').text() === 'Status is todo'), 4000), frames().map((f: any) => f.find('.stack-label').text()).join(' | '));
    const own7 = frames().find((f: any) => f.find('.stack-label').text() === 'Status is todo')!;
    check('…and it is about no one record (two lines are stored)', !own7.find('.stack-about').exists()
      && (await untilDb(`select jsonb_array_length(s->'filters') as n from canvases c, jsonb_array_elements(c.config->'stacks') s where c.id = '${board}' order by 1 desc limit 1`, (r) => r[0]?.n === 2)).length === 1);
    await own7.trigger('contextmenu', { clientX: 20, clientY: 20 });
    check('…its menu still reads the whole filter', await until(() => menu().exists() && menu().find('.stack-ctx-filter').exists(), 4000) && menu().find('.stack-ctx-filter').text() === 'Work is Ep 102 · Status is todo', menu()?.text());
    await w.find('.canvas-container').trigger('keydown', { key: 'Escape' });
  } finally {
    await ui.close();
  }
}

main().then(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error(e); console.log(`\nSUITE ABORTED — an exception ended it early; the tally above is incomplete`); process.exit(1); });
