/**
 * The Incoming tray in the web app (client/incoming.ts, components/IncomingTray.vue,
 * tools/fileDrop.ts `runIncomingDrop`) — HELPER-BRIEF.md H3.
 *
 * The real app in a simulated DOM, in a plain BROWSER (no `window.__TAURI__`: that
 * is the point — nothing here can ask a shell for anything). A helper is played by
 * `fetch` with a real helper token against the real server. happy-dom has no
 * layout, so "where" is not tested: a placeholder is carried by pointer events to a
 * point that is not over the tray, and the grid's row-under-the-pointer is stubbed
 * as test/filedrop.ts does.
 *
 *   T1  the tray appears with the first item, and only then; what a placeholder says
 *   T2  the stream: an item arrives, its bar moves, it becomes whole — no reload
 *   T3  a placeholder dropped on a table: a record, with the RECIPE applied to what
 *       the helper read; the item leaves the tray
 *   T4  one still being read cannot be carried; several selected go together
 *   T5  nothing invisible: a path that is already a record; onto a record
 *   T6  dismissing; Settings › Helpers and revoking
 */
import { createHash, randomUUID } from 'node:crypto';
import { mountApp, sleep } from './uiHarness.js';
import type { IncomingItem } from '../src/contract/incoming.js';

let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

const T0 = 1_795_000_000;
const TOKEN = 'sdh_' + 'x'.repeat(43);
const item = (name: string, over: Partial<IncomingItem> = {}, unit: Partial<IncomingItem['unit']> = {}): IncomingItem => {
  const path = `/Volumes/san/show/${name}`;
  return { id: randomUUID(), kind: 'file',
    unit: { kind: 'file', path, name, extension: name.split('.').pop()!, media: 'video', manifest: { kind: 'file', size: 1000, stat: { files: 1, bytes: 1000, modified: T0 } },
            file_count: 1, total_size: 1000, modified: '2026-12-22', mtime: T0, probe_target: path, members: [], bundle_type: null, cpl_title: null, ...unit },
    outputs: { ffprobe: { 'ffprobe.version': '7.1', container_raw: 'mov,mp4,m4a,3gp,3g2,mj2', width: 1920, height: 1080, frame_rate: 23.976 } },
    errors: {}, progress: null, host: 'color01', helper: '0.1.0', ...over };
};

let ontoRow: Element | null = null;

async function main() {
  const ui = await mountApp(Number(process.env.TEST_PORT ?? 8841));
  const { w, win, pool, until, untilDb, post, nav, API } = ui;
  // The harness wraps fetch with the app's cookie; a HELPER has no cookie — it has a token. (AUTH_DISABLED makes every session the first admin; a helper route still wants a real helper token.)
  const me = (await pool.query(`select id from users order by (role = 'admin') desc, created_at limit 1`)).rows[0].id as string;
  await pool.query(`delete from helper_tokens`); await pool.query(`delete from incoming`);
  await pool.query(`insert into helper_tokens (user_id, token_hash, host) values ($1, $2, 'color01')`, [me, createHash('sha256').update(TOKEN).digest('hex')]);
  const helper = (path: string, body: unknown) => fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) });
  const send = async (i: IncomingItem) => { const r = await helper('/api/helper/incoming', i); if (r.status !== 200) throw new Error(`helper: ${r.status} ${await r.text()}`); return i; };

  try {
    const tFiles = randomUUID();
    const f = { name: randomUUID(), path: randomUUID(), manifest: randomUUID(), media: randomUUID(), width: randomUUID(), rate: randomUUID(), container: randomUUID() };
    const pos = (id: string, position: number) => ({ type: 'field.update', id, position });
    const r0 = await post([
      { type: 'table.create', id: tFiles, name: 'Files' },
      { type: 'field.create', id: f.name, tableId: tFiles, name: 'Name', key: 'name', fieldType: 'text' }, pos(f.name, 0),
      { type: 'field.create', id: f.path, tableId: tFiles, name: 'Path', key: 'path', fieldType: 'file_path' }, pos(f.path, 1),
      { type: 'field.create', id: f.manifest, tableId: tFiles, name: 'Manifest', key: 'manifest', fieldType: 'structured', options: { shape: 'manifest' } }, pos(f.manifest, 2),
      { type: 'field.create', id: f.media, tableId: tFiles, name: 'Media', key: 'media', fieldType: 'select', options: { choices: ['video', 'audio', 'document'] } }, pos(f.media, 3),
      { type: 'field.create', id: f.width, tableId: tFiles, name: 'Width', key: 'width', fieldType: 'number' }, pos(f.width, 4),
      { type: 'field.create', id: f.rate, tableId: tFiles, name: 'Rate', key: 'frame_rate', fieldType: 'number' }, pos(f.rate, 5),
      { type: 'field.create', id: f.container, tableId: tFiles, name: 'Container', key: 'container', fieldType: 'select', options: { vocabulary: 'container' } }, pos(f.container, 6),
      { type: 'table.update', id: tFiles, tools: { file_drop: { steps: [
        { analyzer: 'filesystem', map: { path: f.path, name: f.name, manifest: f.manifest, media: f.media } },
        // Height is NOT mapped: the helper read it, this table has no use for it.
        { analyzer: 'ffprobe', map: { width: f.width, frame_rate: f.rate, container: f.container } },
      ] } } },
    ]);
    if (r0.status !== 200) throw new Error(`fixture: ${await r0.text()}`);
    win.location.hash = `#/all/table/${tFiles}`; win.dispatchEvent(new (win as any).HashChangeEvent('hashchange'));
    await until(() => w.find('.gridview').exists(), 8000);
    (win.document as any).elementsFromPoint = () => (ontoRow ? [ontoRow] : []);

    const tray = () => w.find('.incoming');
    const names = () => w.findAll('.in-item .in-name').map((n: any) => n.text());
    const el = (id: string) => w.find(`.in-item[data-incoming="${id}"]`);
    const ptr = (type: string, x: number, y: number, init: Record<string, unknown> = {}) => new (win as any).PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, ...init });
    /** Carry a placeholder out of the tray and let go over the view. */
    const carry = async (id: string, to = { x: 400, y: 300 }) => {
      el(id).element.dispatchEvent(ptr('pointerdown', 10, 10));
      (win as any).dispatchEvent(ptr('pointermove', 200, 200));
      (win as any).dispatchEvent(ptr('pointermove', to.x, to.y));
      await sleep(30);
      const lit = w.find('.file-drop').exists();
      (win as any).dispatchEvent(ptr('pointerup', to.x, to.y));
      return lit;
    };
    const click = (id: string, init: Record<string, unknown> = {}) => { el(id).element.dispatchEvent(ptr('pointerdown', 10, 10, init)); (win as any).dispatchEvent(ptr('pointerup', 10, 10, init)); };
    const records = async (n: number) => untilDb(`select id, data from records where table_id = '${tFiles}' order by created_at, id`, (rows) => rows.length >= n);
    const notices = () => w.findAll('.desk-notice').map((n: any) => n.text()).join(' | ');
    const inTray = async () => (await pool.query(`select id from incoming`)).rows.map((r) => r.id as string);

    console.log('\nT1. The tray is there when something is waiting, and only then');
    check('with nothing waiting there is no tray at all', !tray().exists() && !w.find('.frame').classes('has-incoming'));
    const a = await send(item('OEV3_TXTD_UHD.mov'));
    check('an item sent by a helper brings it up, with no reload', await until(() => tray().exists()) && names().join() === 'OEV3_TXTD_UHD.mov');
    check('…as the frame\'s own column (the app gives up the width; nothing floats)', w.find('.frame').classes('has-incoming') && w.find('.frame > .incoming').exists() && w.find('.frame > .app').exists());
    check('a placeholder says what it is, how big, and whose computer the path is on', el(a.id).find('.in-kind').text() === 'video' && /1000 B|1\.00 KB|1 KB/.test(el(a.id).find('.in-detail').text()) && /color01/.test(el(a.id).find('.in-detail').text()), el(a.id).text());
    check('…with its full path as the tooltip', (el(a.id).attributes('title') ?? '').startsWith('/Volumes/san/show/OEV3_TXTD_UHD.mov'));
    check('it is not a record, and the log knows nothing of it', (await pool.query(`select 1 from records where table_id = $1`, [tFiles])).rowCount === 0);

    console.log('\nT2. Progress is never invisible');
    const b = await send(item('OEV3_MIX_51.wav', { outputs: {}, progress: { label: 'ffprobe', fraction: null } }, { media: 'audio' }));
    check('an item still being read is in the tray at once, with a bar that claims no number', await until(() => el(b.id).exists()) && el(b.id).find('.in-progress.unknown').exists() && !el(b.id).classes('ready') && /ffprobe…/.test(el(b.id).find('.in-detail').text()));
    check('the foot says how many are still being read', /1 still being read/.test(w.find('.in-foot').text()));
    await helper('/api/helper/progress', { id: b.id, progress: { label: 'md5', fraction: 0.4 } });
    check('a measured step fills the bar to where it is', await until(() => el(b.id).find('.in-progress:not(.unknown) span').exists() && (el(b.id).find('.in-progress span').attributes('style') ?? '').includes('40%')) && /md5…/.test(el(b.id).find('.in-detail').text()), el(b.id).html());

    console.log('\nT4a. One still being read cannot be carried');
    const litB = await carry(b.id);
    await sleep(150);
    check('dragging it does nothing: no overlay, no record, still in the tray', !litB && (await pool.query(`select 1 from records where table_id = $1`, [tFiles])).rowCount === 0 && el(b.id).exists());
    await send({ ...b, outputs: { ffprobe: { 'ffprobe.version': '7.1', container_raw: 'wav', audio_channels: 6 } }, progress: null });
    check('the helper sends it again, whole: the bar goes, it can be picked up', await until(() => el(b.id).classes('ready') && !el(b.id).find('.in-progress').exists()));

    console.log('\nT3. A placeholder dropped on a table');
    const litA = await carry(a.id);
    const [ra] = await records(1);
    check('while it is carried the file overlay is up and says where it would go', litA);
    check('letting go over the Files grid makes the record', !!ra && ra.data.name === 'OEV3_TXTD_UHD.mov' && ra.data.path === '/Volumes/san/show/OEV3_TXTD_UHD.mov' && ra.data.media === 'video', JSON.stringify(ra?.data));
    const [ra2] = await untilDb(`select data from records where id = '${ra.id}'`, (rows) => rows[0]?.data.width === 1920);
    check('…and the table\'s RECIPE is applied to what the helper read: mapped outputs written, the vocabulary looked up, the unmapped one (height) left out',
      ra2.data.width === 1920 && ra2.data.frame_rate === 23.976 && ra2.data.container === 'QuickTime' && !('height' in ra2.data), JSON.stringify(ra2.data));
    check('the manifest carries the size and date, so a later drop onto it can be compared', ra2.data.manifest?.stat?.bytes === 1000 && ra2.data.manifest?.stat?.modified === T0);
    const via = (await pool.query(`select distinct via from mutations where via is not null`)).rows.map((r) => r.via);
    check('they are ordinary mutations tagged file_drop', via.join() === 'file_drop', via.join());
    check('the item has left the tray — here and on the server', await until(() => !el(a.id).exists()) && !(await inTray()).includes(a.id));
    check('the notice is the file drop\'s own', /File drop → Files: 1 new/.test(notices()), notices());

    console.log('\nT4b. Several selected go together');
    const c = await send(item('reel1.mov')), d = await send(item('reel2.mov')), e = await send(item('reel3.mov'));
    await until(() => names().length === 4);
    click(c.id); await sleep(20);
    check('a click selects one', el(c.id).classes('sel') && !el(d.id).classes('sel'));
    click(d.id, { ctrlKey: true }); await sleep(20);
    check('Ctrl+click adds another; the foot says a drag takes them all', el(c.id).classes('sel') && el(d.id).classes('sel') && /2 selected/.test(w.find('.in-foot').text()));
    await carry(d.id);
    const after = await records(3);
    check('dragging one of the selected places both — and not the unselected third', after.map((r) => r.data.name).sort().join() === 'OEV3_TXTD_UHD.mov,reel1.mov,reel2.mov' && await until(() => !el(c.id).exists() && !el(d.id).exists()) && el(e.id).exists(), after.map((r) => r.data.name).join());
    check('…as ONE undo step', await (async () => { w.find('.topbar .hist').element.dispatchEvent(new (win as any).MouseEvent('click', { bubbles: true })); const rows = await untilDb(`select 1 from records where table_id = '${tFiles}'`, (r) => r.length === 1); return rows.length === 1; })());

    console.log('\nT5. Nothing invisible');
    const again = await send(item('OEV3_TXTD_UHD.mov'));
    await until(() => el(again.id).exists());
    await carry(again.id);
    check('a file whose path is already a record is NOT added again — the dialog says so', await until(() => nav.dialogs.seen.some((t) => /Already in Files/.test(t))), nav.dialogs.seen.join(' | '));
    await sleep(200);
    check('…and its placeholder stays in the tray, to be dropped onto that record or dismissed', el(again.id).exists() && (await inTray()).includes(again.id) && (await records(1)).length === 1);
    // Onto the record itself: same path, size and date.
    ontoRow = w.find(`.gridview tr.row[data-record-id="${ra.id}"]`).element;
    await carry(again.id, { x: 301, y: 201 });
    check('dropped ONTO its own record: "nothing to update", and the placeholder is done with', await until(() => /nothing to update/.test(notices())) && await until(() => !el(again.id).exists()), notices());
    // A different file onto that record: the compare dialog; cancelled, nothing changes and the item stays.
    const other = await send(item('OEV3_TXTD_UHD_v2.mov', {}, { total_size: 2000, manifest: { kind: 'file', size: 2000, stat: { files: 1, bytes: 2000, modified: T0 + 60 } } }));
    await until(() => el(other.id).exists());
    nav.dialogs.cancelNext = true;
    await carry(other.id, { x: 301, y: 201 });
    check('a DIFFERENT file onto a record asks first, both sides shown', await until(() => nav.dialogs.seen.some((t) => /Replace file info\?/.test(t))) && /2,000 bytes/.test(nav.dialogs.bodies.join('\n')), nav.dialogs.seen.join(' | '));
    await sleep(200);
    check('…cancelled: the record is as it was and the placeholder is still in the tray', (await records(1))[0].data.path === '/Volumes/san/show/OEV3_TXTD_UHD.mov' && el(other.id).exists());
    await carry(other.id, { x: 301, y: 201 });
    const [rep] = await untilDb(`select data from records where id = '${ra.id}'`, (rows) => rows[0]?.data.path === '/Volumes/san/show/OEV3_TXTD_UHD_v2.mov');
    check('…confirmed: the record takes the new file\'s info, re-read from what the helper sent', rep.data.name === 'OEV3_TXTD_UHD_v2.mov' && rep.data.manifest.stat.bytes === 2000 && rep.data.width === 1920 && await until(() => !el(other.id).exists()), JSON.stringify(rep.data));
    ontoRow = null;

    console.log('\nT6. Dismissing, and Settings › Helpers');
    const g = await send(item('scratch.mov'));
    await until(() => el(g.id).exists());
    await el(g.id).find('.in-x').trigger('click');
    check('× dismisses one: gone from the tray and the server, no record made', await until(() => !el(g.id).exists()) && await until(() => true) && !(await untilDb(`select id from incoming where id = '${g.id}'`, (r) => r.length === 0)).length && (await records(1)).length === 1);
    check('the rest are still there', el(e.id).exists() && el(b.id).exists());
    await w.find('.in-clear').trigger('click');
    check('"dismiss all" asks first, then empties the tray — and the tray itself goes', await until(() => nav.dialogs.seen.some((t) => /Dismiss all 2 items\?/.test(t))) && await until(() => !tray().exists()) && (await untilDb(`select 1 from incoming`, (r) => r.length === 0)).length === 0, nav.dialogs.seen.slice(-2).join(' | '));

    await nav.tab('history');
    check('Settings lists the helper signed in as me, by its computer', await until(() => w.find('.settings .helpers tr').exists()) && /color01/.test(w.find('.settings .helpers').text()) && !/sdh_/.test(w.find('.settings .helpers').html()), w.find('.settings .helpers').exists() ? w.find('.settings .helpers').text().slice(0, 200) : 'no helpers section');
    await w.find('.settings .helpers button.danger').trigger('click');
    check('revoking asks, then the helper is gone from the list', await until(() => nav.dialogs.seen.some((t) => /Revoke the helper on color01\?/.test(t))) && await until(() => /No helper is signed in as you/.test(w.find('.settings .helpers').text())));
    check('…and its token is refused from then on', (await helper('/api/helper/incoming', item('late.mov'))).status === 401);
  } finally { await ui.close(); }

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); console.log('\nSUITE ABORTED — an exception ended it early; the tally above is incomplete\n'); process.exit(1); });
