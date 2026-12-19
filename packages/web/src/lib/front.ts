// What the queue page does when the ask in front changes, and what it says about it.
import { type Ask, waitsOn } from "@showby/protocol";
import type { KeyAction } from "./keys.ts";

/** Long enough for keys already on their way to land on nothing. */
export const QUIET_MS = 500;

/**
 * The ask the page last left on purpose: the person answered it or moved off
 * it, or the page brought up its new version.
 */
export type Cause =
  | { from: number; by: "answer" | "page" }
  | { from: number; by: "person"; to: number }
  | null;

/** Bringing an ask back can leave it queued behind a full window. */
export function requestedMove(
  window: readonly Pick<Ask, "id">[],
  from: number | undefined,
  to: number,
) {
  const index = window.findIndex((ask) => ask.id === to);
  if (index < 0 || from === to) return null;
  return { index, cause: from === undefined ? null : { from, to, by: "person" as const } };
}

export interface FrontChange {
  from: number | null;
  to: number | null;
  cause: Cause;
  /** The line of the ask that left had focus. */
  typing: boolean;
}

export interface AfterChange {
  /** The next ask's line takes the focus, so typing goes on as typing. */
  keepLine: boolean;
  /** For QUIET_MS the keys that answer do nothing: they were meant for the ask that left. */
  quiet: boolean;
  /** Look at the ask that left and say what happened to it. */
  explain: boolean;
}

/** Null when nothing left, or the person made it leave. */
export function afterChange(change: FrontChange): AfterChange | null {
  const { from, to, cause } = change;
  if (from === null || from === to) return null;
  if (cause?.from === from && (cause.by === "answer" || (cause.by === "person" && cause.to === to)))
    return null;
  return {
    keepLine: change.typing && to !== null,
    quiet: true,
    explain: cause?.from !== from || cause.by !== "page",
  };
}

/** The keys that give an answer, as against those that look, play or move. */
export function answers(action: KeyAction): boolean {
  const { type } = action;
  return type === "choice" || type === "none" || type === "notNow" || type === "submitText";
}

/** What happened to an ask that left the front without the person; null when its new version says it. */
export function goneWords(
  ask: Pick<Ask, "id" | "state" | "place" | "waitsOnFriend" | "shares">,
): string | null {
  const id = `#${ask.id}`;
  if (ask.state === "superseded") return null;
  if (ask.state === "withdrawn") return `${id} was withdrawn.`;
  if (ask.state === "answered") return `${id} was answered elsewhere.`;
  if (ask.state !== "open") return `${id} left the queue.`;
  const friends = waitsOn(ask);
  if (ask.place === "snoozed" && friends.length > 0)
    return `${id} waits on ${friends.join(", ")}, and comes back with the first view.`;
  if (ask.place === "snoozed") return `${id} was put back elsewhere.`;
  if (ask.place === "paused") return `${id} is held back by a pause or a focus.`;
  if (ask.place === "queued") return `${id} went back to the queue.`;
  return null;
}

/** An answer that failed: whether it is worth pressing again, or why it no longer can be. */
export function notSentWords(
  id: number,
  reason: string,
  now?: Pick<Ask, "id" | "state" | "place">,
): string {
  if (now?.state === "answered") return `#${id} was already answered.`;
  const gone = now && now.state !== "open" ? goneWords(now) : null;
  if (gone) return gone;
  return `Your answer to #${id} was not sent. Press it again. ${reason}`;
}
