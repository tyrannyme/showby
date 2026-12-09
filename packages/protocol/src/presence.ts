export const PRESENCE = {
  /** How often a page in use says so. */
  beatMs: 30_000,
  /** How long the server believes a beat. */
  ttlMs: 75_000,
  /** How long after the last pointer move, key, touch, scroll or click a page still counts. */
  idleMs: 120_000,
} as const;

/** `idle` is milliseconds since the page last saw input, so the server needs no shared clock. */
export type LiveBeat = { type: "here" | "away"; idle: number };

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
