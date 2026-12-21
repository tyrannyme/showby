// Which layout the page uses: the desk (keyboard first) or the deck (one thumb).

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

/** The widths an HTML file is drawn at, scaled to fit: a phone's and a desk's. */
export const PHONE_PAGE = 390;
export const DESK_PAGE = 1280;

/** An HTML file starts at the width of the screen it is read on, so a phone's text is readable. */
export function startPageWidth(layout: LayoutMode): number {
  return layout === "desk" ? DESK_PAGE : PHONE_PAGE;
}

export const COLUMN_MAX = 400;
export const COLUMN_MIN = 300;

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

/** The grid that gives the smallest file the largest picture; `label` is each row's letter height. */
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

export function stageHeight(width: number, aspect: number, cap: number): number {
  const fit = aspect > 0 && Number.isFinite(aspect) ? width / aspect : (width * 9) / 16;
  return Math.max(0, Math.round(Math.min(fit, cap)));
}

/** Leaves `rest` for the answers. */
export function sidewaysWidth(width: number, height: number, aspect: number, rest: number) {
  const fit = aspect > 0 && Number.isFinite(aspect) ? height * aspect : (height * 16) / 9;
  return Math.max(0, Math.round(Math.min(fit, width - rest)));
}

/** The desk menu's rows are a single line. Keep a few beyond either edge,
 * both ways into the list with Tab, the current ask and the focused button
 * and its neighbours. */
export function menuRows(
  count: number,
  top: number,
  height: number,
  row: number,
  focus: number,
  current = -1,
) {
  const first = Math.max(0, Math.floor(top / row) - 5);
  const end = Math.min(count, Math.ceil((top + height) / row) + 5);
  const rows = new Set<number>();
  if (count) {
    rows.add(0);
    rows.add(count - 1);
  }
  for (let i = first; i < end; i++) rows.add(i);
  if (current >= 0 && current < count) rows.add(current);
  if (focus >= 0) {
    for (let i = Math.max(0, focus - 1); i <= Math.min(count - 1, focus + 1); i++) rows.add(i);
  }
  return [...rows].toSorted((a, b) => a - b);
}
