/**
 * ============================================================================
 *  Incoming — files a HELPER has read, waiting in the tray to be put somewhere.
 * ============================================================================
 *
 *  HELPER-BRIEF.md (Dec 21, 2026). The web app in a browser cannot learn a dropped
 *  file's path, so a small native window — the helper — takes the drop, does the
 *  reading (classify, ffprobe, a hash when asked), and PUSHES what it found here.
 *  The web app shows each one as a placeholder in the Incoming tray; dragging a
 *  placeholder onto a canvas, a grid, a card or a row does what dropping the file
 *  there does in the desktop client.
 *
 *  Three things this shape is careful about:
 *
 *  1. AN ITEM IS NOT A RECORD. It is not in the mutation log, it has no undo and no
 *     replay, and nothing in the database changes because one arrived. It becomes
 *     (or updates) a record only when a person drops it on something — "nothing
 *     invisible" (the owner, Oct 18).
 *
 *  2. ONE DIRECTION. The helper sends; nothing answers it with work to do. There is
 *     no field here, and no route, by which the server or the page can ask a helper
 *     to read, run or open anything. What a helper may reach with its token is the
 *     two POSTs below and nothing else (auth.ts, "helpers").
 *
 *  3. THE HELPER KNOWS NO TABLE. It sends what the file IS — the classifier's unit
 *     and each analyzer's raw outputs. Which table takes it, the recipe, the
 *     vocabulary and the field mapping are the page's, at the moment of the drop,
 *     exactly as for a native drop (client/tools/fileDrop.ts).
 */

import { z } from 'zod';

const uuid = z.guid();

/**
 * What the classifier (src-tauri/src/tools/classify.rs) says physically arrived:
 * one file, a bundle (IMF / DCP folder), an image sequence, or a set of mono
 * channels. The same value the desktop client's `classify` command returns.
 */
export const Unit = z.object({
  kind: z.enum(['file', 'bundle', 'sequence', 'channel_set']),
  path: z.string().min(1).max(4096),
  name: z.string().max(1024),
  extension: z.string().max(64),
  media: z.string().max(64),
  manifest: z.record(z.string(), z.unknown()),
  file_count: z.number().int().nonnegative(),
  total_size: z.number().nonnegative(),
  modified: z.string().max(64),
  /** Newest modification time, unix seconds (0: unknown). Absent from a build before Nov 23, 2026. */
  mtime: z.number().nonnegative().optional(),
  probe_target: z.string().max(4096).nullable(),
  members: z.array(z.string().max(4096)),
  bundle_type: z.string().max(64).nullable(),
  cpl_title: z.string().max(1024).nullable(),
});
export type Unit = z.infer<typeof Unit>;

/**
 * What the helper is doing to an item RIGHT NOW, for the bar on its placeholder
 * (the owner, Dec 21: "I don't like invisible progress"). `null` on the item means
 * it has finished and is whole.
 *
 *   label      what is running, as the tray prints it: "ffprobe", "md5"
 *   fraction   0..1 when it can be measured (a hash knows its bytes); null when it
 *              cannot (ffprobe says nothing until it is done) — the bar then shows
 *              that work is going on without pretending to know how much
 */
export const IncomingProgress = z.object({
  label: z.string().min(1).max(64),
  fraction: z.number().min(0).max(1).nullable(),
});
export type IncomingProgress = z.infer<typeof IncomingProgress>;

/**
 * One item, as the helper sends it. `POST /api/helper/incoming` with the same `id`
 * REPLACES the item (the helper sends it once when classified, and again when the
 * slower analyzers have answered), so a retried request is harmless.
 */
export const IncomingItem = z.object({
  /** Chosen by the helper. */
  id: uuid,
  /** `file`: anything the classifier produces. (`timeline`, the Resolve read, comes with HELPER-BRIEF H5.) */
  kind: z.literal('file'),
  unit: Unit,
  /** Analyzer id (contract/tools.ts) → its raw outputs, for the analyzers that RUN A PROGRAM ("ffprobe"). The immediate ones are derived from `unit` by the page. */
  outputs: z.record(z.string().max(64), z.record(z.string(), z.unknown())),
  /** Analyzer id → why it failed, as a sentence ("ffprobe is not installed on this computer"). */
  errors: z.record(z.string().max(64), z.string().max(2000)),
  progress: IncomingProgress.nullable(),
  /** The computer the helper runs on, for the placeholder's label — paths are that machine's. */
  host: z.string().max(255),
  /** The helper's version. */
  helper: z.string().max(64),
});
export type IncomingItem = z.infer<typeof IncomingItem>;

/** `POST /api/helper/progress`: move one item's bar without sending the item again. */
export const IncomingProgressUpdate = z.object({ id: uuid, progress: IncomingProgress.nullable() });
export type IncomingProgressUpdate = z.infer<typeof IncomingProgressUpdate>;

/** An item as the web app reads it (`GET /api/incoming`, and in the stream). */
export const IncomingRow = IncomingItem.extend({
  /** When the helper first sent it. Items nobody touches for INCOMING_DAYS are cleared. */
  createdAt: z.string(),
});
export type IncomingRow = z.infer<typeof IncomingRow>;

/** An item is whole — every analyzer has answered or failed — and may be dropped somewhere. */
export const isReady = (item: Pick<IncomingItem, 'progress'>) => item.progress === null;

/** Untouched items older than this are cleared by the server. */
export const INCOMING_DAYS = 7;
/** How many items one person's tray may hold. A helper sending more is refused, not queued. */
export const INCOMING_MAX_ITEMS = 2000;

/**
 * The tray's own stream event. NOT a log row: no `seq`, never replayed, and
 * delivered ONLY to the streams of the person whose tray it is. A client that was
 * away simply reads `GET /api/incoming` when it connects.
 */
export const IncomingEvent = z.discriminatedUnion('op', [
  z.object({ kind: z.literal('incoming'), op: z.literal('put'), item: IncomingRow }),
  z.object({ kind: z.literal('incoming'), op: z.literal('progress'), id: uuid, progress: IncomingProgress.nullable() }),
  z.object({ kind: z.literal('incoming'), op: z.literal('remove'), ids: z.array(uuid) }),
]);
export type IncomingEvent = z.infer<typeof IncomingEvent>;

/** A helper as Settings lists it: `GET /api/helpers`. The token itself is shown once, to the helper, and never again. */
export interface HelperRow { id: string; host: string; createdAt: string; lastSeenAt: string }
