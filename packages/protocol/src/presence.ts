// Presence: whether a person is actually at a page (N2). A page that is merely
// open, or visible on another monitor, is not someone looking at the queue.
//
// A page counts as looking only while it is visible, its window has focus and
// the person used it within `idleMs`. While that holds it sends a beat over the
// live socket it already holds, at once and then every `beatMs`; when it stops
// holding it sends one "away" and then nothing, so an idle page never wakes the
// server. The server forgets a socket's presence `ttlMs` after its last beat,
// at `idleMs` after the input the beat reported, on "away", or when it closes.

export const PRESENCE = {
  /** How often a page in use says so. */
  beatMs: 30_000,
  /** How long the server believes a beat. */
  ttlMs: 75_000,
  /** How long after the last pointer move, key, touch, scroll or click a page still counts. */
  idleMs: 120_000,
} as const;

/**
 * What a page sends on its live socket: `here` while in use, `away` once when
 * that stops. `idle` is how long ago, in milliseconds, it last saw input, so
 * the server needs no shared clock.
 */
export type LiveBeat = { type: "here" | "away"; idle: number };

/** A beat from the text of a socket message, or null when it is not one. */
export function readBeat(data: unknown): LiveBeat | null {
  if (typeof data !== "string" || data.length > 200) return null;
  try {
    const value = JSON.parse(data) as { type?: unknown; idle?: unknown };
    if (value.type !== "here" && value.type !== "away") return null;
    const idle = typeof value.idle === "number" && Number.isFinite(value.idle) ? value.idle : 0;
    return { type: value.type, idle: Math.max(0, Math.round(idle)) };
  } catch {
    return null;
  }
}
