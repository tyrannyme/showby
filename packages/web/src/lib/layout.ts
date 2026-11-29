// Which layout the page uses: the desk (keyboard first, keys shown as keys) or
// the deck (one thumb: the take on top, every answer a big row under it, M1).
// Pure, so the rule is tested without a browser.

export type LayoutMode = "desk" | "deck" | "deck-landscape";

export interface ScreenFacts {
  /** The layout viewport, in CSS pixels. */
  width: number;
  height: number;
  /** The primary pointer is a finger (`pointer: coarse`). */
  coarse: boolean;
}

/** Below this width the desk has no room, whatever the pointer. */
export const DECK_WIDTH = 768;
/** A touch screen whose short side is below this is a phone. */
export const PHONE_SIDE = 600;
/** The deck lays out sideways from this width, when wider than tall. */
const SIDEWAYS_WIDTH = 568;

/**
 * The deck for any narrow window, and for a touch screen whose short side is a
 * phone's, in either orientation. A tablet keeps the desk, without key caps.
 */
export function layoutMode({ width, height, coarse }: ScreenFacts): LayoutMode {
  const phone = coarse && Math.min(width, height) < PHONE_SIDE;
  if (width >= DECK_WIDTH && !phone) return "desk";
  return width > height && width >= SIDEWAYS_WIDTH ? "deck-landscape" : "deck";
}

/** The height the stage gives a take of this shape at this width, capped. */
export function stageHeight(width: number, aspect: number, cap: number): number {
  const fit = aspect > 0 && Number.isFinite(aspect) ? width / aspect : (width * 9) / 16;
  return Math.max(0, Math.round(Math.min(fit, cap)));
}

/** The width of a take that fills `height`, leaving `rest` for the answers. */
export function sidewaysWidth(width: number, height: number, aspect: number, rest: number) {
  const fit = aspect > 0 && Number.isFinite(aspect) ? height * aspect : (height * 16) / 9;
  return Math.max(0, Math.round(Math.min(fit, width - rest)));
}
