// Answers wait on the page for HOLD_MS before they are sent, so the person can take one back.
// One store for every page that answers (a full ask, Quick): each answer is held on its own,
// sent when its time is up, and every held answer is sent at once when the page is hidden,
// closed or left, so an answer is never lost. An ask stays gone from the page while its answer
// is on the way, until the page has read the queue without it.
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
  /**
   * Sends it, with the client given, and says what came of it. Settles when the page can show
   * the queue as it is again: it was read after the answer, or the answer was not sent.
   */
  send: (via: ShowbyClient) => Promise<void>;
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
  /** Answers that have left the page, whose asks the queue it shows may still hold. */
  const sending = new Map<number, Held>();
  let given: readonly Held[] = [];
  let gone: ReadonlySet<number> = new Set();
  let cancel: (() => void) | undefined;
  /** The picks of answers taken back, by ask, until the ask's screen has them again. */
  const picked = new Map<number, readonly number[]>();
  const listeners = new Set<() => void>();

  const change = (next: readonly Held[]) => {
    held = next;
    given = [...sending.values(), ...held];
    gone = new Set(given.map((each) => each.ask.id));
    cancel?.();
    cancel = undefined;
    const first = held[0];
    if (first) cancel = later(due, Math.max(0, first.at + HOLD_MS - now()));
    for (const listener of listeners) listener();
  };

  /** In one change the answers go from held to on the way, so their asks never show between. */
  function start(ready: readonly Held[], via: ShowbyClient) {
    for (const each of ready) sending.set(each.ask.id, each);
    change(held.filter((each) => !ready.includes(each)));
    for (const each of ready) {
      const done = () => {
        sending.delete(each.ask.id);
        change(held);
      };
      void each.send(via).then(done, done);
    }
  }

  function due() {
    const time = now();
    start(
      held.filter((each) => time - each.at >= HOLD_MS),
      client,
    );
  }

  return {
    get held() {
      return held;
    },
    /** The answers given here that the queue may still not show: held, then on the way. */
    get given() {
      return given;
    },
    /** The asks answered here that the queue may still show: their answers are held or on the way. */
    get gone() {
      return gone;
    },
    /** Holds an answer; false if that ask already has one held or on the way. */
    hold(entry: Omit<Held, "at">): boolean {
      if (gone.has(entry.ask.id)) return false;
      change([...held, { ...entry, at: now() }]);
      return true;
    },
    /** Takes back the last answer held, and gives it back to put the ask as it was. */
    undo(): Held | undefined {
      const last = held.at(-1);
      if (last?.verdict.kind === "picks") picked.set(last.ask.id, last.verdict.picks);
      if (last) change(held.slice(0, -1));
      return last;
    },
    /** What was picked on an ask whose answer was taken back, so it comes back picked. */
    picksBack(id: number): readonly number[] {
      return picked.get(id) ?? [];
    },
    /** The ask's screen has its picks again. */
    forgetPicks(id: number) {
      picked.delete(id);
    },
    /** Sends every held answer now, as when the page goes away. */
    release(via: ShowbyClient = client) {
      if (held.length > 0) start(held, via);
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

/** The answers given here that the page shows as given before the server does. */
export function useGiven(): readonly Held[] {
  return useSyncExternalStore(holds.subscribe, () => holds.given);
}

/** The asks to leave out of what the page shows and counts. */
export function useGone(): ReadonlySet<number> {
  return useSyncExternalStore(holds.subscribe, () => holds.gone);
}
