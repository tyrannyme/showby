import { expect, test } from "bun:test";
import { initialPresence, stepPresence } from "./presence.ts";

test("a visible page says here on connection and keeps beating through minutes without input", () => {
  const first = stepPresence(initialPresence(true), { kind: "connected" }, 0);
  expect(first.send).toEqual({ type: "here", idle: 0 });
  const opened = stepPresence(first.state, { kind: "shown", ask: 52 }, 100);
  expect(opened.send?.ask).toBe(52);
  let step = stepPresence(opened.state, { kind: "input" }, 200);
  expect(step.send).toBeUndefined();
  for (let i = 1; i <= 12; i++) {
    const now = 100 + i * 30_000;
    expect(step.wakeAt).toBe(now);
    step = stepPresence(step.state, { kind: "timer" }, now);
    expect(step.send).toEqual({ type: "here", idle: now - 200, ask: 52 });
  }
  const again = stepPresence(step.state, { kind: "connected" }, 361_000);
  expect(again.send).toEqual({ type: "here", idle: 360_800, ask: 52 });
  expect(again.wakeAt).toBe(391_000);
});

test("hiding sends away once, then showing reports the current ask without another key", () => {
  const first = stepPresence(initialPresence(true), { kind: "input" }, 0);
  const away = stepPresence(first.state, { kind: "visible", value: false }, 500);
  expect(away.send).toEqual({ type: "away", idle: 500 });
  expect(away.wakeAt).toBeNull();
  const changed = stepPresence(away.state, { kind: "shown", ask: 3 }, 1000);
  expect(changed.send).toBeUndefined();
  const hidden = stepPresence(changed.state, { kind: "connected" }, 2000);
  expect(hidden.send).toBeUndefined();
  expect(hidden.wakeAt).toBeNull();
  const back = stepPresence(hidden.state, { kind: "visible", value: true }, 300_000);
  expect(back.send).toEqual({ type: "here", ask: 3, idle: 300_000 });
  const cleared = stepPresence(back.state, { kind: "shown" }, 301_000);
  expect(stepPresence(cleared.state, { kind: "connected" }, 302_000).send?.ask).toBeUndefined();
});
