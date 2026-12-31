export const PRESENCE = {
  /** How often a page in use says so. */
  beatMs: 30_000,
  /** How long the server believes a beat. */
  ttlMs: 75_000,
  /** How long after the last input a visible page still means someone is there. */
  idleMs: 120_000,
  /** An ask on screen counts as seen only this soon after input: a page left open sees nothing. */
  seenMs: 15_000,
} as const;

/** `idle` is milliseconds since the page last saw input, so the server needs no shared clock. */
export type LiveBeat = { type: "here" | "away"; idle: number; ask?: number };

export function readBeat(data: unknown): LiveBeat | null {
  if (typeof data !== "string" || data.length > 200) return null;
  try {
    const value = JSON.parse(data) as { type?: unknown; idle?: unknown; ask?: unknown };
    if (value.type !== "here" && value.type !== "away") return null;
    const idle = typeof value.idle === "number" && Number.isFinite(value.idle) ? value.idle : 0;
    const beat: LiveBeat = { type: value.type, idle: Math.max(0, Math.round(idle)) };
    if (
      value.type === "here" &&
      typeof value.ask === "number" &&
      Number.isSafeInteger(value.ask) &&
      value.ask > 0
    )
      beat.ask = value.ask;
    return beat;
  } catch {
    return null;
  }
}
