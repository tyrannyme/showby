import type { Place } from "@showby/protocol";

export interface OpenAsk {
  id: number;
  project: string;
  lane: string;
  queuedAt: string;
  snoozedUntil: string | null;
  /** When the person took its answer back; it then goes before every other, the latest first. */
  takenBackAt?: string | null;
}

export interface WindowView {
  window: number[];
  places: Map<number, Place>;
}

function byLine(a: OpenAsk, b: OpenAsk): number {
  const [x, y] = [a.takenBackAt ?? "", b.takenBackAt ?? ""];
  if (x !== y) return x > y ? -1 : 1;
  if (a.queuedAt !== b.queuedAt) return a.queuedAt < b.queuedAt ? -1 : 1;
  return a.id - b.id;
}

export interface Visibility {
  paused: ReadonlySet<string>;
  focus: string | null;
}

const EVERY_PROJECT: Visibility = { paused: new Set(), focus: null };

/** Every open ask that is not put back, paused or out of focus is in the window, oldest first. */
export function computeWindow(
  asks: OpenAsk[],
  now: string,
  visibility: Visibility = EVERY_PROJECT,
): WindowView {
  const places = new Map<number, Place>();
  const awake: OpenAsk[] = [];
  for (const ask of asks) {
    if (ask.snoozedUntil !== null && ask.snoozedUntil > now) places.set(ask.id, "snoozed");
    else if (
      visibility.paused.has(ask.project) ||
      (visibility.focus !== null && ask.project !== visibility.focus)
    ) {
      places.set(ask.id, "paused");
    } else {
      awake.push(ask);
      places.set(ask.id, "window");
    }
  }
  return { window: awake.toSorted(byLine).map((ask) => ask.id), places };
}
