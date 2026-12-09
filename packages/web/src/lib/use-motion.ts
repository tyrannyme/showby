// The page's side of motion.ts: which input made a change, a wait before
// waiting words, and an element kept a moment while it leaves.
import { useEffect, useRef, useState } from "react";
import { delayedFlag, lastInput, WAIT_MS, type InputKind } from "./motion.ts";

/** The input that last changed `value`: a change made by the keyboard takes the instant path. */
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

/** Keeps something rendered for `exitMs` after `show` goes false, so it can leave. */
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
 * A slim line saying what happened; later lines change only its words. `steady`:
 * already on screen, so it does not arrive again; `sameWords`: same words too.
 */
export function useLine<T extends { id: number }>(shown: T | null) {
  const before = useRef<{ id: number | null; visible: boolean }>({ id: null, visible: false });
  const steady = before.current.visible && shown !== null;
  const sameWords = steady && before.current.id === shown?.id;
  useEffect(() => {
    before.current = { id: shown?.id ?? null, visible: shown !== null };
  });
  return { line: shown, steady, sameWords };
}
