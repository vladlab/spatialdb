/**
 * The Resolve timeline tool's CONTRACT (RESOLVE-BRIEF.md R1), pure: the second
 * tool id and the rule's per-tool shape, the analyzer and where its outputs may
 * land, the `timeline_audio` shape, its summary, and the derivation of an
 * `audio_layout` from Resolve's track formats.
 *
 * Nothing here talks to Resolve or the desktop shell: that is R2, and needs eyes.
 * The server's refusal of a bad value on write is in test/structured.ts (T-R).
 */
import { randomUUID } from 'node:crypto';
import { ANALYZERS, REQUIRED, REQUIRED_BY_TOOL, TOOL_IDS, TOOL_NAMES, TablesTools, Via, analyzerOf, analyzersOf, defaultRecipe, describe, fieldAccepts, pruneTools, toolsProblem } from '../src/contract/tools.js';
import { FIELD_FORM_SHAPES, SHAPES, SHAPE_LABELS, TimelineAudio, diffLayouts, layoutFromTimeline, resolveTrackChannels, structuredError, summarise } from '../src/contract/shapes.js';
import { validateValue } from '../src/contract/values.js';
import { AUDIO_EXTENSIONS, conflicts, filePaths, inputWarnings, isAudioFile, pathIndex, timelinePaths } from '../src/contract/resolveLinks.js';

let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const fName = randomUUID(), fFps = randomUUID(), fDrop = randomUUID(), fStart = randomUUID(), fDims = randomUUID(),
  fTracks = randomUUID(), fLayout = randomUUID(), fFiles = randomUUID(), fPath = randomUUID(), fManifest = randomUUID(), fCodec = randomUUID();
const fields = [
  { id: fName, key: 'name', name: 'Name', type: 'text', options: {} },
  { id: fFps, key: 'fps', name: 'FPS', type: 'number', options: {} },
  { id: fDrop, key: 'df', name: 'Drop frame', type: 'checkbox', options: {} },
  { id: fStart, key: 'start_tc', name: 'Start TC', type: 'text', options: {} },
  { id: fDims, key: 'size', name: 'Size', type: 'dimensions', options: {} },
  { id: fTracks, key: 'audio_tracks', name: 'Audio tracks', type: 'structured', options: { shape: 'timeline_audio' } },
  { id: fLayout, key: 'audio_layout', name: 'Audio layout', type: 'structured', options: { shape: 'audio_layout' } },
  { id: fFiles, key: 'audio_files', name: 'Audio files', type: 'link', options: { target_table_id: randomUUID() } },
  { id: fPath, key: 'path', name: 'Path', type: 'file_path', options: {} },
  { id: fManifest, key: 'manifest', name: 'Manifest', type: 'structured', options: { shape: 'manifest' } },
  { id: fCodec, key: 'codec', name: 'Codec', type: 'text', options: {} },
];
const fieldOf = (id: string) => fields.find((f) => f.id === id)!;
const resolveStep = (map: Record<string, string>, extra: Record<string, unknown> = {}) => ({ analyzer: 'resolve', map, ...extra });
const full = { timeline_name: fName, frame_rate: fFps, drop_frame: fDrop, start_timecode: fStart, dimensions: fDims, audio_tracks: fTracks, audio_layout: fLayout, audio_files: fFiles };

const clip = (name: string, start: string, end: string, frames: number, path?: string) => ({ name, start, end, frames, ...(path ? { path } : {}) });
const deliverable: TimelineAudio = { tracks: [
  { index: 1, name: 'A1', format: 'stereo', clips: [clip('EP101_Mix_ST.wav', '00:59:30:00', '01:52:14:08', 75968, '/mnt/post/EP101/mix/EP101_Mix_ST.wav')] },
  { index: 2, name: 'A2', format: '5.1', clips: [clip('EP101_Mix_51.wav', '00:59:30:00', '01:52:14:08', 75968, '/mnt/post/EP101/mix/EP101_Mix_51.wav')] },
  { index: 3, name: 'A3', format: 'stereo', clips: [
    clip('tone', '00:58:30:00', '00:59:30:00', 1440),
    clip('EP101_ME_ST.wav', '00:59:30:00', '01:52:14:08', 75968, '/mnt/post/EP101/mix/EP101_ME_ST.wav'),
    clip('EP101_ME_tail.wav', '01:52:14:08', '01:52:20:00', 136, '/mnt/post/EP101/mix/EP101_ME_tail.wav'),
  ] },
] };

/* ── R1.1 the second tool ─────────────────────────────────────────────────── */

console.log('\nR1. The tool id and the rule\'s per-tool shape');
check('there are two tools, and the second is "resolve", named "Resolve timeline"', TOOL_IDS.join() === 'file_drop,resolve' && TOOL_NAMES.resolve === 'Resolve timeline');
check('a table may enable it: tables.tools.resolve parses', TablesTools.safeParse({ resolve: defaultRecipe('resolve') }).success);
check('"resolve" is a valid via tag (History says where a batch came from)', Via.safeParse('resolve').success);
check('its default recipe is its one step, nothing mapped', JSON.stringify(defaultRecipe('resolve')) === '{"steps":[{"analyzer":"resolve","map":{}}]}');
check('File drop\'s default recipe is unchanged (filesystem, then ffprobe)', JSON.stringify(defaultRecipe()) === JSON.stringify(defaultRecipe('file_drop')) && defaultRecipe().steps.map((s) => s.analyzer).join() === 'filesystem,ffprobe');
check('the empty default passes — nothing is REQUIRED of the Resolve tool (it writes onto the record it was asked from)', toolsProblem({ resolve: defaultRecipe('resolve') }, fields) === null && REQUIRED_BY_TOOL.resolve.length === 0, String(toolsProblem({ resolve: defaultRecipe('resolve') }, fields)));
check('…while File drop still requires its Path (REQUIRED is File drop\'s, as before)', /needs "Path"/.test(String(toolsProblem({ file_drop: { steps: [{ analyzer: 'filesystem', map: {} }] } }, fields))) && REQUIRED === REQUIRED_BY_TOOL.file_drop);
check('a full mapping passes', toolsProblem({ resolve: { steps: [resolveStep(full)] } }, fields) === null, String(toolsProblem({ resolve: { steps: [resolveStep(full)] } }, fields)));
check('both tools on one table pass, each by its own rules', toolsProblem({ file_drop: { steps: [{ analyzer: 'filesystem', map: { path: fPath, manifest: fManifest } }] }, resolve: { steps: [resolveStep({ timeline_name: fName })] } }, fields) === null);
check('two tools MAY write one field: each runs by a separate act, so nothing races', toolsProblem({ file_drop: { steps: [{ analyzer: 'filesystem', map: { path: fPath, manifest: fManifest, name: fName } }] }, resolve: { steps: [resolveStep({ timeline_name: fName })] } }, fields) === null);
check('no step at all is refused, by count', /exactly one step .*not 0/.test(String(toolsProblem({ resolve: { steps: [] } }, fields))));
check('two steps are refused, by count', /exactly one step .*not 2/.test(String(toolsProblem({ resolve: { steps: [resolveStep({}), resolveStep({})] } }, fields))));
for (const [k, v] of [['runs_on', { media: ['video'] }], ['when', 'manual']] as const) {
  check(`a "${k}" on its step is refused, naming the key`, new RegExp(`"${k}" means nothing for this tool`).test(String(toolsProblem({ resolve: { steps: [resolveStep({}, { [k]: v })] } }, fields))));
}
check('a File drop analyzer under the Resolve tool is refused, naming whose it is', /Resolve timeline step 1: "ffprobe" belongs to File drop/.test(String(toolsProblem({ resolve: { steps: [{ analyzer: 'ffprobe', map: {} }] } }, fields))), String(toolsProblem({ resolve: { steps: [{ analyzer: 'ffprobe', map: {} }] } }, fields)));
check('…and the Resolve analyzer inside a File drop recipe is refused the same way', /File drop step 2: "Resolve timeline" belongs to Resolve timeline/.test(String(toolsProblem({ file_drop: { steps: [{ analyzer: 'filesystem', map: { path: fPath } }, resolveStep({})] } }, fields))));
check('an output of another analyzer is refused ("codec" is ffprobe\'s)', /Resolve timeline: no output called "codec"/.test(String(toolsProblem({ resolve: { steps: [resolveStep({ codec: fCodec })] } }, fields))));
check('two Resolve outputs into one field are refused (as within File drop)', /two outputs .* same field/.test(String(toolsProblem({ resolve: { steps: [resolveStep({ timeline_name: fName, project: fName })] } }, fields))));

/* ── R1.2 the analyzer and its outputs ────────────────────────────────────── */

console.log('\nR2. The analyzer');
const R = analyzerOf('resolve')!;
check('the analyzer exists, belongs to the Resolve tool, and runs python3', !!R && R.tool === 'resolve' && R.program === 'python3');
check('every analyzer belongs to exactly one tool, and File drop\'s editor list has no Resolve in it', ANALYZERS.every((a) => (TOOL_IDS as readonly string[]).includes(a.tool)) && !analyzersOf('file_drop').some((a) => a.id === 'resolve') && analyzersOf('resolve').map((a) => a.id).join() === 'resolve');
check('it offers its provenance: the Resolve version', R.outputs.some((o) => o.key === 'resolve.version'));
check('it offers what the owner asked for: name, size, fps, start TC, the audio tracks', ['timeline_name', 'dimensions', 'frame_rate', 'start_timecode', 'audio_tracks'].every((k) => R.outputs.some((o) => o.key === k)));
check('it does not read mute (the owner, Oct 26) — no output, and no field in the shape', !R.outputs.some((o) => /mute|enabled/i.test(o.key)) && !('enabled' in TimelineAudio.shape.tracks.element.shape));
const out = (k: string) => R.outputs.find((o) => o.key === k)!;
check('Audio tracks → only a structured field of shape timeline_audio', fieldAccepts(out('audio_tracks'), fieldOf(fTracks)) && !fieldAccepts(out('audio_tracks'), fieldOf(fLayout)) && !fieldAccepts(out('audio_tracks'), fieldOf(fName)));
check('Audio layout (derived) → only an audio_layout field', fieldAccepts(out('audio_layout'), fieldOf(fLayout)) && !fieldAccepts(out('audio_layout'), fieldOf(fTracks)));
check('Audio files → any LINK field, and nothing else', fieldAccepts(out('audio_files'), fieldOf(fFiles)) && !fieldAccepts(out('audio_files'), fieldOf(fName)) && !fieldAccepts(out('audio_files'), fieldOf(fPath)));
check('…and a NON-link output still cannot go into a link (only vocabulary and link outputs may)', !fieldAccepts(out('timeline_name'), fieldOf(fFiles)));
check('Drop frame → a checkbox; Frame rate → a number; Dimensions → a dimensions field', fieldAccepts(out('drop_frame'), fieldOf(fDrop)) && fieldAccepts(out('frame_rate'), fieldOf(fFps)) && fieldAccepts(out('dimensions'), fieldOf(fDims)) && !fieldAccepts(out('frame_rate'), fieldOf(fName)));
check('describe says what it is, in a sentence', (() => { const d = describe({ steps: [resolveStep({ timeline_name: fName, frame_rate: fFps })] }, fields, { resolve: '3.11.5' })[0]; return d === '1. For the timeline picked, when asked from the record: python3 3.11.5 → Timeline name → Name, Frame rate → FPS.' ? true : (console.log('      got: ' + d), false); })());
check('pruneTools drops a Resolve mapping whose field is gone, and keeps the rest', (() => { const p = pruneTools({ resolve: { steps: [resolveStep({ timeline_name: fName, frame_rate: randomUUID() })] } }, fields); return JSON.stringify(p.tools.resolve!.steps[0].map) === JSON.stringify({ timeline_name: fName }) && p.dropped.length === 1; })());

/* ── R1.3 the shape ───────────────────────────────────────────────────────── */

console.log('\nR3. The timeline_audio shape');
check('it is registered, labelled, and offered by the field form (a person may make the field by hand to map into)', SHAPES.includes('timeline_audio') && SHAPE_LABELS.timeline_audio === 'Timeline audio' && FIELD_FORM_SHAPES.includes('timeline_audio'));
check('a real deliverable timeline is accepted', structuredError('t', 'timeline_audio', deliverable) === null, String(structuredError('t', 'timeline_audio', deliverable)));
check('no tracks is accepted (a timeline with no audio)', structuredError('t', 'timeline_audio', { tracks: [] }) === null);
check('drop-frame labels (";") are accepted', structuredError('t', 'timeline_audio', { tracks: [{ index: 1, name: 'A1', format: 'stereo', clips: [clip('m', '00:59:30;00', '01:00:00;02', 900)] }] }) === null);
check('an unknown key is refused — a typo in the tool must fail loudly', /timeline audio/.test(structuredError('t', 'timeline_audio', { tracks: [{ ...deliverable.tracks[0], muted: false }] }) ?? ''));
check('…including an "enabled" flag: mute is not part of the shape', !!structuredError('t', 'timeline_audio', { tracks: [{ ...deliverable.tracks[0], enabled: true }] }));
check('a nine-digit label is refused, with what a label looks like', /a timecode label looks like/.test(structuredError('t', 'timeline_audio', { tracks: [{ index: 1, name: 'A1', format: 'stereo', clips: [clip('m', '001:00:00:00', '01:00:00:01', 1)] }] }) ?? ''));
check('a frame count that is not a whole number is refused', !!structuredError('t', 'timeline_audio', { tracks: [{ index: 1, name: 'A1', format: 'stereo', clips: [{ ...clip('m', '01:00:00:00', '01:00:01:00', 24), frames: 2.5 }] }] }));
check('track index 0 is refused (Resolve counts from 1: A1 is 1)', !!structuredError('t', 'timeline_audio', { tracks: [{ ...deliverable.tracks[0], index: 0 }] }));
check('an empty path is refused — a clip with no file has NO path, not ""', !!structuredError('t', 'timeline_audio', { tracks: [{ index: 1, name: 'A1', format: 'stereo', clips: [{ ...clip('m', '01:00:00:00', '01:00:01:00', 24), path: '' }] }] }));
const fieldShape = { key: 'audio_tracks', type: 'structured', options: { shape: 'timeline_audio' } };
check('validateValue (what the server runs on write) refuses a bad value and accepts a good one', validateValue(fieldShape as never, deliverable) === null && /timeline audio/.test(validateValue(fieldShape as never, { tracks: 'A1' }) ?? ''), String(validateValue(fieldShape as never, deliverable)));

console.log('\nR4. The summary');
check('one line: name and format per track, the clip count only when it is not 1', summarise('timeline_audio', deliverable) === 'A1 stereo · A2 5.1 · A3 stereo (3)', summarise('timeline_audio', deliverable));
check('an empty lane shows (0) — worth seeing on a deliverable', summarise('timeline_audio', { tracks: [{ index: 1, name: 'A1', format: 'stereo', clips: [] }] }) === 'A1 stereo (0)');
check('tracks read in Resolve\'s order whatever order they are stored in', summarise('timeline_audio', { tracks: [deliverable.tracks[1], deliverable.tracks[0]] }) === 'A1 stereo · A2 5.1');
check('an unnamed track reads as its slot, A4', summarise('timeline_audio', { tracks: [{ index: 4, name: '', format: 'mono', clips: [clip('vo', '01:00:00:00', '01:00:01:00', 24)] }] }) === 'A4 mono');
check('no tracks: "no audio tracks"; invalid: says so', summarise('timeline_audio', { tracks: [] }) === 'no audio tracks' && summarise('timeline_audio', { tracks: 1 }) === 'invalid timeline audio');
check('detail (search, filter, sort) names every clip, so a mix file name finds the record', summarise('timeline_audio', deliverable, true) === 'A1 stereo (EP101_Mix_ST.wav) · A2 5.1 (EP101_Mix_51.wav) · A3 stereo (tone, EP101_ME_ST.wav, EP101_ME_tail.wav)', summarise('timeline_audio', deliverable, true));

/* ── R1.4 the derivation ──────────────────────────────────────────────────── */

console.log('\nR5. layoutFromTimeline — Resolve\'s formats → channels');
const table: Array<[string, string]> = [
  ['mono', 'M'], ['stereo', 'L R'], ['5.1', 'L R C LFE Ls Rs'], ['5.1film', 'L C R Ls Rs LFE'],
  ['7.1', 'L R C LFE Ls Rs Lrs Rrs'], ['7.1film', 'L C R Ls Rs Lrs Rrs LFE'], ['adaptive1', 'ch1'], ['adaptive6', 'ch1 ch2 ch3 ch4 ch5 ch6'],
];
for (const [fmt, ch] of table) check(`${fmt} → ${ch}`, resolveTrackChannels(fmt)?.join(' ') === ch, String(resolveTrackChannels(fmt)?.join(' ')));
check('adaptive36 is the most there is; adaptive37 and adaptive0 are not formats', resolveTrackChannels('adaptive36')?.length === 36 && resolveTrackChannels('adaptive37') === null && resolveTrackChannels('adaptive0') === null);
check('case and stray spaces do not matter ("Stereo ")', resolveTrackChannels('Stereo ')?.join(' ') === 'L R');
check('the 5.1 and 7.1 channels are the house presets\' spelling', resolveTrackChannels('5.1')!.join() === 'L,R,C,LFE,Ls,Rs' && resolveTrackChannels('7.1')!.join() === 'L,R,C,LFE,Ls,Rs,Lrs,Rrs');
const d = layoutFromTimeline(deliverable);
check('one layout track per Resolve track, named after it, in order — EVERY track (mute is not read)', JSON.stringify(d.layout) === JSON.stringify({ tracks: [{ name: 'A1', channels: ['L', 'R'] }, { name: 'A2', channels: ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'] }, { name: 'A3', channels: ['L', 'R'] }] }) && d.problems.length === 0, JSON.stringify(d));
check('the derived layout is a valid audio_layout value', structuredError('l', 'audio_layout', d.layout) === null);
check('stored out of order, derived in Resolve\'s order', layoutFromTimeline({ tracks: [deliverable.tracks[2], deliverable.tracks[0]] }).layout.tracks.map((t) => t.name).join() === 'A1,A3');
const odd = layoutFromTimeline({ tracks: [{ index: 1, name: 'Dial', format: 'lcr', clips: [] }] });
check('an unknown format → ONE "?" channel and a problem naming the track and format', JSON.stringify(odd.layout.tracks[0].channels) === '["?"]' && /Dial: Resolve's track format "lcr" is not one the tool knows/.test(odd.problems[0] ?? ''), JSON.stringify(odd));
check('…so a compare against a spec fails on the count, never passes on a guess', !diffLayouts({ tracks: [{ name: 'Dial', channels: ['L', 'C', 'R'] }] }, odd.layout).same);
check('a derived layout compares clean against the matching deliverable spec (2.0 + 5.1 + 2.0)', diffLayouts({ tracks: [{ name: 'Mix', channels: ['L', 'R'] }, { name: '5.1', channels: ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'] }, { name: 'M&E', channels: ['L', 'R'] }] }, d.layout).same);
const film = layoutFromTimeline({ tracks: [{ index: 1, name: '', format: '5.1film', clips: [] }] }).layout;
check('a 5.1film track against a 5.1 spec: same STRUCTURE, so the base check passes (Oct 30)', diffLayouts({ tracks: [{ name: '', channels: ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'] }] }, film).same);
check('…and with labels asked for it is ORDER (same channels, Resolve\'s film order)', diffLayouts({ tracks: [{ name: '', channels: ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'] }] }, film, true).issues[0]?.kind === 'order');
const eightMono = layoutFromTimeline({ tracks: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ index: i, name: `A${i}`, format: 'mono', clips: [] })) }).layout;
const eightSpec = { tracks: ['L', 'R', 'C', 'LFE', 'Ls', 'Rs', 'L', 'R'].map((c) => ({ name: c, channels: [c] })) };
check('8 Resolve mono tracks against an 8-mono spec labeled 5.1 + 2.0: SAME (the Oct 30 false alarm)', diffLayouts(eightSpec, eightMono).same);

/* ── R1.5 (amended): the Inputs warning and the overwrite check ───────────── */

console.log('\nR6. isAudioFile — the Media column first, then the extension, else unknown');
check('Media says audio → audio; Media says video → not, whatever the extension', isAudioFile({ media: 'audio', path: '/x/mix.mov' }) === true && isAudioFile({ media: 'video', path: '/x/mix.wav' }) === false);
check('no Media: the extension decides — wav, aif, flac, ec3 yes; mov, exr no; case does not matter', isAudioFile({ path: '/x/EP101_Mix.WAV' }) === true && isAudioFile({ path: '/x/a.flac' }) === true && isAudioFile({ path: '/x/a.ec3' }) === true && isAudioFile({ path: '/x/a.mov' }) === false && isAudioFile({ path: '/x/a.exr' }) === false);
check('mxf is NOT an audio extension (a picture MXF cannot be told apart by name)', !(AUDIO_EXTENSIONS as readonly string[]).includes('mxf') && isAudioFile({ path: '/x/a.mxf' }) === false);
check('no Media and no usable extension → unknown (null), never flagged', isAudioFile({}) === null && isAudioFile({ path: '/x/noext' }) === null && isAudioFile({ media: '' , path: '' }) === null);
check('a Media value is trimmed and case-folded ("Audio ")', isAudioFile({ media: 'Audio ' }) === true);

console.log('\nR7. timelinePaths and inputWarnings');
check('timelinePaths: the distinct clip paths, in track order; clips with no file left out', timelinePaths(deliverable).join('|') === '/mnt/post/EP101/mix/EP101_Mix_ST.wav|/mnt/post/EP101/mix/EP101_Mix_51.wav|/mnt/post/EP101/mix/EP101_ME_ST.wav|/mnt/post/EP101/mix/EP101_ME_tail.wav');
check('…and nothing for an invalid or absent value', timelinePaths(undefined).length === 0 && timelinePaths({ tracks: 1 }).length === 0);
const files = [
  { id: 'st', label: 'EP101_Mix_ST.wav', path: '/mnt/post/EP101/mix/EP101_Mix_ST.wav', media: 'audio' },
  { id: 'v2', label: 'EP101_Mix_v2.wav', path: '/mnt/post/EP101/mix/EP101_Mix_v2.wav', media: 'audio' },
  { id: 'pic', label: 'EP101_Texted.mov', path: '/mnt/post/EP101/EP101_Texted.mov', media: 'video' },
  { id: 'nopath', label: 'EP101_ME.wav', media: 'audio' },
  { id: 'unknown', label: 'notes.pdf', path: '/mnt/post/notes.pdf' },
];
const w = inputWarnings(files, deliverable);
check('an audio input on the timeline: no mark; one NOT on it: marked, with the reason', !w.some((x) => x.id === 'st') && w.find((x) => x.id === 'v2')?.reason === 'EP101_Mix_v2.wav is an audio input but is not on the timeline as last read from Resolve', JSON.stringify(w));
check('a PICTURE input is never marked (Inputs holds everything the edit was made from)', !w.some((x) => x.id === 'pic'));
check('an audio input with no path: marked with its own reason', /no path, so it cannot be checked/.test(w.find((x) => x.id === 'nopath')?.reason ?? ''));
check('a file of unknown kind is not marked', !w.some((x) => x.id === 'unknown'));
check('marks come in the links\' own order', w.map((x) => x.id).join() === 'v2,nopath');
check('no Audio tracks value (never ingested) → no marks at all, never a false warning', inputWarnings(files, undefined).length === 0 && inputWarnings(files, { tracks: 'x' }).length === 0);
check('a timeline with no audio tracks → every audio input is off it', inputWarnings(files, { tracks: [] }).map((x) => x.id).join() === 'v2,st,nopath'.split(',').sort().join() ? true : inputWarnings(files, { tracks: [] }).length === 3);
check('the match is EXACT: a trailing slash, another case, another mount do not match', inputWarnings([{ id: 'a', label: 'a', media: 'audio', path: '/MNT/post/EP101/mix/EP101_Mix_ST.wav' }, { id: 'b', label: 'b', media: 'audio', path: '/Volumes/post/EP101/mix/EP101_Mix_ST.wav' }], deliverable).length === 2);

console.log('\nR7b. A multi-file mix: one record, many files (the owner, Dec 17)');
// Six mono WAVs dropped together are ONE File record whose path is the FOLDER; Resolve names each clip by its own file.
const set51 = { kind: 'channel_set', members: ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'].map((c) => ({ path: `EP101_Mix_51_${c}.wav`, channel: c, size: 100 })) };
const setST = { kind: 'channel_set', members: [{ path: 'EP101_ME_L.wav', channel: 'L' }, { path: 'EP101_ME_R.wav', channel: 'R' }] };
const monos: TimelineAudio = { tracks: [
  ...set51.members.map((m, i) => ({ index: i + 1, name: `A${i + 1}`, format: 'mono', clips: [clip(m.path, '00:59:30:00', '01:52:14:08', 75968, `/mnt/post/EP101/mix51/${m.path}`)] })),
  { index: 7, name: 'A7', format: 'mono', clips: [clip('EP101_ME_L.wav', '00:59:30:00', '01:52:14:08', 75968, '/mnt/post/EP101/me/EP101_ME_L.wav')] },
  { index: 8, name: 'A8', format: 'mono', clips: [clip('EP101_ME_R.wav', '00:59:30:00', '01:52:14:08', 75968, '/mnt/post/EP101/me/EP101_ME_R.wav')] },
] };
check('filePaths: a single file stands for its own path only', JSON.stringify(filePaths('/mnt/a.wav', { kind: 'file', size: 1 })) === '["/mnt/a.wav"]' && JSON.stringify(filePaths('/mnt/a.wav')) === '["/mnt/a.wav"]');
check('filePaths: a channel set stands for its folder AND each member file', JSON.stringify(filePaths('/mnt/post/EP101/mix51', set51)) === JSON.stringify(['/mnt/post/EP101/mix51', ...set51.members.map((m) => `/mnt/post/EP101/mix51/${m.path}`)]));
check('…a trailing slash on the folder does not double up', filePaths('/mnt/post/EP101/mix51/', set51)[1] === '/mnt/post/EP101/mix51/EP101_Mix_51_L.wav');
check('…a bundle\'s members count too (an IMF whose MXF is cut in); a sequence lists none', filePaths('/mnt/imf', { kind: 'bundle', members: [{ path: 'audio.mxf', size: 1 }] })[1] === '/mnt/imf/audio.mxf' && filePaths('/mnt/seq', { kind: 'sequence', pattern: 'a.%04d.exr', first: 1, last: 2, count: 2, gaps: [] }).length === 1);
check('…no path → nothing; an invalid manifest → just the path', filePaths(undefined, set51).length === 0 && filePaths('/mnt/x', { kind: 'channel_set' }).length === 1);
const idx = pathIndex([{ id: 'mix51', path: '/mnt/post/EP101/mix51', manifest: set51 }, { id: 'st', path: '/mnt/post/EP101/mix/EP101_Mix_ST.wav' }]);
check('pathIndex: each of the six mono files leads to the ONE 5.1 record; a plain file to its own', set51.members.every((m) => idx.get(`/mnt/post/EP101/mix51/${m.path}`) === 'mix51') && idx.get('/mnt/post/EP101/mix/EP101_Mix_ST.wav') === 'st');
check('isAudioFile: a channel set is audio even with no Media column (its path is a folder, no extension)', isAudioFile({ path: '/mnt/post/EP101/mix51', manifest: set51 }) === true && isAudioFile({ path: '/mnt/post/EP101/mix51' }) === null);
const setFiles = [
  { id: 'mix51', label: 'EP101_Mix_51', path: '/mnt/post/EP101/mix51', media: 'audio', manifest: set51 },
  { id: 'me', label: 'EP101_ME', path: '/mnt/post/EP101/me', manifest: setST },
];
check('inputWarnings: a 5.1 set and a stereo pair whose files ARE on the timeline are not marked', inputWarnings(setFiles, monos).length === 0, JSON.stringify(inputWarnings(setFiles, monos)));
check('…the same two against a timeline without them are marked (the stereo pair found audio by its manifest)', inputWarnings(setFiles, deliverable).map((x) => x.id).join() === 'mix51,me', JSON.stringify(inputWarnings(setFiles, deliverable)));

console.log('\nR8. conflicts — what an ingest would overwrite');
const cf = [{ id: '1', key: 'name', name: 'Name' }, { id: '2', key: 'fps', name: 'FPS' }, { id: '3', key: 'tracks', name: 'Audio tracks' }, { id: '4', key: 'df', name: 'Drop frame' }, { id: '5', key: 'other', name: 'Other' }];
check('an empty record: no conflicts (an empty row just imports)', conflicts({}, { name: 'EP101_OEV3', fps: 23.976, tracks: deliverable }, cf).length === 0);
check('equal values are not conflicts — a number within float noise, a structured value with keys in another order, a boolean', conflicts({ name: 'EP101_OEV3', fps: 23.976000001, tracks: JSON.parse(JSON.stringify({ tracks: deliverable.tracks.map((t) => ({ clips: t.clips, format: t.format, name: t.name, index: t.index })) })), df: false }, { name: 'EP101_OEV3', fps: 23.976, tracks: deliverable, df: false }, cf).length === 0);
const c2 = conflicts({ name: 'EP101_OEV2', fps: 25, tracks: { tracks: [] }, other: 'kept' }, { name: 'EP101_OEV3', fps: 25, tracks: deliverable }, cf);
check('a changed text and a changed structured value are listed, by field, with old and new; an unchanged number is not; an unmapped field is not', c2.map((c) => c.name).join() === 'Name,Audio tracks' && c2[0].old === 'EP101_OEV2' && c2[0].next === 'EP101_OEV3', JSON.stringify(c2));
check('a value of "" or null on the record counts as empty', conflicts({ name: '', fps: null }, { name: 'x', fps: 1 }, cf).length === 0);
check('a changed boolean IS a conflict', conflicts({ df: true }, { df: false }, cf).length === 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
