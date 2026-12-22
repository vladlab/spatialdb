/**
 * SEMANTIC ZOOM (client/canvas/zoomDetail.ts) — zoomed far out, a card is its name.
 *
 *   Z1  the rule      far below where 12px rows are 6.5px on screen; back 10% above
 *                     that; the UI scale moves the threshold; off is never far
 *   Z2  the far title the largest size that fits the card's box under the strip, broken
 *                     where a near title breaks; a mark's row is kept; a folded card
 *                     gets the near size, cut to what fits
 *   Z3  the config    `semanticZoom` is on unless false; it is not part of the look
 *   Z4  the app       the far face is on the card from the start; the world layer's
 *                     `far` class follows the zoom with hysteresis; the card's box
 *                     never changes; the bar's switch writes this canvas only, and
 *                     one Ctrl+Z puts it back
 */
import { randomUUID } from 'node:crypto';
import { CARD_HEAD_H, CARD_TITLE_PX, cardHeight } from '../src/client/canvas/cardLayout.js';
import { FAR_MARK_H, FAR_MAX_PX, FAR_PAD_Y, ZOOM_HYSTERESIS, farBelow, farTitle, nextFar } from '../src/client/canvas/zoomDetail.js';
import { CanvasConfig, LOOK_KEYS, lookPart, semanticZoomOn, withoutLook } from '../src/contract/canvasConfig.js';
import { mountApp } from './uiHarness.js';

let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
/** The headless measure textWidth.ts falls back to: an average glyph. */
const measure = (t: string, px: number, weight: '' | 'bold' = '') => t.length * px * (weight ? 0.6 : 0.56);

function pure() {
  console.log('Z1. The rule');
  const t = farBelow();
  check('the threshold is where 12px rows are 6.5px on screen', Math.abs(t - 6.5 / 12) < 1e-9, String(t));
  check('near at 100%, far well below the threshold', !nextFar(false, 1) && nextFar(false, t - 0.01));
  check('exactly at the threshold is still near', !nextFar(false, t));
  check('once far, it stays far inside the hysteresis gap…', nextFar(true, t * (1 + ZOOM_HYSTERESIS) - 0.001));
  check('…and comes back at the top of it', !nextFar(true, t * (1 + ZOOM_HYSTERESIS)));
  check('…while a near canvas in the same gap stays near (no flicker either way)', !nextFar(false, t * 1.05));
  check('a larger UI scale keeps cards readable further out', farBelow(1.5) < t && !nextFar(false, t - 0.01, 1.5));

  console.log('\nZ2. The far title');
  const h = cardHeight(3, false);
  const short = farTitle('Festival DCP', 240, h, measure);
  const boxH = h - 2 - CARD_HEAD_H - 2 * FAR_PAD_Y;
  check('a short name is drawn much larger than the near title', short.px > CARD_TITLE_PX * 1.8 && short.px <= FAR_MAX_PX, JSON.stringify(short));
  check('…and its lines fit the box under the strip', short.lines.length * short.lineH <= boxH, `${short.lines.length} × ${short.lineH} in ${boxH}`);
  check('a taller box never gives a smaller name', farTitle('Festival DCP', 240, h + 40, measure).px >= short.px);
  check('every line fits the width at that size', short.lines.every((l) => measure(l, short.px, 'bold') <= 240), JSON.stringify(short.lines));
  const LONG = 'SHOW_EP101_TextedMaster_ProRes4444XQ_UHD_2398_20261112.mov';
  const long = farTitle(LONG, 320, cardHeight(3, false, 0, 2), measure);
  check('a filename breaks after _ - . and joins back whole', long.lines.length > 1 && long.lines.join('') === LONG && long.lines.slice(0, -1).every((l) => /[_\-.]$/.test(l)), JSON.stringify(long));
  check('a longer name is drawn smaller than a short one in the same box', farTitle(LONG, 240, h, measure).px < short.px);
  const marked = farTitle('Festival DCP', 240, h, measure, true);
  check('a verdict mark keeps its row: the name gets less height', marked.px <= short.px && marked.lines.length * marked.lineH <= boxH - FAR_MARK_H, JSON.stringify(marked));
  const folded = farTitle(LONG, 320, cardHeight(0, true, 0, 2), measure);
  check('a folded card is its title at the near size, the same lines', folded.px === CARD_TITLE_PX && folded.lines.join('') === LONG, JSON.stringify(folded));
  const cramped = farTitle(LONG, 320, cardHeight(0, true, 0, 1), measure);
  check('a box too short for the lines: cut to what fits, ending in …', cramped.px === CARD_TITLE_PX && cramped.lines.length === 1 && cramped.lines[0].endsWith('…'), JSON.stringify(cramped));
  check('an empty title is one empty line (the card says "untitled")', JSON.stringify(farTitle('', 240, h, measure).lines) === '[""]');
  check('the same inputs give the same answer (it is arithmetic)', JSON.stringify(farTitle(LONG, 320, 200, measure)) === JSON.stringify(farTitle(LONG, 320, 200, measure)));

  console.log('\nZ3. The config');
  check('on when the config says nothing', semanticZoomOn({ cardFields: {} }) && semanticZoomOn(undefined) && semanticZoomOn(null));
  check('off only when it says false', !semanticZoomOn({ cardFields: {}, semanticZoom: false }) && semanticZoomOn({ cardFields: {}, semanticZoom: true }));
  check('the server\'s schema takes the key', CanvasConfig.safeParse({ cardFields: {}, semanticZoom: false }).success);
  check('it is not part of the look (never shared, never copied)', !(LOOK_KEYS as readonly string[]).includes('semanticZoom') && !('semanticZoom' in lookPart({ semanticZoom: false, hideEmpty: true })));
  check('a canvas that drops its own look keeps it', withoutLook({ cardFields: {}, ownLook: true, hideEmpty: true, semanticZoom: false }).semanticZoom === false);
}

async function app() {
  console.log('\nZ4. The app');
  const ui = await mountApp(Number(process.env.TEST_PORT ?? 8871));
  const { w, win, until, untilDb, post, nav } = ui;
  try {
    const tFiles = randomUUID(), tBoards = randomUUID(), sec = randomUUID();
    const fName = randomUUID(), fCodec = randomUUID(), fBName = randomUUID(), board = randomUUID(), file = randomUUID();
    const NAME = 'SHOW_EP101_TextedMaster_ProRes4444XQ_UHD_2398_20261112.mov';
    const pos = (id: string, position: number) => ({ type: 'field.update', id, position });
    const setup = await post([
      { type: 'table.create', id: tFiles, name: 'Files' }, { type: 'table.create', id: tBoards, name: 'Boards', kind: 'canvas' },
      { type: 'field.create', id: fBName, tableId: tBoards, name: 'Name', key: 'name', fieldType: 'text' }, pos(fBName, 0),
      { type: 'field.create', id: fName, tableId: tFiles, name: 'Name', key: 'name', fieldType: 'text' }, pos(fName, 0),
      { type: 'field.create', id: fCodec, tableId: tFiles, name: 'Codec', key: 'codec', fieldType: 'text' }, pos(fCodec, 1),
      { type: 'record.create', id: file, tableId: tFiles, data: { name: NAME, codec: 'ProRes 4444 XQ' } },
      { type: 'record.create', id: board, tableId: tBoards, data: { name: 'Zoom board' } },
      { type: 'placement.add', id: randomUUID(), canvasId: board, recordId: file, x: 60, y: 60, w: null, h: null, z: 1 },
      { type: 'section.create', id: sec, name: 'Post', icon: '🎬' },
      { type: 'section.update', id: sec, tableIds: [tFiles, tBoards] },
    ]);
    check('fixture accepted', setup.status === 200, (await setup.text()).slice(0, 300));
    await nav.section(sec);
    await until(() => nav.canvasNames().includes('Zoom board'), 8000);
    await nav.openCanvas(board);
    const card = () => w.find('.canvas-world .card');
    await until(() => card().exists(), 8000);
    const world = () => w.find('.canvas-world');
    const btn = (title: string) => w.findAll('.canvas-controls button').find((b: any) => b.attributes('title') === title)!;
    const sw = () => w.find('.canvas-controls .zoom-detail');
    const out = async () => { await btn('Zoom out').trigger('click'); }, inn = async () => { await btn('Zoom in').trigger('click'); };

    check('the bar says cards go to names when far', sw().exists() && sw().text() === 'far: names' && sw().classes().includes('active'), sw().exists() ? sw().text() : 'no switch');
    check('the card carries its far face from the start', card().classes().includes('has-far') && card().find('.card-far').exists());
    const farLines = card().findAll('.card-far-line').map((l: any) => l.text());
    check('…with the whole name on it', farLines.join('') === NAME, JSON.stringify(farLines));
    check('…and it is hidden from assistive tech (the title is already there)', card().find('.card-far').attributes('aria-hidden') === 'true');
    check('at 100% the canvas is near', !world().classes().includes('far'));
    const box = () => { const s = card().attributes('style') ?? ''; return (s.match(/width: [^;]+/)?.[0] ?? '') + ' ' + (s.match(/(?:^|; )height: [^;]+/)?.[0] ?? ''); };
    const nearBox = box();

    await out(); await out(); await out();            // 1 / 1.2³ ≈ 0.579: above 0.542
    check('three steps out (58%) is still near', !world().classes().includes('far'), w.find('.canvas-controls .zoom').text());
    await out();                                       // ≈ 0.482
    check('a fourth (48%) is far', world().classes().includes('far'), w.find('.canvas-controls .zoom').text());
    check('the card\'s box did not change', box() === nearBox, `${nearBox} → ${box()}`);
    check('the title and rows are still in the DOM (they fade, they are not removed)', card().find('.card-label').exists() && card().findAll('.card-field').length > 0);
    await inn();                                       // back to ≈ 0.579: inside the gap
    check('one step back in (58%) stays far: hysteresis', world().classes().includes('far'));
    await inn();                                       // ≈ 0.694
    check('another (69%) is near again', !world().classes().includes('far'));

    await out(); await out();
    check('(far again, to switch it off from there)', world().classes().includes('far'));
    await sw().trigger('click');
    const off = await untilDb(`select config from canvases where id = '${board}'`, (r) => r[0]?.config?.semanticZoom === false);
    check('the switch writes semanticZoom: false on THIS canvas', off[0]?.config?.semanticZoom === false, JSON.stringify(off[0]?.config));
    check('…and nothing on any table\'s shared look', (await ui.pool.query(`select count(*)::int n from tables where canvas_look is not null`)).rows[0].n === 0);
    check('the canvas is near at once, zoomed out as it is', await until(() => !world().classes().includes('far')) && sw().text() === 'far: full cards');
    check('cards drop the far face', !card().classes().includes('has-far') && !card().find('.card-far').exists());
    check('the box is still the same', box() === nearBox);

    win.dispatchEvent(new (win as any).KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    const back = await untilDb(`select config from canvases where id = '${board}'`, (r) => r[0]?.config?.semanticZoom !== false);
    check('one Ctrl+Z switches it back on', back[0]?.config?.semanticZoom !== false && await until(() => world().classes().includes('far') && card().find('.card-far').exists()));
    await sw().trigger('click');
    await untilDb(`select config from canvases where id = '${board}'`, (r) => r[0]?.config?.semanticZoom === false);
    await sw().trigger('click');
    const on = await untilDb(`select config from canvases where id = '${board}'`, (r) => !('semanticZoom' in (r[0]?.config ?? {})));
    check('switched on by hand, the key is simply gone (on is the default)', !('semanticZoom' in on[0].config), JSON.stringify(on[0].config));
  } finally { await ui.close(); }
}

async function main() {
  pure();
  if (process.env.DB_URL) await app(); else console.log('\nZ4 skipped: no DB_URL');
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
