<!--
  A card's BOOKMARKS (canvas/bookmark.ts): satin ribbons out of its left edge, one per
  bookmark rule that matched, in rule order from the top. More than the edge has room
  for overlap like a held hand, the first on top.

  Painted with no blur filter — the shadow is three offset copies, the satin two
  gradients of light and shade over the rule's flat tint — because a board has hundreds
  of these and the desktop client is WebKit. The gradients are defined ONCE, by
  BookmarkDefs.vue on the canvas.
-->
<template>
  <span v-for="(b, i) in marks" :key="b.ruleId" class="bookmark" :class="`tint-${b.tint}`" :data-rule="b.ruleId"
        :title="b.label || `${b.tint} bookmark`"
        :style="{ '--i': i, '--gaps': Math.max(1, marks.length - 1), zIndex: marks.length - i }">
    <svg :viewBox="`0 0 ${L} ${W}`" aria-hidden="true">
      <path class="bm-shade" :d="RIBBON" opacity="0.13" transform="translate(-0.3 1.1)" />
      <path class="bm-shade" :d="RIBBON" opacity="0.085" transform="translate(-0.3 2)" />
      <path class="bm-shade" :d="RIBBON" opacity="0.055" transform="translate(-0.3 3.1)" />
      <path class="bm-face" :d="RIBBON" />
      <path :d="RIBBON" fill="url(#bookmark-sheen)" />
      <path :d="RIBBON" fill="url(#bookmark-round)" />
      <path class="bm-weave light" :d="weave(W * 0.15)" />
      <path class="bm-weave dark" :d="weave(W * 0.85)" />
      <path class="bm-edge" :d="RIBBON" />
    </svg>
  </span>
</template>

<script setup lang="ts">
import type { Painted } from '../../contract/colorRules';
import { BOOKMARK_OUT as L, BOOKMARK_W as W } from '../canvas/bookmark';

defineProps<{ marks: readonly Painted[] }>();

/** The ribbon: its right end is the card's edge, its left a swallowtail, with a slight wave between. */
const N = Math.min(W * 0.42, L * 0.34);
const RIBBON = `M${L} 0C${L * 0.7} -0.9 ${L * 0.35} 1.3 0 0.5L${N} ${W / 2 + 0.4}L0 ${W + 0.5}C${L * 0.35} ${W + 1.3} ${L * 0.7} ${W - 0.9} ${L} ${W}Z`;
/** A woven line along it, following the wave. */
const weave = (y: number) => `M${L} ${y}C${L * 0.7} ${y - 0.9} ${L * 0.35} ${y + 1.3} ${(N * 0.95 + 1) * 0.45} ${y + 0.5}`;
</script>

<style scoped>
/* --bk is the growth (CanvasView's world layer); --bm-*, --bm-span come from RecordCard. */
.bookmark {
  --bm-step: max(calc(4px * var(--bk, 1)), min(calc((var(--bm-w) + var(--bm-gap)) * var(--bk, 1)), calc((var(--bm-span) - var(--bm-w) * var(--bk, 1)) / var(--gaps))));
  position: absolute; top: var(--bm-inset); right: 100%; width: var(--bm-out); height: var(--bm-w);
  transform-origin: 100% 0; transform: translateY(calc(var(--i) * var(--bm-step))) scale(var(--bk, 1));
}
.bookmark svg { display: block; width: 100%; height: 100%; overflow: visible; }
.bm-face { fill: var(--tint); }
.bm-shade { fill: var(--bookmark-shade); }
.bm-edge { fill: none; stroke: var(--bookmark-shade); stroke-opacity: 0.42; stroke-width: 0.8; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
.bm-weave { fill: none; stroke-width: 0.55; }
.bm-weave.light { stroke: var(--bookmark-light); stroke-opacity: 0.38; }
.bm-weave.dark { stroke: var(--bookmark-shade); stroke-opacity: 0.3; }
.canvas-world.bm-plain .bm-weave { display: none; }
</style>
