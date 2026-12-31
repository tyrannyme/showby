import { type LiveBeat, PRESENCE } from "@showby/protocol";

export type WatchScope = "answer" | "review";

export interface PresenceLimits {
  /** How long a beat is believed. */
  ttlMs: number;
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
  };
}

export interface Presence {
  beatAt: number;
}

export function presenceAfter(beat: LiveBeat, now: number): Presence | null {
  return beat.type === "here" ? { beatAt: now } : null;
}

export interface Looking {
  label: string;
  scopes: WatchScope[];
  /** When its presence ends unless it beats again, in milliseconds. */
  until: number;
}

/** Reading and listening need no input. Only the visible page’s heartbeat must be recent. */
export function lookingNow(
  socket: { label: string; viewing: readonly WatchScope[]; presence?: Presence | null },
  now: number,
  limits: PresenceLimits,
): Looking | null {
  const { presence } = socket;
  if (!presence || socket.viewing.length === 0) return null;
  const until = presence.beatAt + limits.ttlMs;
  if (now >= until) return null;
  return { label: socket.label, scopes: [...socket.viewing], until };
}
