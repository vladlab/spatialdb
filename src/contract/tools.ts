/**
 * ============================================================================
 *  The tools contract — how the desktop client derives data from files.
 * ============================================================================
 *
 *  Three ideas, so that a person reading a table's configuration a year from now
 *  can tell WHERE every value came from:
 *
 *  ANALYZER   a compiled unit of derivation in the desktop client: what program it
 *             runs (or "built-in"), what it accepts by default, which OUTPUTS it
 *             produces. Listed here; the desktop's handshake reports which ones a
 *             given build has and their versions. Adding one is a Rust module plus
 *             an entry below — never anything a table or a server can supply.
 *
 *  RECIPE     what a table stores (`tables.tools.file_drop`, sql/014, reshaped by
 *             sql/015): an ORDERED list of steps `{ analyzer, runs_on, map }`.
 *             `runs_on` says explicitly which dropped things the step applies to
 *             (by media class and/or kind); `map` says which OUTPUT lands in which
 *             FIELD. Steps run in order and do not feed each other — a recipe is a
 *             list, not a DAG, and it is DATA, not a script: it selects and routes
 *             analyzers, it never carries logic to execute (TAURI-HANDOFF.md §3).
 *
 *  PROVENANCE every analyzer that runs a program offers its version as an output
 *             (`ffprobe.version`), so a table CAN keep "ffprobe 7.1" per record. A
 *             hash value carries its algorithm inside the value (shapes.ts).
 *
 *  TWO TOOLS share this (`TOOL_IDS`): File drop, which derives a record from the
 *  files dropped on it, and the Resolve timeline tool (RESOLVE-BRIEF.md), which
 *  writes what a running DaVinci Resolve says about one timeline onto the record
 *  it was asked from. Same recipe, same mapping, same rules for values; each
 *  analyzer belongs to ONE tool (`Analyzer.tool`), and the shape a recipe may take
 *  is per tool (`toolsProblem`): File drop's is an ordered list of steps, the
 *  Resolve tool's is its single step — nothing to filter, order or defer.
 *
 *  Shared three ways:
 *    server    validates a recipe on `table.update { tools }` (`toolsProblem`)
 *    web app   edits it — as steps, as JSON — and shows it as sentences (`describe`)
 *    desktop   runs it (client/tools/fileDrop.ts)
 *
 *  Values: an output the table has no field for is not written; an output the
 *  analyzer could not determine is left untouched — never written as null
 *  (values.ts refuses nulls; absent IS empty). A `select` output is written only
 *  when the value is one of the field's choices; otherwise the cell is left alone
 *  and the client reports it — a tool never changes a schema as a side effect.
 *  A VOCABULARY output (a canonical name looked up in contract/vocab.ts) may also
 *  be mapped to a LINK field: the drop then links the row of the target table
 *  named that way, or one whose Aliases say so (`resolveRow`), replacing whatever
 *  the field held — as it would overwrite a select. No row: no link, and a notice
 *  that names the spelling to add. A tool never creates a row either.
 */

import { z } from 'zod';
import { MANIFEST_KINDS } from './shapes.js';
import { VOCABULARIES } from './vocab.js';

/* ── the tools ───────────────────────────────────────────────────────────── */

export const TOOL_IDS = ['file_drop', 'resolve'] as const;
export type ToolId = (typeof TOOL_IDS)[number];
export const TOOL_NAMES: Record<string, string> = { file_drop: 'File drop', resolve: 'Resolve timeline' };

/* ── what a dropped thing is ─────────────────────────────────────────────── */

/**
 * Media class, decided by the classifier from the extension (and, for a bundle,
 * the package). `other` is the explicit FALLBACK: anything not recognised lands
 * there, and a step may target it — nothing is silently unreachable.
 */
export const MEDIA = ['video', 'audio', 'image', 'document', 'other'] as const;
export type Media = (typeof MEDIA)[number];

/** The shape of what arrived — the manifest kinds of shapes.ts. */
export const KINDS = MANIFEST_KINDS;
export type Kind = (typeof KINDS)[number];

/* ── outputs ─────────────────────────────────────────────────────────────── */

export const OUTPUT_TYPES = [
  'text', 'number', 'date', 'checkbox', 'select', 'file_path', 'dimensions',
  'structured:manifest', 'structured:audio_layout', 'structured:timeline_audio', 'structured:waveform',
  'link',
] as const;
export type OutputType = (typeof OUTPUT_TYPES)[number];

/** Which field types may receive each output type. */
const ACCEPTS: Record<OutputType, ReadonlyArray<{ type: string; shape?: string }>> = {
  text:       [{ type: 'text' }, { type: 'long_text' }],
  number:     [{ type: 'number' }],
  date:       [{ type: 'date' }],
  checkbox:   [{ type: 'checkbox' }],
  select:     [{ type: 'select' }, { type: 'text' }],
  file_path:  [{ type: 'file_path' }],
  dimensions: [{ type: 'dimensions' }],
  'structured:manifest':     [{ type: 'structured', shape: 'manifest' }],
  'structured:audio_layout': [{ type: 'structured', shape: 'audio_layout' }],
  'structured:timeline_audio': [{ type: 'structured', shape: 'timeline_audio' }],
  'structured:waveform':     [{ type: 'structured', shape: 'waveform' }],
  // A LINK output carries what identifies the rows to link — for the Resolve tool,
  // the clips' absolute paths, matched EXACTLY against the target table's path
  // column. The tool links rows that exist; it never creates one (as a vocabulary
  // link never does).
  link:       [{ type: 'link' }],
};

export interface Output {
  key: string;
  name: string;
  type: OutputType;
  /** For `select` outputs: the values the analyzer can produce (so the UI can make the field). */
  choices?: readonly string[];
  /** For `select` outputs normalised through a built-in list (contract/vocab.ts): the
   *  target select must be bound to the SAME vocabulary, or be a text field — or be a
   *  LINK to a table of the owner's own rows, found by name or alias (`resolveRow`). */
  vocabulary?: string;
  note?: string;
}

/** What the checks need to know about a field — a FieldRow, or the server's `select id, type, options`. */
export interface ToolFieldLike { id: string; type: string; options?: Record<string, unknown> | null }

export function fieldAccepts(out: Output, field: ToolFieldLike): boolean {
  // A vocabulary output into a link: any link field — the target table is the
  // owner's vocabulary, whatever it is called; whether a row exists is the drop's
  // business, per file. Only VOCABULARY outputs: "media" or "kind" into a link would
  // need rows that mean nothing to anyone.
  if (out.vocabulary && field.type === 'link') return true;
  if (!ACCEPTS[out.type].some((a) => a.type === field.type && (!a.shape || field.options?.shape === a.shape))) return false;
  // A vocabulary output into a select: only one bound to the same list — a select
  // with its own typed choices would silently refuse most values.
  if (out.vocabulary && field.type === 'select' && field.options?.vocabulary !== out.vocabulary) return false;
  return true;
}

/* ── analyzers ───────────────────────────────────────────────────────────── */

export interface Analyzer {
  id: string;
  /** The one tool whose recipes may name it. */
  tool: ToolId;
  name: string;
  /** The program it runs on the host, or `null` for built-in code. Shown with the version the handshake reports. */
  program: string | null;
  /** One line a reader can trust: what this derives and how. */
  how: string;
  /** What it applies to unless the step says otherwise. `{}` = everything. */
  defaultRunsOn: RunsOn;
  outputs: readonly Output[];
}

const FILESYSTEM: Analyzer = {
  id: 'filesystem', tool: 'file_drop', name: 'Filesystem', program: null,
  how: 'stat and directory listing — the dropped path, its size, dates and shape; nothing is read',
  defaultRunsOn: {},
  outputs: [
    { key: 'path',        name: 'Path',          type: 'file_path', note: 'absolute; a bundle or sequence is its folder' },
    { key: 'name',        name: 'File name',     type: 'text' },
    { key: 'extension',   name: 'Extension',     type: 'text',      note: '"mov", "wav", "exr" (a sequence: its frames\'; a bundle: "imf" or "dcp")' },
    { key: 'media',       name: 'Media',         type: 'select',    choices: MEDIA, note: 'as classified from the extension; "other" when unrecognised' },
    { key: 'kind',        name: 'Kind',          type: 'select',    choices: KINDS },
    { key: 'manifest',    name: 'Manifest',      type: 'structured:manifest' },
    { key: 'file_count',  name: 'File count',    type: 'number' },
    { key: 'total_size',  name: 'Total size',    type: 'number',    note: 'bytes; give the field options.format = "bytes"' },
    { key: 'modified',    name: 'Modified',      type: 'date',      note: 'the newest member\'s mtime, as a day (UTC)' },
  ],
};

const SEQUENCE: Analyzer = {
  id: 'sequence', tool: 'file_drop', name: 'Image sequence', program: null,
  how: 'the frame range from the file names in the folder (pattern, first, last, gaps)',
  defaultRunsOn: { kind: ['sequence'] },
  outputs: [
    { key: 'first_frame', name: 'First frame',    type: 'number' },
    { key: 'last_frame',  name: 'Last frame',     type: 'number' },
    { key: 'frame_count', name: 'Frame count',    type: 'number', note: 'frames present' },
    { key: 'gaps',        name: 'Missing frames', type: 'number', note: 'count of missing frames; the ranges are in the manifest' },
  ],
};

const IMF: Analyzer = {
  id: 'imf', tool: 'file_drop', name: 'IMF / DCP package', program: null,
  how: 'reads the ASSETMAP and the first CPL of a package folder',
  defaultRunsOn: { kind: ['bundle'] },
  outputs: [
    { key: 'bundle_type', name: 'Package type', type: 'select', choices: ['imf', 'dcp'] },
    { key: 'cpl_title',   name: 'CPL title',    type: 'text',   note: 'ContentTitleText / AnnotationText of the first CPL' },
  ],
};

const FFPROBE: Analyzer = {
  id: 'ffprobe', tool: 'file_drop', name: 'ffprobe', program: 'ffprobe',
  how: 'ffprobe -show_format -show_streams on the file (a sequence: its first frame; a channel set: each member)',
  defaultRunsOn: { media: ['video', 'audio'] },
  outputs: [
    { key: 'ffprobe.version',  name: 'ffprobe version', type: 'text',   note: 'provenance: which ffprobe wrote the rest' },
    { key: 'raw_dump',         name: 'Raw dump',        type: 'text',   note: 'the whole of what ffprobe said (-show_format -show_streams, as JSON) — a long-text field; the fallback for anything the outputs below do not carry. SINGLE FILES only: a sequence\'s frame or a set\'s members get none' },
    { key: 'container',        name: 'Container',       type: 'select', vocabulary: 'container', choices: VOCABULARIES.container.choices, note: 'the CANONICAL name, looked up from the raw format name, brand, extension and MXF pattern in contract/vocab.ts: "QuickTime", "MP4", "MXF OP1a", "MXF OP-Atom"; absent when the table has no entry' },
    { key: 'container_raw',    name: 'Container (raw)', type: 'text',   note: 'ffprobe\'s format_name, whole: "mov,mp4,m4a,3gp,3g2,mj2" (the QuickTime family — it cannot tell .mov from .mp4; the brand can), "mxf", "wav"' },
    { key: 'major_brand',      name: 'Brand (raw)',     type: 'text',   note: 'the ftyp atom\'s major_brand: "qt  " is QuickTime, "isom"/"mp42" are MP4; absent when the file has no ftyp' },
    { key: 'mxf_op',           name: 'MXF pattern (raw)', type: 'text', note: 'the operational pattern decoded from the MXF\'s operational_pattern_ul tag: "OP1a", "OP1b", "OP-Atom"; absent for anything but an MXF' },
    { key: 'codec',            name: 'Codec',           type: 'select', vocabulary: 'video_codec', choices: VOCABULARIES.video_codec.choices, note: 'the CANONICAL name, looked up from codec + profile in contract/vocab.ts: "ProRes 4444 XQ", "H.264"; absent when the table has no entry' },
    { key: 'video_codec',      name: 'Video codec (raw)', type: 'text', note: 'as ffprobe says it: "prores", "dnxhd", "h264", "exr"' },
    { key: 'codec_profile',    name: 'Codec profile (raw)', type: 'text', note: 'as ffprobe says it: "XQ", "HQ", "High"' },
    { key: 'dimensions',       name: 'Dimensions',      type: 'dimensions', note: 'the stored frame size as ONE value, "1920×1080" (contract/dimensions.ts) — what a spec says; as coded (anamorphic: not the display size)' },
    { key: 'width',            name: 'Width',           type: 'number', note: 'stored frame size, as coded (anamorphic: not the display size) — the two plain numbers, for a table that wants them apart' },
    { key: 'height',           name: 'Height',          type: 'number' },
    { key: 'frame_rate',       name: 'Frame rate',      type: 'number', note: '23.976, 25, 29.97 — 3 decimals' },
    { key: 'frame_count',      name: 'Frame count',     type: 'number' },
    { key: 'duration',         name: 'Duration',        type: 'text',   note: 'HH:MM:SS:FF at the file\'s rate, non-drop' },
    { key: 'duration_seconds', name: 'Duration (s)',    type: 'number' },
    { key: 'start_timecode',   name: 'Start timecode',  type: 'text',   note: 'from the format, video or data (tmcd) stream tags' },
    { key: 'pixel_format',     name: 'Pixel format',    type: 'text',   note: '"yuv422p10le", "rgb48le"' },
    { key: 'bit_depth',        name: 'Bit depth',       type: 'number' },
    { key: 'chroma',           name: 'Chroma',          type: 'select', choices: ['4:4:4', '4:2:2', '4:2:0', '4:1:1', 'RGB', 'Monochrome'], note: 'from the pixel format' },
    { key: 'color_primaries',  name: 'Primaries',       type: 'select', vocabulary: 'color_primaries', choices: VOCABULARIES.color_primaries.choices, note: 'canonical: "Rec. 709", "Rec. 2020", "P3-D65" (contract/vocab.ts)' },
    { key: 'color_primaries_raw', name: 'Primaries (raw)', type: 'text', note: 'as ffprobe names them: "bt709", "bt2020", "smpte432"' },
    { key: 'color_transfer',   name: 'Transfer',        type: 'select', vocabulary: 'color_transfer', choices: VOCABULARIES.color_transfer.choices, note: 'canonical: "Rec. 709", "PQ (SMPTE 2084)", "HLG"' },
    { key: 'color_transfer_raw', name: 'Transfer (raw)', type: 'text',  note: 'as ffprobe names it: "bt709", "smpte2084", "arib-std-b67"' },
    { key: 'color_matrix',     name: 'Matrix',          type: 'select', vocabulary: 'color_matrix', choices: VOCABULARIES.color_matrix.choices, note: 'canonical: "Rec. 709", "Rec. 2020 (non-constant)"' },
    { key: 'color_matrix_raw', name: 'Matrix (raw)',    type: 'text',   note: 'as ffprobe names it (color_space): "bt709", "bt2020nc"' },
    { key: 'color_range',      name: 'Range',           type: 'select', choices: ['legal', 'full'], note: 'ffprobe\'s "tv" is legal (video) range, "pc" is full' },
    { key: 'scan',             name: 'Scan',            type: 'select', choices: ['progressive', 'interlaced (TFF)', 'interlaced (BFF)', 'interlaced'], note: 'field dominance by the field DISPLAYED first; plain "interlaced" only when ffprobe cannot say which' },
    { key: 'video_bitrate',    name: 'Video bitrate',   type: 'number', note: 'bits per second, the video STREAM\'s own; blank when the file does not state it (common in MOV) — never the whole file\'s rate' },
    { key: 'audio_codec',        name: 'Audio codec',     type: 'select', vocabulary: 'audio_codec', choices: VOCABULARIES.audio_codec.choices, note: 'the CANONICAL name, looked up from the raw codec in contract/vocab.ts: "PCM", "AAC", "Dolby Digital Plus (E-AC-3)"; absent when the table has no entry' },
    { key: 'audio_codec_raw',    name: 'Audio codec (raw)', type: 'text', note: 'as ffprobe says it: "pcm_s24le", "aac", "eac3"' },
    { key: 'audio_stream_count', name: 'Audio streams',   type: 'number' },
    { key: 'audio_channels',     name: 'Audio channels',  type: 'number', note: 'total, across streams' },
    { key: 'audio_layout',       name: 'Audio layout',    type: 'structured:audio_layout', note: 'one track per stream, named from the MOV track-name atom (qt.rs) or the title tag, else A1…; channels labelled from the stream layout — named ("5.1") or per-track chan atoms ("1 channels (DL)" → Lt) — else ch1…' },
    { key: 'sample_rate',        name: 'Sample rate',     type: 'number' },
    { key: 'audio_bit_depth',    name: 'Audio bit depth', type: 'number' },
  ],
};

/**
 * HASHES ARE NOT RECIPE STEPS (the owner, Nov 10: the step, its "into the manifest"
 * tick and its optional column were three ways to be confused about one thing).
 * There is nothing to enable and nothing to map:
 *
 *  - Every hash lives in the record's MANIFEST, per file: `hashes.<algo>` on a single
 *    file, on each member of a bundle or channel set. Written through the Manifest
 *    field the filesystem step maps — which File drop therefore REQUIRES. A sequence
 *    is not hashed. No hash has a column of its own; copy one out of the manifest
 *    when a column is wanted.
 *  - NOTHING is hashed at a drop (the owner, Nov 23: a hash of a large file off the
 *    NAS is ten minutes of reading, whatever the algorithm). "Is this the same
 *    file" is size + modified date (contract/fingerprint.ts), which costs a stat.
 *  - md5, xxh3 and sha256 are CHECKSUMS (`CHECKSUMS`): run by hand from any record
 *    of a File-drop table (▶ on its Manifest), never read by the app. xxh3 is the
 *    quick one on local storage; md5 is the one clients ask for.
 *
 * The analyzers stay in ANALYZERS — the shell runs them by these ids and the
 * handshake reports them — but `analyzersOf` does not offer them to a recipe and
 * `toolsProblem` refuses one in a recipe (sql/021 took them out of stored ones).
 */
const hashAnalyzer = (algo: string, note: string): Analyzer => ({
  id: `hash-${algo}`, tool: 'file_drop', name: `Hash (${algo})`, program: null,
  how: `${note}; one hash per file — a bundle or channel set gets one per member, into the manifest; a sequence is not hashed`,
  defaultRunsOn: { kind: ['file', 'bundle', 'channel_set'] },
  outputs: [{ key: 'hash', name: 'Hash', type: 'text', note: `"${algo}:<hex>" — the algorithm travels with the value; a single file's only (a set's members are hashed into the manifest)` }],
});
export const HASH_ALGORITHMS = ['xxh3', 'sha256', 'md5'] as const;
/** The checksums a record offers to run by hand, in the order the tray shows them. */
export const CHECKSUMS = ['md5', 'xxh3', 'sha256'] as const;

/**
 * The Resolve tool's one analyzer (RESOLVE-BRIEF.md R1.2): the desktop runs the
 * host's `python3` on a script compiled into the app, which asks the RUNNING
 * Resolve — its scripting API — about one timeline of the open project. Nothing
 * of it comes from the server; the page names only the timeline, picked from the
 * list the desktop itself read.
 *
 * Timecode labels are as Resolve's timeline counts them (";" before the frames at
 * a drop base); `end_timecode` is EXCLUSIVE, the label of the frame after the
 * last, as `video_layout` has it. `audio_layout` is DERIVED from `audio_tracks` by
 * `layoutFromTimeline` (contract/shapes.ts), in the page, so the mapping of
 * Resolve's track formats to channels is one tested table in one place.
 */
const RESOLVE: Analyzer = {
  id: 'resolve', tool: 'resolve', name: 'Resolve timeline', program: 'python3',
  how: 'asks the running DaVinci Resolve, through its scripting API, about one timeline of the open project; reads only',
  defaultRunsOn: {},
  outputs: [
    { key: 'resolve.version', name: 'Resolve version',   type: 'text',   note: 'provenance: GetVersionString() of the Resolve that answered, "20.1.0"' },
    { key: 'project',         name: 'Project',           type: 'text',   note: 'the open project\'s name' },
    { key: 'timeline_name',   name: 'Timeline name',     type: 'text' },
    { key: 'dimensions',      name: 'Dimensions',        type: 'dimensions', note: 'the timeline resolution as ONE value, "1920×1080"' },
    { key: 'width',           name: 'Width',             type: 'number' },
    { key: 'height',          name: 'Height',            type: 'number' },
    { key: 'frame_rate',      name: 'Frame rate',        type: 'number', note: 'the timeline frame rate, 3 decimals: 23.976, 25, 29.97 — as ffprobe\'s Frame rate stores it' },
    { key: 'drop_frame',      name: 'Drop frame',        type: 'checkbox', note: 'whether the timeline counts drop-frame timecode' },
    { key: 'start_timecode',  name: 'Start timecode',    type: 'text',   note: '"00:59:30:00"; ";" before the frames at a drop base' },
    { key: 'end_timecode',    name: 'End timecode',      type: 'text',   note: 'EXCLUSIVE: the label of the frame after the last' },
    { key: 'duration',        name: 'Duration',          type: 'text',   note: 'HH:MM:SS:FF at the timeline\'s rate, non-drop (as ffprobe\'s Duration)' },
    { key: 'duration_frames', name: 'Duration (frames)', type: 'number' },
    { key: 'audio_tracks',    name: 'Audio tracks',      type: 'structured:timeline_audio', note: 'every audio track — its name, Resolve\'s format, and the clips on it (start, end, file path); mute is not read' },
    { key: 'audio_layout',    name: 'Audio layout',      type: 'structured:audio_layout', note: 'DERIVED from the tracks: one track per Resolve track, channels by format (stereo → L R, 5.1 → L R C LFE Ls Rs…), so a layout compare can read it' },
    { key: 'audio_files',     name: 'Audio files',       type: 'link',   note: 'the clips\' files as records of the LINKED table, found by exact absolute path against its path column; a clip with no record is reported, never created; replaces what the field held' },
  ],
};

/**
 * The waveform (contract/waveform.ts): the broad fingerprint of a file's audio, as
 * digits in a structured field — no image, no attachment. It reads EVERY audio
 * sample (a skipped read would call a track with one pop on it silent), which off a
 * NAS is the audio's whole size: under a minute for a feature's 5.1, but never
 * free. So it is ALWAYS asked for from the record (`MANUAL_ONLY`: ▶ Waveform in the
 * tray), whatever the step says, and it runs on the hash line — one long read at a
 * time, with the footer's progress and cancel.
 */
const WAVEFORM: Analyzer = {
  id: 'waveform', tool: 'file_drop', name: 'Waveform', program: 'ffmpeg',
  how: 'ffmpeg decodes every audio stream of the file (video is never read); per channel, 240 columns of peak and RMS level on one dB scale — a channel set: each member in order. Only when asked for from the record',
  defaultRunsOn: { media: ['video', 'audio'], kind: ['file', 'channel_set'] },
  outputs: [
    { key: 'waveform.version', name: 'ffmpeg version', type: 'text', note: 'provenance: which ffmpeg decoded the audio' },
    { key: 'waveform',       name: 'Waveform',       type: 'structured:waveform', note: 'a structured field of the Waveform shape: per channel, peak and RMS level a column (−60…0 dBFS in 16 steps), drawn in the tray and on cards' },
  ],
};
/** Analyzers that never run at a drop, whatever their step's `when` says: they read the whole file. */
export const MANUAL_ONLY: ReadonlySet<string> = new Set(['waveform']);

export const ANALYZERS: readonly Analyzer[] = [
  FILESYSTEM, SEQUENCE, IMF, FFPROBE, WAVEFORM, RESOLVE,
  hashAnalyzer('xxh3', 'xxh3-64, fast, NOT cryptographic — a quick checksum; no quicker than md5 when the storage is what is slow'),
  hashAnalyzer('sha256', 'SHA-256 — slow on large files; for a checksum a client will verify'),
  hashAnalyzer('md5', 'MD5 — what a delivery\'s checksum request almost always means; slow on large files'),
];
export const analyzerOf = (id: string) => ANALYZERS.find((a) => a.id === id);
/** The analyzers one tool's recipe may name — what its editor offers. */
export const analyzersOf = (tool: ToolId): Analyzer[] => ANALYZERS.filter((a) => a.tool === tool && !a.id.startsWith('hash-'));

/* ── the recipe a table stores ───────────────────────────────────────────── */

export const RunsOnSchema = z.strictObject({
  media: z.array(z.enum(MEDIA)).optional(),
  kind: z.array(z.enum(KINDS)).optional(),
});
export const WHEN = ['drop', 'manual'] as const;
export const Step = z.strictObject({
  analyzer: z.string(),
  /** Absent = the analyzer's default. `{}` = everything. Both lists given = both must match. */
  runs_on: RunsOnSchema.optional(),
  /** Absent = `drop`: runs when a file is dropped. `manual`: skipped at the drop, run
   *  from the record by hand (the ▶ in the record tray). */
  when: z.enum(WHEN).optional(),
  map: z.record(z.string(), z.guid()),
});
export const Recipe = z.strictObject({ steps: z.array(Step) });
export type Step = z.infer<typeof Step>;
export type Recipe = z.infer<typeof Recipe>;
export type RunsOn = z.infer<typeof RunsOnSchema>;

/**
 * `tables.tools`: `{ "file_drop": <Recipe> }`. Presence means ENABLED. Replaced
 * whole on `table.update { tools }`. Field ids have no foreign keys (views/sections
 * precedent): `field.delete` does not rewrite this; an id that no longer resolves
 * is skipped when the recipe runs.
 */
export const TablesTools = z.partialRecord(z.enum(TOOL_IDS), Recipe);   // partial: `{}` = nothing enabled
export type TablesTools = z.infer<typeof TablesTools>;

/**
 * The outputs a tool cannot work without, per tool. File drop: the path, by which
 * a dropped file is matched to its record, and the manifest, where its fingerprint
 * and checksums are kept. The Resolve tool: nothing — it writes
 * onto the record it was asked from, so an empty map is merely a tool that writes
 * nothing yet (how every recipe starts out).
 */
export const REQUIRED_BY_TOOL: Record<ToolId, Array<{ analyzer: string; key: string }>> = {
  file_drop: [{ analyzer: 'filesystem', key: 'path' }, { analyzer: 'filesystem', key: 'manifest' }],
  resolve: [],
};
/** File drop's — the name the editor and `enableFileDrop` have always used. */
export const REQUIRED = REQUIRED_BY_TOOL.file_drop;

/** Validation, on write (server) and in the editor (client). The first problem, or null. */
export function toolsProblem(tools: unknown, fields: Iterable<ToolFieldLike>): string | null {
  const parsed = TablesTools.safeParse(tools);
  if (!parsed.success) { const i = parsed.error.issues[0]; return i ? `${i.path.join('.') || 'tools'}: ${i.message}` : 'not a tools config'; }
  const byId = new Map<string, ToolFieldLike>();
  for (const f of fields) byId.set(f.id, f);

  for (const [toolId, recipe] of Object.entries(parsed.data)) {
    const tool = toolId as ToolId, toolName = TOOL_NAMES[tool] ?? tool;
    // The Resolve tool's recipe is its one step: there is one thing it reads, and
    // nothing to filter (no "runs on": no dropped things) or defer (no "when": it is
    // always asked for by hand).
    if (tool === 'resolve') {
      if (recipe.steps.length !== 1) return `${toolName} has exactly one step (the timeline it reads), not ${recipe.steps.length}`;
      const st = recipe.steps[0];
      for (const k of ['runs_on', 'when'] as const) {
        if (st[k] !== undefined) return `${toolName}: "${k}" means nothing for this tool — it is run by hand, on the one record it was asked from`;
      }
    }
    const used = new Map<string, string>();   // field id → "analyzer.output" that writes it
    for (const [i, step] of recipe.steps.entries()) {
      const a = analyzerOf(step.analyzer);
      if (!a) return `${toolId} step ${i + 1}: unknown analyzer "${step.analyzer}"`;
      if (isHashStep(step)) return `${toolName} step ${i + 1}: a hash is not a recipe step — md5, xxh3 and sha256 run by hand from the record, into its manifest`;
      if (a.tool !== tool) return `${toolName} step ${i + 1}: "${a.name}" belongs to ${TOOL_NAMES[a.tool] ?? a.tool}, not to ${toolName}`;
      for (const [key, fieldId] of Object.entries(step.map)) {
        const out = a.outputs.find((o) => o.key === key);
        if (!out) return `${a.name}: no output called "${key}"`;
        const field = byId.get(fieldId);
        if (!field) return `${a.name}: "${out.name}" is mapped to a field that is not on this table`;
        if (!fieldAccepts(out, field)) return `${a.name}: "${out.name}" (${out.type}) cannot be written to a ${field.type} field`;
        // Two steps into one field would race: whichever finished last would win.
        const prev = used.get(fieldId);
        if (prev && prev !== `${a.id}.${key}`) return `two outputs (${prev} and ${a.id}.${key}) are mapped to the same field`;
        used.set(fieldId, `${a.id}.${key}`);
      }
    }
    for (const r of REQUIRED_BY_TOOL[tool]) {
      if (!recipe.steps.some((s) => s.analyzer === r.analyzer && r.key in s.map)) {
        const a = analyzerOf(r.analyzer)!;
        return `${TOOL_NAMES[toolId] ?? toolId} needs "${a.outputs.find((o) => o.key === r.key)?.name}" (${a.name}) mapped`;
      }
    }
  }
  return null;
}

/**
 * The mappings a recipe carries that no longer hold — an output the analyzer no
 * longer has (a key renamed across versions), a field that is gone, or one the
 * output may no longer be written to — taken out, each named. The server stays
 * strict (`toolsProblem`); the EDITOR calls this before every save, because one
 * stale entry used to refuse every edit of the recipe until the whole tool was
 * removed and re-added (the owner, Oct 17). The runtime already skips a dangling
 * id (`resolveMap`); this makes the stored recipe say what the runtime does.
 */
export function pruneTools(tools: TablesTools, fields: Iterable<ToolFieldLike>): { tools: TablesTools; dropped: string[] } {
  const byId = new Map<string, ToolFieldLike>();
  for (const f of fields) byId.set(f.id, f);
  const dropped: string[] = [];
  const out: TablesTools = {};
  for (const [toolId, recipe] of Object.entries(tools) as Array<[keyof TablesTools, Recipe]>) {
    out[toolId] = { ...recipe, steps: recipe.steps.map((step) => {
      const a = analyzerOf(step.analyzer);
      const map: Record<string, string> = {};
      for (const [key, fieldId] of Object.entries(step.map)) {
        const o = a?.outputs.find((x) => x.key === key);
        const field = byId.get(fieldId);
        if (!a) { map[key] = fieldId; continue; }               // an unknown analyzer is a different problem; left for toolsProblem
        if (!o) { dropped.push(`${a.name}: no output called "${key}" any more`); continue; }
        if (!field) { dropped.push(`${a.name}: "${o.name}" was mapped to a field that no longer exists`); continue; }
        if (!fieldAccepts(o, field)) { dropped.push(`${a.name}: "${o.name}" (${o.type}) can no longer be written to that ${field.type} field`); continue; }
        map[key] = fieldId;
      }
      return { ...step, map };
    }) };
  }
  return { tools: out, dropped };
}

/** A checksum as the step it runs as, by hand from the record. Never stored in a recipe, never run at a drop. */
export const hashStep = (algo: string): Step => ({ analyzer: `hash-${algo}`, map: {} });
/** A recipe's own steps. A hash step in a stored recipe (one sql/021 has not reached) is ignored, not run twice. */
export const stepsOf = (recipe: Recipe): Step[] => recipe.steps.filter((s) => !isHashStep(s));

/** The effective filter of a step. */
export const runsOnOf = (step: Step): RunsOn => step.runs_on ?? analyzerOf(step.analyzer)?.defaultRunsOn ?? {};
/** A step run by hand from the record, not at the drop. */
export const isManual = (step: Step): boolean => step.when === 'manual' || MANUAL_ONLY.has(step.analyzer);
export const isHashStep = (step: Step): boolean => step.analyzer.startsWith('hash-');

/** Does a step apply to a dropped thing? An absent list is no constraint. */
export function stepApplies(step: Step, unit: { media: string; kind: string }): boolean {
  const r = runsOnOf(step);
  if (r.media && !r.media.includes(unit.media as Media)) return false;
  if (r.kind && !r.kind.includes(unit.kind as Kind)) return false;
  return true;
}

/** Only outputs whose mapped field still exists — what a step actually writes to. Output key → field KEY. */
export function resolveMap(step: Step, fields: Iterable<{ id: string; key: string }>): Map<string, string> {
  const keyOf = new Map<string, string>();
  for (const f of fields) keyOf.set(f.id, f.key);
  const out = new Map<string, string>();
  for (const [k, id] of Object.entries(step.map)) { const key = keyOf.get(id); if (key) out.set(k, key); }
  return out;
}

/**
 * The recipe as sentences a person can check against the table — the Summary
 * view, and what a reader should get from the JSON in a year. `versions` is the
 * handshake's report (analyzer id → version, or null for "not on this machine").
 */
export function describe(recipe: Recipe, fields: Iterable<{ id: string; name: string }>, versions: Record<string, string | null> = {}): string[] {
  const nameOf = new Map<string, string>();
  for (const f of fields) nameOf.set(f.id, f.name);
  return recipe.steps.map((step, i) => {
    const a = analyzerOf(step.analyzer);
    if (!a) return `${i + 1}. Unknown analyzer "${step.analyzer}".`;
    const r = runsOnOf(step);
    const cond = [r.media?.length ? r.media.join(' or ') : '', r.kind?.length ? r.kind.map((k) => k.replace('_', ' ')).join(' or ') : ''].filter(Boolean);
    const when = a.tool === 'resolve' ? 'For the timeline picked, when asked from the record'
      : (cond.length ? `If ${cond.join(', and ')}` : 'For everything') + (isManual(step) ? ', when asked from the record' : '');
    const v = a.id in versions ? (versions[a.id] === null ? ' (not on this machine)' : ` ${versions[a.id]}`) : '';
    const via = a.program ? `${a.program}${v}` : a.name;
    // In the analyzer's own output order — jsonb does not keep a map's key order.
    const cols = a.outputs.filter((o) => o.key in step.map).map((o) => `${o.name} → ${nameOf.get(step.map[o.key]) ?? 'a missing field'}`);
    return `${i + 1}. ${when}: ${via} → ${cols.length ? cols.join(', ') : 'nothing mapped'}.`;
  });
}

/** The recipe a tool starts with when switched on. File drop: the filesystem, then ffprobe. Resolve: its one step. */
export function defaultRecipe(tool: ToolId = 'file_drop'): Recipe {
  if (tool === 'resolve') return { steps: [{ analyzer: 'resolve', map: {} }] };
  return { steps: [{ analyzer: 'filesystem', map: {} }, { analyzer: 'ffprobe', map: {} }] };
}

/** What File drop does with hashes, as the Summary's closing line — there is no step to read it from. */
export const HASHES_SUMMARY = 'Nothing is hashed at a drop: a file is matched to its record by size and modified date. md5, xxh3 and sha256 run from the record when asked, into the manifest.';

/* ── provenance ──────────────────────────────────────────────────────────── */

/**
 * `MutationRequest.via` — a short tag naming the tool that produced a batch, stored
 * in the log (sql/014 `mutations.via`) and carried on every stream event, so History
 * can say "45 records · via File drop". Absent for everything a person typed.
 */
export const Via = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);
