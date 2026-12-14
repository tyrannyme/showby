// Answers wait on the page for HOLD_MS before they are sent, so the person can take one back.
// One store for every page that answers (a full ask, Quick): each answer is held on its own,
// sent when its time is up, and every held answer is sent at once when the page is hidden,
// closed or left, so an answer is never lost.
import { createClient, type Ask, type ShowbyClient, type VerdictInput } from "@showby/protocol";
import { useSyncExternalStore } from "react";
import { client } from "./client.ts";

/** How long an answer waits on the page, to be taken back, before it is sent. */
export const HOLD_MS = 4000;

export interface Held {
  ask: Ask;
  verdict: VerdictInput;
  /** What the answer was, in the words the page's line shows. */
  label: string;
  /** When it was given, in ms on the store's clock. */
  at: number;
  /** Sends it, with the client given, and says what came of it. */
  send: (via: ShowbyClient) => void;
}

export interface HoldsOptions {
  now?: () => number;
  later?: (run: () => void, ms: number) => () => void;
}

export function createHolds({
  now = () => Date.now(),
  later = (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
}: HoldsOptions = {}) {
  let held: readonly Held[] = [];
  let cancel: (() => void) | undefined;
  const listeners = new Set<() => void>();

  const change = (next: readonly Held[]) => {
    held = next;
    cancel?.();
    cancel = undefined;
    const first = held[0];
    if (first) cancel = later(due, Math.max(0, first.at + HOLD_MS - now()));
    for (const listener of listeners) listener();
  };

  function due() {
    const time = now();
    const ready = held.filter((each) => time - each.at >= HOLD_MS);
    change(held.filter((each) => !ready.includes(each)));
    for (const each of ready) each.send(client);
  }

  return {
    get held() {
      return held;
    },
    /** Holds an answer; false if that ask already has one held. */
    hold(entry: Omit<Held, "at">): boolean {
      if (held.some((each) => each.ask.id === entry.ask.id)) return false;
      change([...held, { ...entry, at: now() }]);
      return true;
    },
    /** Takes back the last answer held, and gives it back to put the ask as it was. */
    undo(): Held | undefined {
      const last = held.at(-1);
      if (last) change(held.slice(0, -1));
      return last;
    },
    /** Sends every held answer now, as when the page goes away. */
    release(via: ShowbyClient = client) {
      const all = held;
      if (all.length === 0) return;
      change([]);
      for (const each of all) each.send(via);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const holds = createHolds();

// Sent with keepalive, so a request made as the page goes away still leaves.
const leaving = createClient({
  baseUrl: "",
  fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
    globalThis.fetch(input, { ...init, keepalive: true })) as typeof fetch,
});

/** A page hidden may never come back (a phone ends background tabs), so it sends at once. */
if (typeof document !== "undefined") {
  addEventListener("pagehide", () => releaseHolds());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") releaseHolds();
  });
}

/** Sends what a page held when the page leaves the screen, for another place in Showby. */
export function releaseHolds() {
  holds.release(leaving);
}

export function useHeld(): readonly Held[] {
  return useSyncExternalStore(holds.subscribe, () => holds.held);
}
