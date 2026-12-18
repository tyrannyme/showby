// Whether an ask's friends' views go to the agent with the answer: ticked unless the person
// unticked it. Kept by ask while the page lives, so Undo brings the ask back with the box as it was.
import type { Ask, VerdictInput } from "@showby/protocol";
import { useSyncExternalStore } from "react";

const unticked = new Set<number>();
const listeners = new Set<() => void>();

export function sendsViews(id: number): boolean {
  return !unticked.has(id);
}

export function toggleSendViews(id: number) {
  if (unticked.has(id)) unticked.delete(id);
  else unticked.add(id);
  for (const listener of listeners) listener();
}

/** True when this answer sends the ask's views: it writes a letter, there are views, and the box is ticked. */
export function withViews(ask: Pick<Ask, "id" | "opinions">, verdict: VerdictInput): boolean {
  return verdict.kind !== "not_now" && (ask.opinions?.length ?? 0) > 0 && sendsViews(ask.id);
}

export function useSendsViews(id: number): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => sendsViews(id),
  );
}
