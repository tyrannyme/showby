// Which open asks are in front of the person. Pure: it takes the open asks,
// the settings and which projects may be seen, and returns every ask's place.
import type { Place, Settings } from "@showby/protocol";

export interface OpenAsk {
  id: number;
  project: string;
  lane: string;
  price: number;
  queuedAt: string;
  snoozedUntil: string | null;
}

export interface WindowView {
  /** Ids in front of the person, oldest first. */
  window: number[];
  windowPrice: number;
  places: Map<number, Place>;
}

function byLine(a: OpenAsk, b: OpenAsk): number {
  if (a.queuedAt !== b.queuedAt) return a.queuedAt < b.queuedAt ? -1 : 1;
  return a.id - b.id;
}

/** Which projects may put asks in the window (J4, J5). */
export interface Visibility {
  paused: ReadonlySet<string>;
  /** When set, only this project's asks enter. */
  focus: string | null;
}

const EVERY_PROJECT: Visibility = { paused: new Set(), focus: null };

export function computeWindow(
  asks: OpenAsk[],
  settings: Settings,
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
    } else awake.push(ask);
  }
  awake.sort(byLine);

  // Each lane's first `laneFront` asks are candidates; the rest wait behind them.
  // A lane is a lane within its project.
  const perLane = new Map<string, number>();
  const candidates: OpenAsk[] = [];
  for (const ask of awake) {
    const key = `${ask.project}\u0000${ask.lane}`;
    const seen = perLane.get(key) ?? 0;
    perLane.set(key, seen + 1);
    if (seen < settings.laneFront) candidates.push(ask);
    else places.set(ask.id, "behind");
  }

  // Take candidates in order while they fit. Never skip ahead to a cheaper one;
  // the first may enter an empty window alone, however long it is.
  const window: number[] = [];
  let windowPrice = 0;
  let full = false;
  for (const ask of candidates) {
    if (!full && (window.length === 0 || windowPrice + ask.price <= settings.windowSeconds)) {
      window.push(ask.id);
      windowPrice += ask.price;
      places.set(ask.id, "window");
    } else {
      full = true;
      places.set(ask.id, "queued");
    }
  }
  return { window, windowPrice, places };
}
