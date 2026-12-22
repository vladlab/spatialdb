/**
 * contract/waveform.ts — pure: the waveform a record keeps (digits, not an image),
 * what its channels say about themselves, the lanes a view draws, the text it
 * prints as, and the recipe step that asks for it (always by hand).
 */
import { Waveform, channelFacts, levelsOf, waveDuration, waveIsStale, waveLanes, wavePath, waveSummary, waveText } from '../src/contract/waveform.js';
import { FIELD_FORM_SHAPES, SHAPES, structuredError, summarise } from '../src/contract/shapes.js';
import { MANUAL_ONLY, analyzerOf, analyzersOf, describe, fieldAccepts, isManual, toolsProblem } from '../src/contract/tools.js';
import { waveCardRows } from '../src/client/canvas/cardLayout.js';

let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

const N = 40;
const lane = (digits: string) => ({ peak: digits.padEnd(N, digits.at(-1)), rms: digits.padEnd(N, digits.at(-1)) });
const until = (digit: string, n: number) => ({ peak: digit.repeat(n).padEnd(N, '0'), rms: digit.repeat(n).padEnd(N, '0') });
const wave = (channels: Array<{ peak: string; rms: string }>, tracks: number[], extra: Record<string, unknown> = {}) =>
  ({ columns: N, seconds: 5400, floor: -60, tracks, channels, ...extra });

// A 5.1 + stereo: fronts full, centre dynamic, LFE sparse, surrounds low; then Lt Rt.
const sparse = { peak: '0000a000000000a00000000000a0000000000a00', rms: '0000800000000080000000000080000000000800' };
const FILM = wave([lane('c'), lane('c'), lane('9'), sparse, lane('4'), lane('4'), lane('c'), lane('c')], [6, 2]);

console.log('\nW1. The shape');
check('a waveform parses', Waveform.safeParse(FILM).success);
check('…and is a shape a field can be made with', (SHAPES as readonly string[]).includes('waveform') && FIELD_FORM_SHAPES.includes('waveform'));
check('every channel must have `columns` digits of each', !Waveform.safeParse(wave([{ peak: 'c'.repeat(N), rms: 'c'.repeat(N - 1) }], [1])).success);
check('digits are hex', !Waveform.safeParse(wave([{ peak: 'g'.repeat(N), rms: 'c'.repeat(N) }], [1])).success);
check('the tracks must add up to the channels', !Waveform.safeParse(wave([lane('c'), lane('c')], [1])).success);
check('unknown keys are refused', !Waveform.safeParse({ ...FILM, image: 'x.png' }).success);
check('`of` is the manifest\'s stat', Waveform.safeParse(wave([lane('c')], [1], { of: { files: 1, bytes: 10, modified: 5 } })).success);
check('the server\'s check accepts it', structuredError('wf', 'waveform', FILM) === null);
check('…and says why not', /\(waveform\) — tracks/.test(String(structuredError('wf', 'waveform', wave([lane('c')], [2])))));
check('a 64-channel, 240-column value is far under the 256 KB cap', JSON.stringify({ columns: 240, seconds: 1, floor: -60, tracks: [64], channels: Array.from({ length: 64 }, () => ({ peak: 'f'.repeat(240), rms: 'f'.repeat(240) })) }).length < 40_000);

console.log('\nW2. What the channels say');
check('levels are the digits', levelsOf('0a f').join() === '0,10,0,15');
const facts = channelFacts(Waveform.parse(FILM));
check('nothing silent, nothing early in a healthy file', facts.every((f) => !f.silent && !f.early));
check('a sparse LFE that last sounds near the end is not "early"', facts[3].until === 38 && !facts[3].early);
check('the summary says so', waveSummary(FILM) === '8 channels, all carry audio', waveSummary(FILM));
const CUT = wave([lane('c'), lane('c'), until('c', 30), lane('0')], [2, 2]);
const cut = channelFacts(Waveform.parse(CUT));
check('a channel that stops at three quarters ends early', cut[2].early && cut[2].until === 30);
check('a channel of nothing is silent, not early', cut[3].silent && !cut[3].early);
check('…in words', waveSummary(CUT) === '4 channels, 1 silent, 1 ends early', waveSummary(CUT));
check('one column short of the longest is within the slack', !channelFacts(Waveform.parse(wave([lane('c'), until('c', N - 2)], [2])))[1].early);
check('summarise goes through it', summarise('waveform', CUT) === '4 channels, 1 silent, 1 ends early');
check('one channel', waveSummary(wave([lane('c')], [1])) === '1 channel, carries audio');
check('not a waveform', waveSummary({ nope: 1 }) === 'invalid waveform');

console.log('\nW3. Lanes: named by the layout when it counts the same channels');
const layout = { tracks: [{ name: '5.1', channels: ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'] }, { name: 'ST', channels: ['Lt', 'Rt'] }] };
const named = waveLanes(Waveform.parse(FILM), layout);
check('labels are the layout\'s', named.map((l) => l.label).join(' ') === 'L R C LFE Ls Rs Lt Rt');
check('…and so are the groups', named.map((l) => (l.first ? '|' : '.')).join('') === '|.....|.');
const numbered = waveLanes(Waveform.parse(FILM), { tracks: [{ channels: ['L', 'R'] }] });
check('a layout of another channel count names nothing: numbers, the file\'s own groups', numbered.map((l) => l.label).join(' ') === '1 2 3 4 5 6 7 8' && numbered.map((l) => (l.first ? '|' : '.')).join('') === '|.....|.');
check('no layout at all: the same', waveLanes(Waveform.parse(FILM)).map((l) => l.label).join('') === '12345678');
check('a regrouped layout of the same count regroups the lanes (eight mono)', waveLanes(Waveform.parse(FILM), { tracks: Array.from({ length: 8 }, (_, i) => ({ channels: [`A${i + 1}`] })) }).every((l) => l.first));

console.log('\nW4. Drawing');
check('nothing is drawn for level 0', wavePath([0, 0, 0]) === '');
check('a bar a column, mirrored about the middle', wavePath([15]) === 'M0 0.0h.84v32.0h-.84z', wavePath([15]));
check('the quietest level is still a visible tick', /^M2 14\.\dh\.84v3\.\dh-\.84z$/.test(wavePath([0, 0, 1])), wavePath([0, 0, 1]));
check('durations', waveDuration(5400) === '1:30:00' && waveDuration(245) === '4:05' && waveDuration(0) === '0:00');
check('a card: three 12px lanes fill two rows — a 5.1 is four rows', waveCardRows(6) === 4 && waveCardRows(2) === 2 && waveCardRows(1) === 1);
check('…and past sixteen lanes there is a "+N more" row', waveCardRows(16) === 11 && waveCardRows(24) === 12);

console.log('\nW5. As text');
const text = waveText(Waveform.parse(FILM), layout, 20);
const lines = text.split('\n');
check('a line a channel, a blank line between tracks', lines.length === 9 && lines[6] === '');
check('labels, then blocks', lines[0].startsWith('L    ') && lines[0].length === 25 && /^[▁▂▃▄▅▆▇█]+$/.test(lines[0].slice(5)));
check('a sparse lane is mostly spaces', (lines[3].slice(5).match(/ /g) ?? []).length >= 12 && /[▁▂▃▄▅▆▇█]/.test(lines[3]));
check('low surrounds print lower than the fronts', lines[4].includes('▂') && lines[0].includes('▆'));
const pop = wave([{ peak: '000f0000'.padEnd(N, '0'), rms: '0'.repeat(N) }], [1]);
check('a pop only the peak saw still shows', waveText(Waveform.parse(pop), null, N).includes('▁'));

console.log('\nW6. Is it still this file\'s');
const of = { files: 1, bytes: 1000, modified: 500 };
const stamped = Waveform.parse(wave([lane('c')], [1], { of }));
check('same size and date: not stale', !waveIsStale(stamped, { ...of }));
check('two seconds of date slack', !waveIsStale(stamped, { ...of, modified: 502 }) && waveIsStale(stamped, { ...of, modified: 503 }));
check('another size: stale', waveIsStale(stamped, { ...of, bytes: 1001 }));
check('no evidence is not a warning', !waveIsStale(stamped, null) && !waveIsStale(Waveform.parse(wave([lane('c')], [1])), of));

console.log('\nW7. The recipe step');
const F = { path: 'a0000000-0000-4000-8000-000000000001', manifest: 'a0000000-0000-4000-8000-000000000002', wf: 'a0000000-0000-4000-8000-000000000003', layout: 'a0000000-0000-4000-8000-000000000004' };
const fields = [
  { id: F.path, type: 'file_path', options: {} }, { id: F.manifest, type: 'structured', options: { shape: 'manifest' } },
  { id: F.wf, type: 'structured', options: { shape: 'waveform' } }, { id: F.layout, type: 'structured', options: { shape: 'audio_layout' } },
];
const A = analyzerOf('waveform')!;
check('the analyzer is File drop\'s and its recipe editor offers it', A.tool === 'file_drop' && analyzersOf('file_drop').some((a) => a.id === 'waveform'));
check('it runs ffmpeg, on video and audio files and channel sets', A.program === 'ffmpeg' && A.defaultRunsOn.kind?.join() === 'file,channel_set' && A.defaultRunsOn.media?.join() === 'video,audio');
const out = A.outputs.find((o) => o.key === 'waveform')!;
check('its output goes into a waveform field and nowhere else', fieldAccepts(out, fields[2]) && !fieldAccepts(out, fields[3]) && !fieldAccepts(out, fields[1]));
const recipe = (step: Record<string, unknown>) => ({ file_drop: { steps: [{ analyzer: 'filesystem', map: { path: F.path, manifest: F.manifest } }, step] } });
check('a recipe with the step is accepted', toolsProblem(recipe({ analyzer: 'waveform', when: 'manual', map: { waveform: F.wf } }), fields) === null);
check('…mapped to a layout field it is refused', /cannot be written/.test(String(toolsProblem(recipe({ analyzer: 'waveform', map: { waveform: F.layout } }), fields))));
check('it is manual whatever the step says — it reads the whole file', MANUAL_ONLY.has('waveform') && isManual({ analyzer: 'waveform', map: {} }) && isManual({ analyzer: 'waveform', when: 'manual', map: {} }));
check('…and other steps are as they were', !isManual({ analyzer: 'ffprobe', map: {} }) && isManual({ analyzer: 'ffprobe', when: 'manual', map: {} }));
const said = describe({ steps: [{ analyzer: 'waveform', map: { waveform: F.wf } }] }, [{ id: F.wf, name: 'Waveform' }], { waveform: '7.1' });
check('the summary says when and with what', said[0] === '1. If video or audio, and file or channel set, when asked from the record: ffmpeg 7.1 → Waveform → Waveform.', said[0]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
