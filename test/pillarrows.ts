/**
 * PILL ARROWS (contract/pillArrows.ts): a card that lists records as pills draws THOSE
 * records' links — "a Batch card's Files pills draw their Inputs".
 *
 *   P1  the rules, without a server: what a field's pills may draw, which arrows a row
 *       gives (a placed pill gives none; never back to the listing card), the look
 *       keeps and copies the setting, a row with arrows on has no line cap, where a
 *       pill's line is, and an end narrowed to the card's left/right edge
 *   P2  on a canvas: the Fields menu's "arrows" list; ticking it lists EVERY pill and
 *       draws an arrow from each used file's own line to the edit's card; a file given
 *       its own card hands its arrow to that card; unticking takes it all back
 *
 *   npm run test:pillarrows
 */
import { randomUUID } from 'node:crypto';
import { mountApp } from './uiHarness.js';
import { boardsTableMutations } from './harness.js';
import { pillArrowChoices, pillArrows, pillTableOf } from '../src/contract/pillArrows.js';
import { lookPart, mergeLook, pillArrowsFor } from '../src/contract/canvasConfig.js';
import { CARD_MAX_LINES, CARD_ROW_H, cardHeight, lineCount, pillPortY, rowLines, rowPortY } from '../src/client/canvas/cardLayout.js';
import { bestSides } from '../src/client/canvas/geometry.js';

let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

function pure() {
  console.log('\nP1. The rules, without a server');
  const id = randomUUID;
  const batches = id(), files = id(), edits = id(), pairs = id();
  const of = (table_id: string, type: string, options: Record<string, unknown> = {}) => ({ id: id(), table_id, type, options });
  const fBatch = of(files, 'link', { target_table_id: batches, single: true }), bFiles = of(batches, 'backlink', { source_field_id: fBatch.id });
  const fInputs = of(edits, 'link', { target_table_id: files }), bUsedIn = of(files, 'backlink', { source_field_id: fInputs.id });
  const fRenamed = of(files, 'link', { target_table_id: files });
  const fPair = of(pairs, 'link', { target_table_id: files }), bPair = of(files, 'backlink', { source_field_id: fPair.id });
  const fText = of(files, 'text');
  const all = [fBatch, bFiles, fInputs, bUsedIn, fRenamed, fPair, bPair, fText];
  const isJ = (t: string) => t === pairs;

  check('a Batch\'s Files column lists records of Files; an Edit\'s Inputs too; a text field lists nothing',
    pillTableOf(bFiles, all, isJ) === files && pillTableOf(fInputs, all, isJ) === files && pillTableOf(fText, all, isJ) === undefined);
  check('its pills may draw the Files table\'s other relations — not the Batch link the list itself is, not a junction column, not a text field',
    pillArrowChoices(bFiles, all, isJ).map((g) => g.id).join() === [bUsedIn.id, fRenamed.id].join(), pillArrowChoices(bFiles, all, isJ).map((g) => g.type).join());
  check('an Edit\'s Inputs pills may draw the file\'s Batch and its renames, not "used in" (that is the list)',
    pillArrowChoices(fInputs, all, isJ).map((g) => g.id).join() === [fBatch.id, fRenamed.id].join());
  check('a junction column offers nothing', pillArrowChoices(bPair, all, isJ).length === 0);

  const batch = id(), dx = id(), mx = id(), fx = id(), oev1 = id(), oev2 = id(), copy = id();
  const held = new Map<string, string[]>([[dx + bUsedIn.id, [oev1, oev2]], [fx + bUsedIn.id, [oev1]], [mx + fRenamed.id, [copy]], [dx + fBatch.id, [batch]]]);
  const linked = (r: string, f: string) => held.get(r + f) ?? [];
  const on = new Set([batch, oev1, copy]);
  const run = (placed: Set<string>, draw = [bUsedIn, fRenamed, fBatch]) => pillArrows({ card: batch, rowField: bFiles.id, pills: [dx, mx, fx], draw, linked, placed: (r) => placed.has(r) });
  const got = run(on);
  check('each pill draws its links to the cards that are HERE: a backlink\'s arrow is the real link (edit → file) with the pill standing in for the file',
    got.length === 3 && JSON.stringify(got[0]) === JSON.stringify({ field_id: fInputs.id, from_record: oev1, to_record: dx, stand: { end: 'to', card: batch, rowField: bFiles.id, index: 0 } }), JSON.stringify(got));
  check('…a link\'s runs pill → target, the pill standing in for the holder', JSON.stringify(got[1]) === JSON.stringify({ field_id: fRenamed.id, from_record: mx, to_record: copy, stand: { end: 'from', card: batch, rowField: bFiles.id, index: 1 } }));
  check('…the third pill\'s line is its own index', got[2].stand.index === 2 && got[2].to_record === fx);
  check('nothing is drawn to a record with no card here (OEV2), nor back to the listing card (the file\'s Batch)', !got.some((a) => a.from_record === oev2 || a.to_record === batch));
  check('a pill whose record HAS a card draws nothing — its card does', run(new Set([...on, dx])).every((a) => a.to_record !== dx && a.from_record !== dx) && run(new Set([...on, dx])).length === 2);
  check('no relation chosen: no arrows', run(on, []).length === 0);

  // The look.
  const look = { pillArrows: { [batches]: { [bFiles.id]: [bUsedIn.id] } } };
  check('the setting is part of a look and is read back per card table', pillArrowsFor(lookPart(look), batches).get(bFiles.id)?.join() === bUsedIn.id && pillArrowsFor(lookPart(look), files).size === 0);
  check('an empty list is refused (a field with no arrows has no entry)', Object.keys(lookPart({ pillArrows: { [batches]: { [bFiles.id]: [] } } })).length === 0);
  const merged = mergeLook({ cardFields: { [edits]: [fInputs.id] }, pillArrows: { [edits]: { [fInputs.id]: [fBatch.id] } } }, look);
  check('"copy card settings from": the source\'s pill arrows come along for its card tables; another table\'s stay',
    merged.pillArrows?.[batches]?.[bFiles.id]?.join() === bUsedIn.id && merged.pillArrows?.[edits]?.[fInputs.id]?.join() === fBatch.id, JSON.stringify(merged));
  check('…and a card table the source sets up WITHOUT pill arrows loses the target\'s', mergeLook(look, { cardFields: { [batches]: [bFiles.id] } }).pillArrows === undefined);

  // The card's arithmetic.
  const eight = { lines: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] };
  check('a row of eight is six lines and "+2 more"; with arrows on it is all eight', rowLines(eight) === CARD_MAX_LINES + 1 && rowLines({ ...eight, all: true }) === 8 && rowLines({ all: true }) === 1);
  const rows = [{}, { ...eight, all: true }, {}];
  const h = cardHeight(lineCount(rows), false, 0, 1);
  const y0 = pillPortY(1, 0, h, false, rows), y7 = pillPortY(1, 7, h, false, rows);
  check('a pill\'s line: the row\'s own port for the first, one row height further for each after', y0 === rowPortY(1, h, false, rows) && y7 === y0! + 7 * CARD_ROW_H, `${y0} ${y7}`);
  check('…the row after the list starts below its last pill', rowPortY(2, h, false, rows) === y7! + CARD_ROW_H);
  check('…null when folded, or when a hand-set height clips that line', pillPortY(1, 0, h, true, rows) === null && pillPortY(1, 7, y0! + 3 * CARD_ROW_H, false, rows) === null);

  // An end narrowed to left/right.
  const card = { x: 0, y: 0, w: 200, h: 400 }, line = { x: 0, y: 300, w: 200, h: 2 };
  const below = { x: 20, y: 600, w: 200, h: 80 }, right = { x: 600, y: 250, w: 200, h: 80 };
  check('a card straight below is reached by the bottom edge — but a PILL\'s line only by the card\'s left or right',
    bestSides(card, below, true).from === 'bottom' && ['left', 'right'].includes(bestSides(line, below, true, { from: ['left', 'right'] }).from));
  check('…toward a card on the right, by the right edge, at either end of the arrow', bestSides(line, right, true, { from: ['left', 'right'] }).from === 'right' && bestSides(right, line, true, { to: ['left', 'right'] }).to === 'right');
}

async function main() {
  pure();
  const ui = await mountApp(Number(process.env.TEST_PORT ?? 8852));
  const { w, win, pool, until, untilDb, post } = ui;
  try {
    console.log('\nP2. On a canvas');
    const tBatches = randomUUID(), tFiles = randomUUID(), tEdits = randomUUID(), tBoards = randomUUID();
    const fBName = randomUUID(), fFName = randomUUID(), fEName = randomUUID(), fBatch = randomUUID(), bFiles = randomUUID(), fInputs = randomUUID(), bUsedIn = randomUUID();
    const batch = randomUUID(), oev1 = randomUUID(), board = randomUUID();
    const names = ['DX', 'MX', 'FX', 'VO', 'BG', 'FOL', 'PFX', 'MIX'], fileIds = names.map(() => randomUUID());
    const [dx, , fx] = fileIds;
    const pos = (id: string, position: number) => ({ type: 'field.update', id, position });
    const setup = await post([
      { type: 'table.create', id: tBatches, name: 'Batches', singularName: 'Batch' }, { type: 'table.create', id: tFiles, name: 'Files', singularName: 'File' },
      { type: 'table.create', id: tEdits, name: 'Edits', singularName: 'Edit' }, ...boardsTableMutations(tBoards),
      { type: 'field.create', id: fBName, tableId: tBatches, name: 'Name', key: 'name', fieldType: 'text' }, pos(fBName, 0),
      { type: 'field.create', id: fFName, tableId: tFiles, name: 'Name', key: 'name', fieldType: 'text' }, pos(fFName, 0),
      { type: 'field.create', id: fEName, tableId: tEdits, name: 'Name', key: 'name', fieldType: 'text' }, pos(fEName, 0),
      { type: 'field.create', id: fBatch, tableId: tFiles, name: 'Batch', key: 'batch', fieldType: 'link', options: { target_table_id: tBatches, single: true } },
      { type: 'field.create', id: bFiles, tableId: tBatches, name: 'Files', key: 'files', fieldType: 'backlink', options: { source_field_id: fBatch } },
      { type: 'field.create', id: fInputs, tableId: tEdits, name: 'Inputs', key: 'inputs', fieldType: 'link', options: { target_table_id: tFiles } },
      { type: 'field.create', id: bUsedIn, tableId: tFiles, name: 'Used in', key: 'used_in', fieldType: 'backlink', options: { source_field_id: fInputs } },
      { type: 'record.create', id: batch, tableId: tBatches, data: { name: 'Mix v3' } }, { type: 'record.create', id: oev1, tableId: tEdits, data: { name: 'OEV1' } },
      ...fileIds.flatMap((id, i) => [{ type: 'record.create', id, tableId: tFiles, data: { name: names[i] } }, { type: 'link.add', id: randomUUID(), fieldId: fBatch, fromRecord: id, toRecord: batch }]),
      { type: 'link.add', id: randomUUID(), fieldId: fInputs, fromRecord: oev1, toRecord: dx }, { type: 'link.add', id: randomUUID(), fieldId: fInputs, fromRecord: oev1, toRecord: fx },
      { type: 'record.create', id: board, tableId: tBoards, data: { name: 'Mix board' } },
      { type: 'placement.add', id: randomUUID(), canvasId: board, recordId: batch, x: 100, y: 100, w: null, h: null, z: 1 },
      { type: 'placement.add', id: randomUUID(), canvasId: board, recordId: oev1, x: 900, y: 100, w: null, h: null, z: 2 },
    ]);
    check('fixture accepted', setup.status === 200, (await setup.text()).slice(0, 300));

    const cardOf = (name: string) => w.findAll('.canvas-world .card').find((x: any) => x.find('.card-label').text() === name)!;
    const rectOf = (el: any) => { const st = el.attributes('style') ?? ''; const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(st)!; const wm = /width:\s*([\d.]+)px/.exec(st)!; const hm = /height:\s*([\d.]+)px/.exec(st)!; return { x: Number(m[1]), y: Number(m[2]), w: Number(wm[1]), h: Number(hm[1]) }; };
    const menu = () => w.find('.canvas-container .ctx');
    const arrows = () => w.findAll('.arrow-layer .arrow');
    const pills = () => cardOf('Mix v3').findAll('.card-list.pills .record-pill, .card-list.pills .pill').length || cardOf('Mix v3').findAll('.card-list.pills .card-line:not(.more)').length;
    const tipOf = (a: any) => { const n = a.find('.arrow-line').attributes('d')!.match(/-?[\d.]+/g)!.map(Number); return { x: n[n.length - 2], y: n[n.length - 1] }; };

    win.location.hash = `#/all/canvas/${board}`; win.dispatchEvent(new (win as any).HashChangeEvent('hashchange'));
    await until(() => !!cardOf('Mix v3') && !!cardOf('OEV1'), 12000);
    check('before: the Batch card lists six of its eight files and "+2 more", and no arrow is drawn (no file has a card)',
      await until(() => cardOf('Mix v3').find('.card-line.more').exists(), 6000) && cardOf('Mix v3').find('.card-line.more').text() === '+2 more' && pills() === 6 && arrows().length === 0, `${pills()} pills, ${arrows().length} arrows`);
    const hBefore = rectOf(cardOf('Mix v3')).h;

    await cardOf('Mix v3').trigger('contextmenu', { clientX: 20, clientY: 20 });
    await until(() => menu().exists());
    await menu().findAll('button').find((b: any) => /^Fields on/.test(b.text()))!.trigger('click');
    const line = () => menu().find(`.field-choice[data-field="${bFiles}"]`);
    check('Fields on Batches cards: the Files line has an "arrows" button', await until(() => line().exists() && line().find('.field-arrows').exists(), 4000) && line().find('.field-arrows').text() === 'arrows', menu()?.text().slice(0, 200));
    await line().find('.field-arrows').trigger('click');
    check('…which lists what a File pill could draw: Used in — not Batch, the list itself',
      await until(() => line().find('.field-arrow-list').exists(), 4000) && line().findAll('.field-arrow').map((l: any) => l.text().trim()).join() === 'Used in', line()?.text());
    await line().find(`.field-arrow[data-field="${bUsedIn}"] input`).setValue(true);

    check('ticked: the card lists EVERY file — eight pills, no "+N more" — and is two lines taller than six-and-a-more',
      await until(() => !cardOf('Mix v3').find('.card-line.more').exists() && pills() === 8, 6000) && rectOf(cardOf('Mix v3')).h === hBefore + CARD_ROW_H, `${pills()} pills, h ${rectOf(cardOf('Mix v3')).h} from ${hBefore}`);
    check('…two arrows are drawn, both the Inputs link, each keyed with the card that lists the file',
      await until(() => arrows().length === 2, 6000) && arrows().every((a: any) => a.attributes('data-field') === fInputs && a.attributes('data-key')!.endsWith(`|@${batch}`))
        && arrows().map((a: any) => a.attributes('data-key')!.split('|')[2]).sort().join() === [dx, fx].sort().join(), arrows().map((a: any) => a.attributes('data-key')).join(' '));
    const b = rectOf(cardOf('Mix v3'));
    const tip = (file: string) => tipOf(arrows().find((a: any) => a.attributes('data-key')!.split('|')[2] === file)!);
    check('…each arrives at the Batch card\'s right edge (the edit is to the right), on its own pill\'s line: DX the first, FX two lines down',
      tip(dx).x > b.x + b.w && tip(dx).x <= b.x + b.w + 16 && tip(fx).x === tip(dx).x && tip(fx).y === tip(dx).y + 2 * CARD_ROW_H && tip(dx).y > b.y && tip(fx).y < b.y + b.h, `${JSON.stringify(tip(dx))} ${JSON.stringify(tip(fx))} card ${JSON.stringify(b)}`);
    check('…the button says how many, and the setting is saved with the card settings (the Boards table\'s shared look)',
      line().find('.field-arrows').text() === 'arrows · 1'
        && (await untilDb(`select canvas_look->'pillArrows'->'${tBatches}'->'${bFiles}' as v from tables where id = '${tBoards}'`, (r) => Array.isArray(r[0]?.v) && r[0].v[0] === bUsedIn)).length === 1);

    // A file given its own card: its arrow is its card's now.
    await post([{ type: 'placement.add', id: randomUUID(), canvasId: board, recordId: dx, x: 500, y: 500, w: null, h: null, z: 5 }]);
    check('DX is given its own card: the Inputs arrow now runs to THAT card (which also draws its real Batch link), and only FX\'s still hangs on its pill',
      await until(() => !!cardOf('DX') && arrows().length === 3 && arrows().some((a: any) => a.attributes('data-key') === `${fInputs}|${oev1}|${dx}`), 6000)
        && arrows().filter((a: any) => a.attributes('data-key')!.includes('|@')).length === 1 && arrows().some((a: any) => a.attributes('data-key') === `${fInputs}|${oev1}|${fx}|@${batch}`) && arrows().some((a: any) => a.attributes('data-key') === `${fBatch}|${dx}|${batch}`), arrows().map((a: any) => a.attributes('data-key')).join(' '));

    await line().find(`.field-arrow[data-field="${bUsedIn}"] input`).setValue(false);
    check('unticked: back to six pills and "+2 more"; only the real card-to-card arrows are left',
      await until(() => cardOf('Mix v3').find('.card-line.more').exists() && arrows().length === 2, 6000) && pills() === 6 && arrows().every((a: any) => !a.attributes('data-key')!.includes('|@')));
    check('…and the setting is gone from the look, not left as an empty list',
      (await untilDb(`select canvas_look->'pillArrows' as v from tables where id = '${tBoards}'`, (r) => r[0]?.v === null || r[0]?.v === undefined)).length === 1);
    void pool;
  } finally {
    await ui.close();
  }
}

main().then(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error(e); console.log(`\nSUITE ABORTED — an exception ended it early; the tally above is incomplete`); process.exit(1); });
