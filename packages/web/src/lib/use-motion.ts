// The page's side of motion.ts: which input made a change, a wait before
// waiting words, and an element kept a moment while it leaves.
import { useEffect, useRef, useState } from "react";
import { delayedFlag, lastInput, WAIT_MS, type InputKind } from "./motion.ts";

/**
 * The input that last changed `value`, read at the moment it changed. The one
 * way the page asks "key or pointer?": a change made by the keyboard (or a
 * screen reader, or a switch) takes the instant path.
 */
export function useChangedBy<T>(value: T): InputKind {
  const [seen, setSeen] = useState(() => ({ value, by: lastInput() }));
  if (!Object.is(seen.value, value)) {
    const next = { value, by: lastInput() };
    setSeen(next);
    return next.by;
  }
  return seen.by;
}

/** True once `active` has held for `ms`; false the moment it stops. */
export function useDelayed(active: boolean, ms = WAIT_MS): boolean {
  const [on, setOn] = useState(false);
  const flag = useRef<ReturnType<typeof delayedFlag> | null>(null);
  flag.current ??= delayedFlag(ms, setOn);
  useEffect(() => {
    flag.current!.update(active);
  }, [active]);
  useEffect(() => () => flag.current?.dispose(), []);
  return active && on;
}

/**
 * Keeps something rendered for `exitMs` after `show` goes false, so it can
 * leave; `leaving` is true meanwhile. Shown again while leaving, it comes back
 * from where it is.
 */
export function usePresence(show: boolean, exitMs: number): { mounted: boolean; leaving: boolean } {
  const [kept, setKept] = useState(show);
  if (show && !kept) setKept(true);
  useEffect(() => {
    if (show || !kept) return;
    const timer = setTimeout(() => setKept(false), exitMs);
    return () => clearTimeout(timer);
  }, [show, kept, exitMs]);
  return { mounted: show || kept, leaving: !show && kept };
}

/**
 * A slim line saying what happened: it arrives, later lines keep its place and
 * change only their words, and it leaves faster than it came. `steady` says the
 * line was already on screen (so a line drawn afresh, under a new ask, does not
 * arrive again); `sameWords` says its words did not change either.
 */
export function useLine<T extends { id: number }>(shown: T | null, exitMs: number) {
  const { mounted, leaving } = usePresence(shown !== null, exitMs);
  const line = useLast(shown, shown !== null);
  const before = useRef<{ id: number | null; visible: boolean }>({ id: null, visible: false });
  const steady = before.current.visible && !leaving;
  const sameWords = steady && before.current.id === line?.id;
  useEffect(() => {
    before.current = { id: line?.id ?? null, visible: mounted && !leaving };
  });
  return { line: mounted ? line : null, leaving, steady, sameWords };
}

/** The last value given while `keep` was true, to draw something that is leaving. */
export function useLast<T>(value: T, keep: boolean): T {
  const last = useRef(value);
  if (keep) last.current = value;
  return last.current;
}
