// A long ask's answer column: each choice is one short row, and one choice is open,
// unfolded in place to its picture and its whole description.

interface Shape {
  choices: readonly { file?: number }[];
  files: readonly unknown[];
}

/** The file that is this choice's own picture: none when every choice shares one file. */
export function ownFile(ask: Shape, choice: number): number | undefined {
  return ask.files.length > 1 ? ask.choices[choice]?.file : undefined;
}

/** The open choice once `file` is on the stage: the choice it belongs to, else the same one. */
export function openFor(ask: Shape, file: number, open: number): number {
  const index = ask.choices.findIndex((_, choice) => ownFile(ask, choice) === file);
  return index >= 0 ? index : open;
}

/** The open choice after ↑ or ↓, stopping at the first and the last. */
export function moveOpen(open: number, by: number, count: number): number {
  return Math.max(0, Math.min(count - 1, open + by));
}

/** Whether the column unfolds, with what every choice in full needed and at what width. */
export interface Fit {
  unfold: boolean;
  needed: number;
  width: number;
}

export const FULL: Fit = { unfold: false, needed: 0, width: 0 };

/**
 * The next fit, from the box the choices are drawn in (its scroll height, its height and its
 * width). Choices with descriptions unfold when drawn in full they overflow the box, and go
 * back to full once the box holds what they needed. A new width wraps the words anew, so it
 * measures again from full. The same fit comes back when nothing changes.
 */
export function nextFit(
  fit: Fit,
  box: { scroll: number; client: number; width: number },
  described: boolean,
): Fit {
  if (!described) return fit.unfold ? { ...FULL, width: box.width } : fit;
  if (fit.unfold && box.width === fit.width && box.client < fit.needed) return fit;
  if (fit.unfold) return { ...FULL, width: box.width };
  if (box.scroll > box.client + 1) return { unfold: true, needed: box.scroll, width: box.width };
  return fit.width === box.width ? fit : { ...fit, width: box.width };
}

/**
 * What `nextFit` reads from the box. Its width is the box's own, set by what holds it: the width
 * inside it loses a scrollbar's width exactly when the full choices overflow, so measuring that
 * would unfold, find a new width, go back to full and overflow again, forever.
 */
export function measure(element: {
  scrollHeight: number;
  clientHeight: number;
  offsetWidth: number;
}): { scroll: number; client: number; width: number } {
  return { scroll: element.scrollHeight, client: element.clientHeight, width: element.offsetWidth };
}

/** How long a press on a row is ignored after a row opened, while the rows below still move. */
export const SETTLE_MS = 500;

/** Whether a press may answer: not while rows move after an open, so a second click lands on nothing. */
export function settled(openedAt: number, now: number): boolean {
  return now - openedAt >= SETTLE_MS;
}
