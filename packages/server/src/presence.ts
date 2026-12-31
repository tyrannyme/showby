import { type LiveBeat, PRESENCE } from "@showby/protocol";

export type WatchScope = "answer" | "review";

export interface PresenceLimits {
  /** How long a beat is believed. */
  ttlMs: number;
  /** How long after the reported input a page still counts. */
  idleMs: number;
}

function seconds(value: string | undefined): number | null {
  const n = Number(value);
  return value && Number.isFinite(n) && n > 0 ? n * 1000 : null;
}

/** For tests. A beat is believed for two and a half beat intervals; anything not a positive number leaves the default. */
export function presenceLimits(env: { beatSeconds?: string }): PresenceLimits {
  const beat = seconds(env.beatSeconds);
  return {
    ttlMs: beat === null ? PRESENCE.ttlMs : Math.round(beat * 2.5),
    idleMs: PRESENCE.idleMs,
  };
}

export interface Presence {
  beatAt: number;
  inputAt: number;
}

export function presenceAfter(beat: LiveBeat, now: number): Presence | null {
  return beat.type === "here" ? { beatAt: now, inputAt: now - beat.idle } : null;
}

export interface Looking {
  label: string;
  scopes: WatchScope[];
  /** When its presence ends unless it beats again, in milliseconds. */
  until: number;
}

/**
 * A tab left open while the person is away must not silence their phone, so the input
 * must be recent too. The device showing the page drops its own alert (sw.ts).
 */
export function lookingNow(
  socket: { label: string; viewing: readonly WatchScope[]; presence?: Presence | null },
  now: number,
  limits: PresenceLimits,
): Looking | null {
  const { presence } = socket;
  if (!presence || socket.viewing.length === 0) return null;
  const until = Math.min(presence.beatAt + limits.ttlMs, presence.inputAt + limits.idleMs);
  if (now >= until) return null;
  return { label: socket.label, scopes: [...socket.viewing], until };
}
