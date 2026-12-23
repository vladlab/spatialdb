<!-- The satin of every bookmark on the canvas (CardBookmarks.vue), defined once: the SHEEN
     along the ribbon — darkest at the right, where it goes behind the card — and the
     ROUNDING across it. Light and shade over the tint, at the owner's 60% depth. -->
<template>
  <svg class="bookmark-defs" width="0" height="0" aria-hidden="true"><defs>
    <linearGradient id="bookmark-sheen">
      <stop class="shade" offset="0" stop-opacity="0.2" /><stop class="light" offset="0.2" stop-opacity="0.07" />
      <stop class="light" offset="0.34" stop-opacity="0.3" /><stop class="light" offset="0.5" stop-opacity="0.04" />
      <stop class="shade" offset="0.68" stop-opacity="0.07" /><stop class="shade" offset="1" stop-opacity="0.36" />
    </linearGradient>
    <linearGradient id="bookmark-round" x2="0" y2="1">
      <stop class="light" offset="0" stop-opacity="0.18" /><stop class="light" offset="0.35" stop-opacity="0" />
      <stop class="shade" offset="0.6" stop-opacity="0" /><stop class="shade" offset="1" stop-opacity="0.2" />
    </linearGradient>
  </defs></svg>
</template>

<style scoped>
.bookmark-defs { position: absolute; pointer-events: none; }
.light { stop-color: var(--bookmark-light); }
.shade { stop-color: var(--bookmark-shade); }
</style>
