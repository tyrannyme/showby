// A visible window says "here" with how long ago it was last used. The server
// decides from that whether someone is there or the tab was only left open.
import { type LiveBeat, PRESENCE } from "@showby/protocol";

export interface PresenceState {
  visible: boolean;
  ask?: number;
  /** When the person last used the page, starting when it opened. */
  inputAt: number;
  /** Saying "here": the last beat sent was not followed by "away". */
  beating: boolean;
  /** When the last "here" went. */
  beatAt: number;
}

export type PresenceSignal =
  | { kind: "visible"; value: boolean }
  | { kind: "shown"; ask?: number }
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

export function initialPresence(visible: boolean, now = 0): PresenceState {
  return { visible, inputAt: now, beating: false, beatAt: 0 };
}

export function stepPresence(
  previous: PresenceState,
  signal: PresenceSignal,
  now: number,
  beatMs: number = PRESENCE.beatMs,
): PresenceStep {
  const state = { ...previous };
  if (signal.kind === "visible") state.visible = signal.value;
  if (signal.kind === "shown") state.ask = signal.ask;
  if (signal.kind === "input") state.inputAt = now;
  const idle = Math.max(0, now - state.inputAt);

  if (!state.visible) {
    if (!state.beating) return { state, wakeAt: null };
    return { state: { ...state, beating: false }, send: { type: "away", idle }, wakeAt: null };
  }

  const due =
    !state.beating ||
    signal.kind === "connected" ||
    (signal.kind === "shown" && signal.ask !== undefined) ||
    now - state.beatAt >= beatMs;
  if (due) {
    state.beating = true;
    state.beatAt = now;
  }
  const wakeAt = state.beatAt + beatMs;
  if (!due) return { state, wakeAt };
  const send: LiveBeat = { type: "here", idle };
  if (state.ask !== undefined) send.ask = state.ask;
  return { state, send, wakeAt };
}
