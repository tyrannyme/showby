// Which open asks are in front of the person. Pure: it takes the open asks
// and the settings and returns every ask's place.
import type { Place, Settings } from "@showby/protocol";

export interface OpenAsk {
  id: number;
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

export function computeWindow(asks: OpenAsk[], settings: Settings, now: string): WindowView {
  const places = new Map<number, Place>();
  const awake: OpenAsk[] = [];
  for (const ask of asks) {
    if (ask.snoozedUntil !== null && ask.snoozedUntil > now) places.set(ask.id, "snoozed");
    else awake.push(ask);
  }
  awake.sort(byLine);

  // Each lane's first `laneFront` asks are candidates; the rest wait behind them.
  const perLane = new Map<string, number>();
  const candidates: OpenAsk[] = [];
  for (const ask of awake) {
    const seen = perLane.get(ask.lane) ?? 0;
    perLane.set(ask.lane, seen + 1);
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
