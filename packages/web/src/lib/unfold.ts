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

/** The choice whose own picture this file is, if any. */
export function choiceOf(ask: Shape, file: number): number | undefined {
  const index = ask.choices.findIndex((_, choice) => ownFile(ask, choice) === file);
  return index >= 0 ? index : undefined;
}

/**
 * Whether the files are the choices: every file is one choice's own picture. Then a phone needs
 * no file switcher, since each choice's thumbnail shows its file.
 */
export function filesAreChoices(ask: Shape): boolean {
  return ask.files.length > 1 && ask.files.every((_, file) => choiceOf(ask, file) !== undefined);
}

/**
 * What a tap on a choice's thumbnail does on a phone: shows its file on the stage and opens that
 * choice. It never picks or answers.
 */
export function thumbTap(ask: Shape, choice: number): { show: number; open: number } | undefined {
  const file = ownFile(ask, choice);
  return file === undefined ? undefined : { show: file, open: choice };
}

/** The open choice once `file` is on the stage: the choice it belongs to, else the same one. */
export function openFor(ask: Shape, file: number, open: number): number {
  return choiceOf(ask, file) ?? open;
}

/** The open choice after ↑ or ↓, stopping at the first and the last. */
export function moveOpen(open: number, by: number, count: number): number {
  return Math.max(0, Math.min(count - 1, open + by));
}

/**
 * Whether the column unfolds, with what every choice in full needed and at what width, and how
 * often it went back to full in this room (the ask and the window's size).
 */
export interface Fit {
  unfold: boolean;
  needed: number;
  width: number;
  room: string;
  backs: number;
}

export const FULL: Fit = { unfold: false, needed: 0, width: 0, room: "", backs: 0 };

/** How often the column may go back to full in one room before it stays unfolded. */
export const MOST_BACKS = 2;

/**
 * The next fit, from the box the choices are drawn in (its scroll height, its height and its
 * width) and the room it is in. Choices with descriptions unfold when drawn in full they overflow
 * the box, and go back to full once the box holds what they needed. A new width wraps the words
 * anew, so it measures again from full. The same fit comes back when nothing changes. Should a
 * measurement still flip between the two, the column goes back to full at most `MOST_BACKS`
 * times in one room and then stays unfolded until the ask or the window's size changes.
 */
export function nextFit(
  fit: Fit,
  box: { scroll: number; client: number; width: number; room?: string },
  described: boolean,
): Fit {
  const room = box.room ?? fit.room;
  if (room !== fit.room) fit = { ...fit, room, backs: 0 };
  if (!described) return fit.unfold ? { ...FULL, width: box.width, room } : fit;
  if (fit.unfold && box.width === fit.width && box.client < fit.needed) return fit;
  if (fit.unfold && fit.backs >= MOST_BACKS) return fit;
  if (fit.unfold) return { ...FULL, width: box.width, room, backs: fit.backs + 1 };
  if (box.scroll > box.client + 1)
    return { ...fit, unfold: true, needed: box.scroll, width: box.width };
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
