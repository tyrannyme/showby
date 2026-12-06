// Shapes the server's QueueView into what the queue page draws: the ask on
// screen, the strip of the rest of the window, and the counts (Q4).
import type { Ask, QueueView } from "@showby/protocol";
import { rough } from "./format.ts";

export interface QueueScreen {
  /** The ask on screen, or null when the window is empty. */
  current: Ask | null;
  /** Its position in the window, or -1 when it is shown from outside it. */
  index: number;
  strip: Ask[];
  /** The project whose asks alone enter the window, or null. */
  focus: string | null;
  counts: {
    window: number;
    waiting: number;
    snoozed: number;
    /** Held back by a paused project or another project's focus. */
    paused: number;
    held: number;
    /** Fyis the person has not seen yet (F3). */
    fyi: number;
    /** A rough time for what waits behind the window. */
    waitingTime: string;
  };
}

/**
 * Which ask to show. The one the person was looking at stays on screen while
 * it is in the window; when it leaves (answered, put back), the next one in its
 * place takes over. An ask shown from outside the window (a replacement, R7)
 * stays until the person moves on.
 */
export function shapeQueue(
  view: QueueView,
  focusId: number | null,
  lastIndex = 0,
  outside: Ask | null = null,
): QueueScreen {
  const window = view.window;
  let index = focusId === null ? -1 : window.findIndex((ask) => ask.id === focusId);
  let current: Ask | null = index >= 0 ? window[index]! : null;
  // An ask from outside the window never shows one that pause or focus keeps back (J4, J5).
  const allowed =
    !!outside &&
    outside.place !== "paused" &&
    (view.focus === null || outside.project === view.focus);
  if (!current && outside && allowed && outside.id === focusId) {
    current = outside;
    index = -1;
  } else if (!current && window.length > 0) {
    index = Math.min(Math.max(lastIndex, 0), window.length - 1);
    current = window[index]!;
  }
  return {
    current,
    index,
    strip: window,
    focus: view.focus,
    counts: {
      window: window.length,
      waiting: view.waiting.count,
      snoozed: view.snoozed,
      paused: view.paused,
      held: view.held,
      fyi: view.fyi ?? 0,
      waitingTime: rough(view.waiting.price),
    },
  };
}

/**
 * Whether the line saying what just happened shows now. "Answered #131"
 * belongs to the ask that follows: it waits while #131 is still on screen, and
 * arrives with the next ask in the same frame. A line about no answer (an
 * error, a replacement) shows at once.
 */
export function noticeShows(
  notice: { after?: number } | null,
  onScreen: number | null | undefined,
): boolean {
  if (!notice) return false;
  return notice.after === undefined || notice.after !== onScreen;
}

/** What the line says when the ask on screen gives way to a new version of it (R7). */
export function replacedWords(oldId: number, newId: number, answering: boolean): string {
  return answering
    ? `Your answer to #${oldId} was not sent: its agent had just sent a new version. This is it, #${newId}.`
    : `The agent sent a new version of #${oldId}. This is it, #${newId}.`;
}

/** The id to move to with the previous/next keys, wrapping round the window. */
export function moveFocus(window: Ask[], index: number, by: number): number | null {
  if (window.length === 0) return null;
  const from = index < 0 ? (by > 0 ? -1 : 0) : index;
  const next = (((from + by) % window.length) + window.length) % window.length;
  return window[next]!.id;
}

export type Layout = "side" | "flip";

/** The shape of an ask, for remembering a layout per shape: "clip,clip,clip". */
export function askShape(ask: Pick<Ask, "files">): string {
  return ask.files.map((file) => file.kind).join(",");
}

/** One file at a time unless the person chose otherwise for this shape. */
export function layoutFor(
  ask: Pick<Ask, "files">,
  remembered: Record<string, Layout | undefined>,
): Layout {
  return remembered[askShape(ask)] ?? "flip";
}

/** The kinds the transport can drive. */
export function hasClock(kind: string): boolean {
  return kind === "clip" || kind === "sound";
}

/**
 * Whether the page should report a length: when it differs from what the ask
 * recorded by more than a tenth of a second, or the ask had none.
 */
export function shouldReportDuration(recorded: number | undefined, real: number): boolean {
  if (!Number.isFinite(real) || real <= 0) return false;
  return recorded === undefined || Math.abs(recorded - real) > 0.1;
}
