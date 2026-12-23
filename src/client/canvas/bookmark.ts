/**
 * BOOKMARKS — a satin ribbon out of a card's LEFT edge, one per matching bookmark rule
 * (contract/colorRules.ts `paint: 'bookmark'`; Dec 22, 2026).
 *
 * It must still be seen zoomed far out, so it gives back part of what the zoom takes
 * away: at scale s it is drawn (1/s)^BOOKMARK_GROW times its size, up to BOOKMARK_MAX.
 * Growth 0 would shrink with the card, 1 would keep one size on screen. At 100% and
 * closer it is simply its own size.
 *
 * It is anchored to the card's edge and grown by `transform` alone, from one variable on
 * the world layer (`--bk`, CanvasView.vue): the card's box, its arrows, stacks and fit
 * never hear about it. The numbers were tuned by the owner in a live page.
 */

/** How far it sticks out, and how wide the ribbon is, at 100%. */
export const BOOKMARK_OUT = 26;
export const BOOKMARK_W = 16;
/** Between two of them, and from the card's top corner to the first. */
export const BOOKMARK_GAP = 3;
export const BOOKMARK_INSET = 7;
export const BOOKMARK_GROW = 0.6;
export const BOOKMARK_MAX = 4;
/** Narrower than this on screen (CSS px), the woven edge lines are noise: they are not drawn. */
export const BOOKMARK_FINE_PX = 9;

/** How many times its own size a bookmark is drawn, in canvas units, at this canvas zoom. */
export const bookmarkGrowth = (zoom: number): number =>
  Math.max(1, Math.min(BOOKMARK_MAX, Math.pow(1 / (zoom || 1), BOOKMARK_GROW)));

/** Is the ribbon wide enough on screen for its woven edges? */
export const bookmarkFine = (zoom: number, uiScale = 1): boolean =>
  BOOKMARK_W * zoom * bookmarkGrowth(zoom) * (uiScale || 1) >= BOOKMARK_FINE_PX;
