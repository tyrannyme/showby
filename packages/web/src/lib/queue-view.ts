// The server's QueueView as the queue page draws it.
import type { Ask, QueueView } from "@showby/protocol";

export interface QueueScreen {
  current: Ask | null;
  /** Its position in the window, or -1 when it is shown from outside it. */
  index: number;
  strip: Ask[];
  focus: string | null;
  counts: {
    window: number;
    snoozed: number;
    /** Held back by a paused project or another project's focus. */
    paused: number;
    held: number;
    fyi: number;
    /** Quick asks waiting on the quick page, outside the window. */
    quick: number;
  };
}

/** Once the server confirms an answer, the next ask is already here. Let the server decide what
 * fills an empty window, such as an ask whose snooze has ended. */
export function withoutAnswered(view: QueueView | undefined, id: number): QueueView | undefined {
  if (!view || view.window.length < 2) return undefined;
  if (!view.window.some((ask) => ask.id === id)) return undefined;
  return { ...view, window: view.window.filter((ask) => ask.id !== id) };
}

/** A copy from getAsk may have left the queue or been replaced in the meantime. */
export function eligible(ask: Ask, view: QueueView): boolean {
  return (
    ask.kind === "ask" &&
    ask.state === "open" &&
    ask.replacedBy === undefined &&
    ask.snoozedUntil === undefined &&
    ask.place === "window" &&
    (view.focus === null || ask.project === view.focus) &&
    !view.window.some((item) => item.replaces === ask.id)
  );
}

/**
 * The ask on screen stays while it is in the window; when it leaves, the next
 * in its place takes over. One shown from outside it stays until the person moves on.
 */
/**
 * The view without the asks answered on the page, whose answers are held or on the way: out of
 * the window, and out of the Quick count.
 */
export function withoutGone(view: QueueView, given: readonly { ask: Ask }[]): QueueView {
  if (given.length === 0) return view;
  const gone = new Set(given.map((each) => each.ask.id));
  const left = view.window.some((ask) => gone.has(ask.id));
  const quick = given.filter((each) => each.ask.kind === "quick").length;
  if (!left && quick === 0) return view;
  return {
    ...view,
    window: view.window.filter((ask) => !gone.has(ask.id)),
    quick: Math.max(0, view.quick - quick),
  };
}

export function shapeQueue(
  view: QueueView,
  focusId: number | null,
  lastIndex = 0,
  outside: Ask | null = null,
): QueueScreen {
  const window = view.window;
  let index = focusId === null ? -1 : window.findIndex((ask) => ask.id === focusId);
  let current: Ask | null = index >= 0 ? window[index]! : null;
  if (!current && outside && outside.id === focusId && eligible(outside, view)) {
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
      snoozed: view.snoozed,
      paused: view.paused,
      held: view.held,
      fyi: view.fyi ?? 0,
      quick: view.quick,
    },
  };
}

/** "Answered #131" waits while #131 is on screen, to arrive with the next ask in the same frame. */
export function noticeShows(
  notice: { after?: number } | null,
  onScreen: number | null | undefined,
): boolean {
  if (!notice) return false;
  return notice.after === undefined || notice.after !== onScreen;
}

/**
 * The line saying what was answered is there only while the answer is held, to offer Undo: once
 * it is sent the line goes. A put-back line stays, since it offers Bring back.
 */
export function answerLineGone(
  notice: { undo?: number; back?: number } | null,
  held: ReadonlySet<number>,
): boolean {
  if (!notice || notice.undo === undefined || notice.back !== undefined) return false;
  return !held.has(notice.undo);
}

export function replacedWords(oldId: number, newId: number, answering: boolean): string {
  return answering
    ? `Your answer to #${oldId} was not sent: its agent had just sent a new version. This is it, #${newId}.`
    : `The agent sent a new version of #${oldId}. This is it, #${newId}.`;
}

/** Wraps round the window. */
export function moveFocus(window: Ask[], index: number, by: number): number | null {
  if (window.length === 0) return null;
  const from = index < 0 ? (by > 0 ? -1 : 0) : index;
  const next = (((from + by) % window.length) + window.length) % window.length;
  return next === index ? null : window[next]!.id;
}

export type Layout = "side" | "flip";

/** "clip,clip,clip", for remembering a layout per shape. */
export function askShape(ask: Pick<Ask, "files">): string {
  return ask.files.map((file) => file.kind).join(",");
}

export function layoutFor(
  ask: Pick<Ask, "files">,
  remembered: Record<string, Layout | undefined>,
): Layout {
  return remembered[askShape(ask)] ?? "flip";
}

export function hasClock(kind: string): boolean {
  return kind === "clip" || kind === "sound";
}

/** Nothing in it to play or seek. A plugin's own kind may join the transport, so it is not one. */
export function isStill(kind: string): boolean {
  return !hasClock(kind) && !kind.includes("/");
}

export function shouldReportDuration(recorded: number | undefined, real: number): boolean {
  if (!Number.isFinite(real) || real <= 0) return false;
  return recorded === undefined || Math.abs(recorded - real) > 0.1;
}
