/**
 * SEMANTIC ZOOM — what a card shows depends on how big it is ON SCREEN (Dec 22, 2026).
 *
 * Two levels, and one rule:
 *
 *   near   the card as it always was
 *   far    the table strip, and the record's NAME as large as the card's box holds
 *          (left-aligned, from the top of the box)
 *
 * A card goes far when its rows would be too small to read: row text is CARD_TEXT_PX
 * in canvas units, so on screen it is that × the canvas zoom × the UI scale, and under
 * ZOOM_MIN_TEXT_PX nobody is reading it. The threshold is a fact about legibility, not
 * a zoom number someone picked, and it follows the UI size setting by itself.
 *
 * It comes back a little ABOVE where it went (ZOOM_HYSTERESIS), so resting on the
 * threshold does not flicker.
 *
 * NOTHING MOVES. The card's box is the one cardLayout.ts computes for the near card,
 * at every zoom: arrows, stacks, selection and fit never hear about this. Only what is
 * painted inside the box changes, by opacity (RecordCard.vue). The far title is sized
 * ONCE per card, in canvas units, by arithmetic (`farTitle`) — zooming re-measures
 * nothing, and one class on the world layer (CanvasView.vue) is the whole switch.
 *
 * Per canvas, on unless switched off (contract/canvasConfig.ts `semanticZoom`).
 * The numbers were tuned by the owner in a live page before any of this was built.
 */
import { CARD_BORDER, CARD_HEAD_H, CARD_TEXT_PX, CARD_TITLE_PX, TITLE_CHROME, wrapTitle } from './cardLayout.js';

/** Row text smaller than this on screen (CSS px) is not read: the card shows its name instead. */
export const ZOOM_MIN_TEXT_PX = 6.5;
/** The full card comes back this far above the zoom where it went away. */
export const ZOOM_HYSTERESIS = 0.1;
/** The crossfade, in ms. RecordCard's CSS reads it as `--zoom-fade` (set on the world layer). */
export const ZOOM_FADE_MS = 140;

/** The canvas zoom under which cards go far, at this UI scale. */
export const farBelow = (uiScale = 1): number => ZOOM_MIN_TEXT_PX / (CARD_TEXT_PX * (uiScale || 1));

/** Is the canvas far now, given whether it was? (The hysteresis is why it needs to know.) */
export function nextFar(far: boolean, zoom: number, uiScale = 1): boolean {
  const t = farBelow(uiScale);
  return far ? zoom < t * (1 + ZOOM_HYSTERESIS) : zoom < t;
}

/* ── THE FAR TITLE ─────────────────────────────────────────────────────────── */

/** The far face's padding inside the card, under the strip. */
export const FAR_PAD_X = 8;
export const FAR_PAD_Y = 6;
/** The row the compare verdict's mark takes above the name, on a card that has one. */
export const FAR_MARK_H = 22;
/** The name is never drawn smaller than the near title, nor larger than this. */
export const FAR_MAX_PX = 48;
const FAR_LINE = 1.14;   // line height, as a multiple of the font size
const FAR_SLACK = 0.96;  // text is measured at the title's size and scaled: keep a little room for rounding

export interface FarTitle { lines: string[]; px: number; lineH: number }
type Measure = (text: string, px: number, weight?: '' | 'bold') => number;

/**
 * The name as the far face draws it: the LARGEST size at which its lines (broken by
 * `wrapTitle`, the same breaks a near title gets — at spaces and after _ - . /) fit
 * the card's box under the strip. `cardW` × `cardH` is the card as cardLayout computes
 * it; `mark` keeps a row free for the verdict mark.
 *
 * A box too small for even the near title's size (a folded card) gets that size and
 * as many lines as fit, the last ending in "…".
 */
export function farTitle(title: string, cardW: number, cardH: number, measure: Measure, mark = false): FarTitle {
  const boxW = Math.max(20, (cardW - CARD_BORDER - 2 * FAR_PAD_X) * FAR_SLACK);
  const boxH = Math.max(0, cardH - CARD_BORDER - CARD_HEAD_H - 2 * FAR_PAD_Y - (mark ? FAR_MARK_H : 0));
  // Width scales with the font size, so "wrap at `px` in boxW" is "wrap at the title's size in boxW × 13/px".
  const at = (px: number) => wrapTitle(title, (boxW * CARD_TITLE_PX) / px + TITLE_CHROME, measure);
  const lineH = (px: number) => Math.round(px * FAR_LINE);
  const fits = (px: number) => at(px).length * lineH(px) <= boxH;
  let lo = CARD_TITLE_PX, hi = FAR_MAX_PX;
  if (!fits(lo)) {
    const all = at(lo), keep = Math.max(1, Math.floor(boxH / lineH(lo)));
    const lines = all.length > keep ? [...all.slice(0, keep - 1), all[keep - 1].replace(/.?$/, '…')] : all;
    return { lines, px: lo, lineH: lineH(lo) };
  }
  while (lo < hi) {                       // the largest whole px that fits
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid; else hi = mid - 1;
  }
  return { lines: at(lo), px: lo, lineH: lineH(lo) };
}
