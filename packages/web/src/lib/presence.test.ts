import { describe, expect, test } from "bun:test";
import {
  initialPresence,
  type PresenceSignal,
  type PresenceState,
  type PresenceStep,
  stepPresence,
} from "./presence.ts";

const limits = { beatMs: 30_000, idleMs: 120_000 };

/** Run signals at times, collecting what was sent. */
function run(state: PresenceState, signals: [number, PresenceSignal][]) {
  const sent: [number, string, number][] = [];
  let last: PresenceStep = { state, wakeAt: null };
  for (const [at, signal] of signals) {
    last = stepPresence(last.state, signal, at, limits);
    if (last.send) sent.push([at, last.send.type, last.send.idle]);
  }
  return { sent, last };
}

const input = { kind: "input" } as const;
const timer = { kind: "timer" } as const;

describe("presence on the page", () => {
  test("N2: a visible, focused page says here at the first input, then every 30 seconds while used", () => {
    const { sent, last } = run(initialPresence(true, true), [
      [0, input],
      [10_000, input],
      [30_000, timer],
      [45_000, input],
      [60_000, timer],
    ]);
    expect(sent).toEqual([
      [0, "here", 0],
      [30_000, "here", 20_000],
      [60_000, "here", 15_000],
    ]);
    expect(last.wakeAt).toBe(90_000);
  });

  test("N2: a page that is only open, with no input, says nothing and sets no timer", () => {
    const step = stepPresence(initialPresence(true, true), timer, 1000, limits);
    expect(step.send).toBeUndefined();
    expect(step.wakeAt).toBeNull();
  });

  test("N2: no input for two minutes says away once, then nothing: no polling from an idle page", () => {
    const { sent, last } = run(initialPresence(true, true), [
      [0, input],
      [30_000, timer],
      [60_000, timer],
      [90_000, timer],
      [120_000, timer],
    ]);
    expect(sent.map(([at, type]) => [at, type])).toEqual([
      [0, "here"],
      [30_000, "here"],
      [60_000, "here"],
      [90_000, "here"],
      [120_000, "away"],
    ]);
    expect(last.wakeAt).toBeNull();
    // Input again: here at once.
    expect(stepPresence(last.state, input, 500_000, limits).send).toEqual({
      type: "here",
      idle: 0,
    });
  });

  test("N2: the window losing focus says away at once; regaining it with recent input says here at once", () => {
    const { sent, last } = run(initialPresence(true, true), [
      [0, input],
      [5_000, { kind: "focus", value: false }],
      [6_000, input],
      [7_000, { kind: "focus", value: true }],
    ]);
    expect(sent).toEqual([
      [0, "here", 0],
      [5_000, "away", 5_000],
      [7_000, "here", 1_000],
    ]);
    expect(last.wakeAt).toBe(37_000);
  });

  test("N2: hiding the page says away; showing it again needs focus and recent input", () => {
    const { sent } = run(initialPresence(true, true), [
      [0, input],
      [1_000, { kind: "visible", value: false }],
      [200_000, { kind: "visible", value: true }],
      [201_000, input],
    ]);
    expect(sent).toEqual([
      [0, "here", 0],
      [1_000, "away", 1_000],
      [201_000, "here", 0],
    ]);
  });

  test("N2: a page that starts unfocused or hidden does not count, whatever the input", () => {
    expect(stepPresence(initialPresence(true, false), input, 0, limits).send).toBeUndefined();
    expect(stepPresence(initialPresence(false, true), input, 0, limits).send).toBeUndefined();
  });

  test("N2: input between beats sends nothing extra; a reopened socket hears here at once", () => {
    const { sent, last } = run(initialPresence(true, true), [
      [0, input],
      [1_000, input],
      [2_000, input],
      [3_000, { kind: "connected" }],
    ]);
    expect(sent).toEqual([
      [0, "here", 0],
      [3_000, "here", 1_000],
    ]);
    expect(last.wakeAt).toBe(33_000);
    // Not present: a reconnect says nothing.
    expect(stepPresence(initialPresence(true, true), { kind: "connected" }, 0, limits).send).toBe(
      undefined,
    );
  });
});
