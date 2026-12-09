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

/**
 * The limits, from the host's environment for tests: `beatSeconds` is the
 * page's beat interval (a beat is believed for two and a half of them) and
 * `idleSeconds` the idle limit. Anything missing or not a positive number
 * leaves the default.
 */
export function presenceLimits(env: {
  beatSeconds?: string;
  idleSeconds?: string;
}): PresenceLimits {
  const beat = seconds(env.beatSeconds);
  return {
    ttlMs: beat === null ? PRESENCE.ttlMs : Math.round(beat * 2.5),
    idleMs: seconds(env.idleSeconds) ?? PRESENCE.idleMs,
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
 * The socket's device, if it is in use now: it shows the person some scope,
 * has said "here", and neither that beat nor the input it reported is too old.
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
