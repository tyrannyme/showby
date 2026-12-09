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

/** The desk's column at its widest and narrowest, in CSS pixels. */
export const COLUMN_MAX = 400;
export const COLUMN_MIN = 300;

/**
 * The width of the desk's column: 400 px on a wide window, narrowing with the
 * window to 300 px, so between 768 and about 1400 px the take keeps at least
 * seven tenths of the width instead of being starved by a fixed column.
 */
export function deskColumn(width: number): number {
  return Math.round(Math.min(COLUMN_MAX, Math.max(COLUMN_MIN, width * 0.28)));
}

/** The desk rail's width (rail.tsx): icons, or icons and names from 1536 px (Tailwind's 2xl). */
export function deskRail(width: number): number {
  return width >= 1536 ? 208 : 64;
}

export interface PaneGrid {
  /** Columns in the grid; the last row may hold fewer panes, centred. */
  cols: number;
  rows: number;
}

/**
 * How several files sit side by side in a stage of this size (R2): in one row,
 * or wrapped into more (never more rows than columns), whichever gives every
 * file the largest picture, judged by the smallest of them, since each option
 * must be judged at a useful size. Two files always sit side by side. Three
 * 16:9 clips go two over one in a 1000 x 800 stage, three across in a very
 * wide one, and three tall pictures go three across almost anywhere. `label`
 * is the height each row gives its letter; `gap` the space between panes.
 */
export function paneGrid(
  room: { width: number; height: number },
  aspects: readonly number[],
  { gap = 10, label = 26 }: { gap?: number; label?: number } = {},
): PaneGrid {
  const n = aspects.length;
  if (n <= 1) return { cols: 1, rows: 1 };
  let best: PaneGrid & { score: number } = { cols: n, rows: 1, score: -1 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    // Side by side first: never more rows than columns, and never a whole empty row.
    if (rows > cols || (rows - 1) * cols >= n) continue;
    const cellWidth = (room.width - gap * (cols - 1)) / cols;
    const cellHeight = (room.height - gap * (rows - 1)) / rows - label;
    if (cellWidth <= 0 || cellHeight <= 0) continue;
    const smallest = Math.min(
      ...aspects.map((raw) => {
        const aspect = raw > 0 && Number.isFinite(raw) ? raw : 16 / 9;
        const width = Math.min(cellWidth, cellHeight * aspect);
        return (width * width) / aspect;
      }),
    );
    // Within 2 %, fewer rows wins: side by side is easier to compare.
    if (smallest > best.score * 1.02 || (smallest >= best.score * 0.98 && rows < best.rows)) {
      best = { cols, rows, score: smallest };
    }
  }
  return { cols: best.cols, rows: best.rows };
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
