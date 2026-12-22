<!--
  A waveform, DRAWN (contract/waveform.ts): a lane a channel, every lane on the same
  dB scale, so a 5.1 looks like a 5.1 — L/R full, C punchy, LFE sparse, surrounds
  low — and a track that stops early visibly stops. Each column is two mirrored bars:
  the PEAK behind (dim), the RMS in front (bright).

  Lanes are named and grouped by the record's AUDIO LAYOUT when it counts the same
  channels (`layout`), else numbered in the file's own groups. All the arithmetic is
  the contract's; this is the paint.

  `mini` is the canvas card's: lanes 12px tall in a box that is a whole number of
  card rows (cardLayout.ts `waveCardRows`), so the card's height arithmetic counts
  it. Without `mini` it is the tray's: taller lanes, air between tracks, and a foot
  with the length, the scale, and "copy as text".
-->
<template>
  <div v-if="wave" class="wv" :class="{ mini }" :style="mini ? { height: boxPx + 'px' } : undefined">
    <div v-for="(lane, i) in shown" :key="i" class="wv-lane" :class="{ first: lane.first && i > 0, silent: lane.facts.silent, early: lane.facts.early }" :title="titleOf(lane)">
      <span class="wv-label">{{ lane.label }}</span>
      <svg class="wv-svg" :viewBox="`0 0 ${wave.columns} ${WAVE_VIEW_H}`" preserveAspectRatio="none" aria-hidden="true">
        <path class="wv-peak" :d="lane.peakPath" /><path class="wv-rms" :d="lane.rmsPath" />
      </svg>
    </div>
    <div v-if="hidden" class="wv-more">+{{ hidden }} more channel{{ hidden === 1 ? '' : 's' }}</div>
    <div v-if="!mini" class="wv-foot">
      <span class="wv-label" />
      <span class="wv-ends"><span>0:00</span><span>{{ duration }}</span></span>
    </div>
    <div v-if="!mini" class="wv-legend">
      <span><i class="k rms" />RMS</span><span><i class="k peak" />peak</span>
      <span>{{ wave.floor }} to 0 dBFS, one scale for every channel</span>
      <span class="wv-spacer" />
      <button class="wv-copy" title="Copy this waveform as lines of text (block characters) — for a report or an email" @click.stop="copyText">copy as text</button>
    </div>
    <p v-if="!mini && stale" class="wv-stale">The file has changed since this was drawn (its size or date differs from the record's) — run it again.</p>
  </div>
  <span v-else-if="!mini" class="wv-bad">not a waveform</span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { Waveform, WAVE_VIEW_H, waveDuration, waveLanes, wavePath, waveText, type WaveLane } from '../../contract/waveform';
import { CARD_ROW_H, CARD_WAVE_LANES, waveCardRows } from '../canvas/cardLayout';
import { notice } from '../desktop';

const props = withDefaults(defineProps<{
  value: unknown;
  /** The record's audio layout: names and groups the lanes when it counts the same channels. */
  layout?: { tracks: Array<{ channels: string[] }> } | null;
  mini?: boolean;
  /** The file no longer measures what it did when this was drawn (`waveIsStale`). */
  stale?: boolean;
}>(), { layout: null, mini: false, stale: false });

const wave = computed(() => Waveform.safeParse(props.value).data ?? null);
const lanes = computed(() => (wave.value ? waveLanes(wave.value, props.layout) : []));
const shown = computed(() => (props.mini ? lanes.value.slice(0, CARD_WAVE_LANES) : lanes.value).map((l) => ({ ...l, peakPath: wavePath(l.peak), rmsPath: wavePath(l.rms) })));
const hidden = computed(() => lanes.value.length - shown.value.length);
const boxPx = computed(() => waveCardRows(lanes.value.length) * CARD_ROW_H);
const duration = computed(() => (wave.value ? waveDuration(wave.value.seconds) : ''));

function titleOf(lane: WaveLane): string {
  if (lane.facts.silent) return `${lane.label} · silent: nothing above ${wave.value!.floor} dBFS`;
  if (lane.facts.early) return `${lane.label} · ends early, around ${waveDuration((lane.facts.until / wave.value!.columns) * wave.value!.seconds)} of ${duration.value}`;
  return lane.label;
}

async function copyText() {
  if (!wave.value) return;
  try { await navigator.clipboard.writeText(waveText(wave.value, props.layout)); notice('Waveform copied as text'); }
  catch { notice('The waveform could not be copied — this window may not write to the clipboard', 'warn'); }
}
</script>

<style scoped>
.wv { display: flex; flex-direction: column; min-width: 0; font-size: 11px; }
.wv-lane { display: flex; align-items: center; gap: 8px; height: 20px; margin-top: 2px; }
.wv-lane.first { margin-top: 8px; }
.wv-label { flex: none; width: 34px; color: var(--text-secondary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; overflow: hidden; text-overflow: clip; white-space: nowrap; }
.wv-lane.silent .wv-label { color: var(--text-faint); }
.wv-lane.early .wv-label { color: var(--warning); }
.wv-svg { flex: 1; min-width: 0; height: 100%; display: block; background: var(--bg-well); border-radius: 2px; }
.wv-peak { fill: var(--text-faint); opacity: 0.75; }
.wv-rms { fill: var(--text-primary); opacity: 0.9; }
.wv-more { color: var(--text-faint); font-style: italic; padding-left: 42px; }
.wv-foot { display: flex; gap: 8px; margin-top: 4px; }
.wv-ends { flex: 1; display: flex; justify-content: space-between; color: var(--text-muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; }
.wv-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; margin-top: 6px; padding-left: 42px; color: var(--text-muted); }
.wv-legend .k { display: inline-block; width: 9px; height: 9px; margin-right: 5px; vertical-align: -1px; }
.wv-legend .k.rms { background: var(--text-primary); opacity: 0.9; }
.wv-legend .k.peak { background: var(--text-faint); opacity: 0.75; }
.wv-spacer { flex: 1; }
.wv-copy { background: none; border: none; color: var(--text-muted); cursor: pointer; font: inherit; font-size: 11px; padding: 0; }
.wv-copy:hover { color: var(--accent); }
.wv-stale { margin: 8px 0 0; padding-left: 42px; color: var(--warning); font-size: 11px; }
.wv-bad { color: var(--text-faint); font-style: italic; font-size: 11px; }

/* On a card: lanes 12px, edge to edge, in a box of whole card rows (its height is set inline). */
.wv.mini { font-size: 9px; overflow: hidden; }
.wv.mini .wv-lane { height: 12px; margin-top: 0; gap: 5px; box-sizing: border-box; padding: 1px 0; }
.wv.mini .wv-lane.first { margin-top: 0; border-top: 1px solid var(--border-main); }
.wv.mini .wv-label { width: 22px; font-size: 9px; color: var(--text-muted); }
.wv.mini .wv-svg { border-radius: 1px; }
.wv.mini .wv-more { height: 18px; line-height: 18px; padding-left: 27px; font-size: 10px; }
</style>
