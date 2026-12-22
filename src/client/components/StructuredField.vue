<!--
  A `structured` field in the record tray. It looks at the field's SHAPE and hands
  the value to whichever component knows that shape:

    manifest       ManifestView — READ-ONLY. A manifest is written by a tool (the
                   desktop drop tool), not typed; it describes files on disk, and a
                   hand-edited one would describe nothing.
    audio_layout   AudioLayoutEditor — tracks, presets, split/merge, copy/paste, compare.
    video_layout   VideoLayoutEditor — a strip of blocks over the list they are typed in.
    report         ReportEditor — the walk's levels.
    calendar       CalendarEditor — sources and rows (VIEWS-BRIEF.md B8).
    timeline_audio TimelineAudioView — READ-ONLY, and the one shape with no "edit
                   as JSON" either: Resolve is the source of truth (RESOLVE-BRIEF.md
                   R1.3). Change the timeline, then ingest it again.
    waveform       WaveformView — READ-ONLY, the desktop's (contract/waveform.ts). Its
                   bar carries the ▶ that draws it: the one place a waveform is asked
                   for, on the field it lands in. No "edit as JSON": digits nobody types.
    json           the raw editor below.

  Every OTHER shape also has "edit as JSON", behind a toggle: the escape hatch for fixing
  one wrong number in a manifest, or for a shape this build has no editor for. It
  saves only what contract/shapes.ts accepts — the same check the server makes —
  and says why when it will not.

  It is drawn inside a block's box in the tray (RecordPanel.vue .rp-under) in the
  rich-text editor's shape: a BAR on top — the summary at the left, the shape's own
  note or toggle at the right — and the editor or view under it.
-->
<template>
  <div class="sf" @click.stop @keydown.stop>
    <!-- The BAR, as the rich-text editor has its toolbar: the value's one-line summary
         (the same line the card and the folded row print), and at the right end what
         the shape has to say about itself — "edit as JSON…", or, for timeline audio,
         where the value comes from and the rate its lengths count at. -->
    <div class="sf-bar">
      <span class="sf-summary" :class="{ empty: value === undefined }">{{ summary || 'empty' }}</span>
      <span class="sf-spacer" />
      <span v-if="shape === 'timeline_audio'" class="sf-note" :title="taTitle">{{ taNote }}</span>
      <template v-else-if="shape === 'waveform'">
        <span v-if="waveJob" class="sf-note">{{ waveJob }}</span>
        <button v-else-if="waveRun !== null" class="sf-toggle run-wave" :title="waveTitle" @click="runManualStep(store, recordId, waveRun)">▶ {{ value === undefined ? 'draw' : 'draw again' }}</button>
        <span v-else class="sf-note" :title="waveTitle">{{ waveNote }}</span>
      </template>
      <button v-else-if="!raw" class="sf-toggle edit-json" @click="openRaw">{{ shape === 'json' ? (value === undefined ? 'add…' : 'edit…') : 'edit as JSON…' }}</button>
    </div>

    <div class="sf-body" :class="{ flush: shape === 'timeline_audio' && !raw }">
      <template v-if="!raw">
        <ManifestView v-if="shape === 'manifest' && value !== undefined" :value="value" />
        <AudioLayoutEditor v-else-if="shape === 'audio_layout'" :store="store" :record-id="recordId" :field="field" :value="value"
                           @set="(v) => $emit('set', field.key, v)" @unset="$emit('unset', field.key)" />
        <VideoLayoutEditor v-else-if="shape === 'video_layout'" :store="store" :record-id="recordId" :field="field" :value="value"
                           @set="(v) => $emit('set', field.key, v)" @unset="$emit('unset', field.key)" />
        <ReportEditor v-else-if="shape === 'report'" :store="store" :record-id="recordId" :field="field" :value="value"
                      @set="(v) => $emit('set', field.key, v)" />
        <CalendarEditor v-else-if="shape === 'calendar'" :store="store" :record-id="recordId" :field="field" :value="value"
                        @set="(v) => $emit('set', field.key, v)" />
        <TimelineAudioView v-else-if="shape === 'timeline_audio' && value !== undefined" :store="store" :record-id="recordId" :value="value" />
        <p v-else-if="shape === 'timeline_audio'" class="sf-empty">Nothing read yet — right-click the record → Ingest info from Resolve…</p>
        <WaveformView v-else-if="shape === 'waveform' && value !== undefined" :value="value" :layout="waveLayout" :stale="waveStale" />
        <p v-else-if="shape === 'waveform'" class="sf-empty">{{ waveRun !== null ? 'Not drawn yet — ▶ draw reads all of the file\'s audio, so it only runs when asked.' : waveNote }}</p>
      </template>

      <div v-if="raw" class="sf-raw">
        <textarea v-model="draft" class="sf-json" spellcheck="false" rows="10" />
        <p v-if="error" class="sf-error">{{ error }}</p>
        <div class="sf-line">
          <button class="sf-btn primary save-json" @click="saveRaw">save</button>
          <button class="sf-btn" @click="raw = false">cancel</button>
          <button v-if="value !== undefined" class="sf-btn danger" @click="$emit('unset', field.key); raw = false">clear</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Store } from '../store';
import type { FieldRow } from '../state';
import { shapeOf, summarise } from '../../contract/shapes';
import { validateValue } from '../../contract/values';
import { reportDefError } from '../../contract/reports';
import { calendarDefError } from '../../contract/calendar';
import ManifestView from './ManifestView.vue';
import AudioLayoutEditor from './AudioLayoutEditor.vue';
import VideoLayoutEditor from './VideoLayoutEditor.vue';
import ReportEditor from './ReportEditor.vue';
import CalendarEditor from './CalendarEditor.vue';
import TimelineAudioView from './TimelineAudioView.vue';
import WaveformView from './WaveformView.vue';
import { Waveform, waveIsStale } from '../../contract/waveform';
import { audioLayoutOf, manifestStatOf, runManualStep, waveformStep, waveformUnavailable } from '../tools/fileDrop';
import { hashJobs } from '../tools/hashJobs';
import { isDesktop } from '../desktop';
import { recordTcBase } from '../tcBase';
import { baseLabel } from '../../contract/timecode';

const props = defineProps<{ store: Store; recordId: string; field: FieldRow; value: unknown }>();
const emit = defineEmits<{ set: [key: string, value: unknown]; unset: [key: string] }>();

const shape = computed(() => shapeOf(props.field));
const summary = computed(() => summarise(shape.value, props.value));

/** Timeline audio's bar: the rate its clip lengths are said at (client/tcBase.ts), and
    that the value is the Resolve tool's — there is no editor (RESOLVE-BRIEF.md R1.3). */
const taBase = computed(() => recordTcBase(props.store.state, props.recordId));
const taNote = computed(() => `${taBase.value ? `lengths at ${baseLabel(taBase.value)}` : 'lengths in frames'} · set by the Resolve tool`);
const taTitle = computed(() => `${taBase.value ? `Lengths count at ${baseLabel(taBase.value)}, the record's own frame rate.` : 'Lengths are in frames: the record has no frame rate for them to count at.'} Resolve is the source of truth — right-click the record → Ingest info from Resolve… to read the timeline again.`);

/* A waveform's bar: the ▶ that draws it — in the desktop app, when a step of the
   table's File drop recipe writes into THIS field and the record has a path — or
   why there is none; while it is being read, how far along (the job line's count). */
const waveRecord = computed(() => props.store.state.records.get(props.recordId));
const waveStepIndex = computed(() => (shape.value === 'waveform' && waveRecord.value ? waveformStep(props.store, waveRecord.value.table_id, props.field.id) : null));
const waveNote = computed(() => {
  if (waveStepIndex.value === null) return 'no step writes here — add Waveform in ⚙ Table settings → Desktop tools';
  if (!isDesktop()) return 'drawn from the desktop app';
  return waveformUnavailable() ?? '';
});
const waveRun = computed(() => (waveStepIndex.value !== null && isDesktop() && !waveformUnavailable() ? waveStepIndex.value : null));
const waveTitle = computed(() => waveNote.value || 'Read all of this file\'s audio and draw it: a column is its peak and its average level. It reads the whole file, so it runs only when asked — progress is in the sidebar footer.');
const waveJob = computed(() => {
  const j = hashJobs.find((x) => x.recordId === props.recordId && x.label === 'Waveform' && (x.state === 'running' || x.state === 'queued'));
  if (!j) return '';
  return j.state === 'queued' ? 'waiting its turn…' : j.total > 0 ? `reading… ${Math.min(100, Math.round((j.done / j.total) * 100))}%` : 'reading…';
});
const waveLayout = computed(() => (shape.value === 'waveform' ? audioLayoutOf(props.store, props.recordId) : null));
const waveStale = computed(() => { const w = shape.value === 'waveform' ? Waveform.safeParse(props.value).data : undefined; return !!w && waveIsStale(w, manifestStatOf(props.store, props.recordId)); });

const raw = ref(false);
const draft = ref('');
const error = ref('');
function openRaw() {
  draft.value = props.value === undefined ? '{\n  \n}' : JSON.stringify(props.value, null, 2);
  error.value = ''; raw.value = true;
}
function saveRaw() {
  let parsed: unknown;
  try { parsed = JSON.parse(draft.value); } catch (e) { error.value = `not valid JSON — ${(e as Error).message}`; return; }
  // The same checks the server makes, in the same order: the shape (values.ts),
  // then — for a report — that what it names exists (contract/reports.ts).
  const err = validateValue(props.field as any, parsed)
    ?? (shape.value === 'report' ? reportDefError(parsed, [...props.store.state.fields.values()] as any, [...props.store.state.tables.values()]) : null)
    ?? (shape.value === 'calendar' ? calendarDefError(parsed, [...props.store.state.fields.values()] as any, [...props.store.state.tables.values()]) : null);
  if (err) { error.value = err; return; }
  emit('set', props.field.key, parsed);
  raw.value = false;
}
</script>

<style scoped>
/* The block's box is RecordPanel's (.rp-under); this fills it: a bar, then the body. */
.sf { width: 100%; min-width: 0; display: flex; flex-direction: column; }
.sf-bar {
  display: flex; align-items: center; gap: 8px; padding: 4px 10px; min-height: 30px; box-sizing: border-box;
  border-bottom: 1px solid var(--border-main); font-size: 12px; color: var(--text-secondary);
}
.sf-summary { margin: 0; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sf-summary.empty { color: var(--text-faint); font-weight: 400; font-style: italic; }
.sf-spacer { flex: 1; }
.sf-note { flex: none; color: var(--text-faint); font-size: 11px; white-space: nowrap; cursor: help; }
.sf-toggle { flex: none; background: none; border: none; color: var(--text-muted); cursor: pointer; font: inherit; font-size: 11px; padding: 0; }
.sf-toggle:hover { color: var(--accent); }
.sf-body { padding: 8px 12px; min-width: 0; }
.sf-body.flush { padding: 0; }
.sf-empty { margin: 0; color: var(--text-faint); font-size: 11px; font-style: italic; }
.sf-json { width: 100%; box-sizing: border-box; background: var(--bg-app); border: 1px solid var(--border-main); border-radius: 4px; color: var(--text-primary); font: 12px/1.45 ui-monospace, monospace; padding: 8px; resize: vertical; }
.sf-error { margin: 6px 0 0; color: var(--danger); font-size: 11px; }
.sf-line { display: flex; gap: 6px; margin-top: 6px; }
.sf-btn { background: none; border: 1px solid var(--border-main); color: var(--text-secondary); border-radius: 4px; padding: 2px 10px; cursor: pointer; font: inherit; font-size: 12px; }
.sf-btn.primary { color: var(--accent); border-color: var(--accent); }
.sf-btn.danger:hover { color: var(--danger); border-color: var(--danger); }
</style>
