// Whether the person is actually at this page (N2). An open tab, or a window
// visible on another monitor, is not someone looking at the queue: the page
// counts only while it is visible, its window has focus, and the person used
// it (a pointer move, a key, a touch, a scroll or a click) within the idle
// limit. While that holds it says "here" on the live socket, at once and then
// every beat; when it stops holding it says "away" once and then nothing, so
// an idle page never wakes the server. The live socket itself stays open while
// the page is visible (live.ts); only this changes.
import { type LiveBeat, PRESENCE } from "@showby/protocol";

export interface PresenceLimits {
  beatMs: number;
  idleMs: number;
}

export const PRESENCE_LIMITS: PresenceLimits = {
  beatMs: PRESENCE.beatMs,
  idleMs: PRESENCE.idleMs,
};

export interface PresenceState {
  visible: boolean;
  focused: boolean;
  /** When the person last used the page, or null if not since it loaded. */
  inputAt: number | null;
  /** Saying "here": the last beat sent was not followed by "away". */
  beating: boolean;
  /** When the last "here" went. */
  beatAt: number;
}

/**
 * visible/focus: the page was shown or hidden, its window gained or lost focus.
 * input: the person used the page. timer: the wake-up this machine asked for.
 * connected: the live socket (re)opened, so the server knows nothing yet.
 */
export type PresenceSignal =
  | { kind: "visible"; value: boolean }
  | { kind: "focus"; value: boolean }
  | { kind: "input" }
  | { kind: "timer" }
  | { kind: "connected" };

export interface PresenceStep {
  state: PresenceState;
  /** Send this on the live socket. */
  send?: LiveBeat;
  /** Signal "timer" at this time; null: no timer, wait for the person. */
  wakeAt: number | null;
}

export function initialPresence(visible: boolean, focused: boolean): PresenceState {
  return { visible, focused, inputAt: null, beating: false, beatAt: 0 };
}

/** True while the person is at the page. */
export function present(state: PresenceState, now: number, limits = PRESENCE_LIMITS): boolean {
  return (
    state.visible && state.focused && state.inputAt !== null && now - state.inputAt < limits.idleMs
  );
}

export function stepPresence(
  previous: PresenceState,
  signal: PresenceSignal,
  now: number,
  limits: PresenceLimits = PRESENCE_LIMITS,
): PresenceStep {
  const state = { ...previous };
  if (signal.kind === "visible") state.visible = signal.value;
  if (signal.kind === "focus") state.focused = signal.value;
  if (signal.kind === "input") state.inputAt = now;
  const idle = state.inputAt === null ? limits.idleMs : now - state.inputAt;

  if (!present(state, now, limits)) {
    if (!state.beating) return { state, wakeAt: null };
    return { state: { ...state, beating: false }, send: { type: "away", idle }, wakeAt: null };
  }

  const due = !state.beating || signal.kind === "connected" || now - state.beatAt >= limits.beatMs;
  if (due) {
    state.beating = true;
    state.beatAt = now;
  }
  const wakeAt = Math.min(state.beatAt + limits.beatMs, state.inputAt! + limits.idleMs);
  return due ? { state, send: { type: "here", idle }, wakeAt } : { state, wakeAt };
}
