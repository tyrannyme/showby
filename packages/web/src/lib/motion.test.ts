import { describe, expect, test } from "bun:test";
import {
  delayedFlag,
  dragOffset,
  FRICTION,
  inputOf,
  inputTracker,
  parseDuration,
  releaseSpeed,
  shouldDismiss,
  type Timers,
} from "./motion.ts";

describe("which input drove a change", () => {
  test("a key, a mouse, a pen and a finger", () => {
    expect(inputOf({ type: "keydown" })).toBe("keyboard");
    expect(inputOf({ type: "pointerdown", pointerType: "mouse" })).toBe("pointer");
    expect(inputOf({ type: "pointerdown", pointerType: "pen" })).toBe("pointer");
    expect(inputOf({ type: "pointerdown", pointerType: "touch" })).toBe("touch");
  });

  test("a click no pointer made is the keyboard: a screen reader or a switch takes the instant path", () => {
    expect(inputOf({ type: "click", detail: 0 })).toBe("keyboard");
    expect(inputOf({ type: "click", detail: 1 })).toBeNull();
  });

  test("other events say nothing", () => {
    expect(inputOf({ type: "pointermove", pointerType: "mouse" })).toBeNull();
    expect(inputOf({ type: "keyup" })).toBeNull();
  });

  test("the tracker starts on the keyboard, so nothing moves before the person does anything", () => {
    const tracker = inputTracker();
    expect(tracker.last).toBe("keyboard");
  });

  test("the tracker keeps the last kind and says when it changed", () => {
    const tracker = inputTracker();
    expect(tracker.take({ type: "pointerdown", pointerType: "touch" })).toBe(true);
    expect(tracker.last).toBe("touch");
    // The click that follows a tap says nothing new.
    expect(tracker.take({ type: "click", detail: 1 })).toBe(false);
    expect(tracker.last).toBe("touch");
    expect(tracker.take({ type: "keydown" })).toBe(true);
    expect(tracker.take({ type: "keydown" })).toBe(false);
    expect(tracker.last).toBe("keyboard");
    tracker.take({ type: "pointerdown", pointerType: "mouse" });
    expect(tracker.last).toBe("pointer");
  });
});

describe("motion tokens read from CSS", () => {
  test("milliseconds and seconds", () => {
    expect(parseDuration("120ms")).toBe(120);
    expect(parseDuration(" 0.24s ")).toBe(240);
    expect(parseDuration("0s")).toBe(0);
    expect(parseDuration("")).toBeNull();
    expect(parseDuration("fast")).toBeNull();
  });
});

/** Timers that run only when the test moves the clock. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const pending = new Map<number, { at: number; run: () => void }>();
  const timers: Timers = {
    set: (run, ms) => {
      const id = next++;
      pending.set(id, { at: now + ms, run });
      return id;
    },
    clear: (handle) => {
      pending.delete(handle as number);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, timer] of pending) {
      if (timer.at <= now) {
        pending.delete(id);
        timer.run();
      }
    }
  };
  return { timers, advance, pending };
}

describe("waiting words and the busy look wait 300 ms", () => {
  test("shown only after the wait", () => {
    const clock = fakeTimers();
    const seen: boolean[] = [];
    const flag = delayedFlag(300, (on) => seen.push(on), clock.timers);
    flag.update(true);
    clock.advance(299);
    expect(flag.on).toBe(false);
    clock.advance(1);
    expect(flag.on).toBe(true);
    expect(seen).toEqual([true]);
  });

  test("never flashed: a wait shorter than 300 ms shows nothing at all", () => {
    const clock = fakeTimers();
    const seen: boolean[] = [];
    const flag = delayedFlag(300, (on) => seen.push(on), clock.timers);
    flag.update(true);
    clock.advance(50);
    flag.update(false);
    clock.advance(1000);
    expect(seen).toEqual([]);
    expect(clock.pending.size).toBe(0);
  });

  test("cleared at once when the wait ends", () => {
    const clock = fakeTimers();
    const seen: boolean[] = [];
    const flag = delayedFlag(300, (on) => seen.push(on), clock.timers);
    flag.update(true);
    clock.advance(400);
    flag.update(false);
    expect(flag.on).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  test("staying busy does not restart the wait", () => {
    const clock = fakeTimers();
    const flag = delayedFlag(300, () => {}, clock.timers);
    flag.update(true);
    clock.advance(200);
    flag.update(true);
    clock.advance(100);
    expect(flag.on).toBe(true);
  });

  test("a second wait waits again", () => {
    const clock = fakeTimers();
    const flag = delayedFlag(300, () => {}, clock.timers);
    flag.update(true);
    clock.advance(300);
    flag.update(false);
    flag.update(true);
    clock.advance(100);
    expect(flag.on).toBe(false);
    clock.advance(200);
    expect(flag.on).toBe(true);
  });
});

describe("dragging the menu sheet away", () => {
  test("past a quarter of its height, it closes", () => {
    expect(shouldDismiss({ distance: 200, size: 800, speed: 0 })).toBe(true);
    expect(shouldDismiss({ distance: 199, size: 800, speed: 0 })).toBe(false);
  });

  test("a fast flick closes it from anywhere", () => {
    expect(shouldDismiss({ distance: 40, size: 800, speed: 0.3 })).toBe(true);
    expect(shouldDismiss({ distance: 40, size: 800, speed: 0.11 })).toBe(false);
  });

  test("let go above where it started, it stays, however fast", () => {
    expect(shouldDismiss({ distance: 0, size: 800, speed: 1 })).toBe(false);
    expect(shouldDismiss({ distance: -40, size: 800, speed: 1 })).toBe(false);
  });

  test("the speed at release is the last 100 ms of the drag, not the whole of it", () => {
    // 120 px over 600 ms, then held still for 150 ms: a slow drag let go, not a flick.
    const slow = [
      { y: 0, t: 0 },
      { y: 60, t: 300 },
      { y: 120, t: 600 },
      { y: 120, t: 700 },
      { y: 120, t: 750 },
    ];
    expect(releaseSpeed(slow)).toBe(0);
    // A quick 40 px in the last 80 ms after a pause: a flick.
    const flick = [
      { y: 0, t: 0 },
      { y: 0, t: 500 },
      { y: 20, t: 540 },
      { y: 40, t: 580 },
    ];
    expect(releaseSpeed(flick)).toBeCloseTo(0.5);
    expect(shouldDismiss({ distance: 40, size: 800, speed: releaseSpeed(flick) })).toBe(true);
    // Moving back up as it lets go is not toward the edge.
    expect(
      releaseSpeed([
        { y: 100, t: 0 },
        { y: 60, t: 50 },
      ]),
    ).toBeLessThan(0);
    expect(releaseSpeed([])).toBe(0);
  });

  test("it follows the finger toward its edge, and meets friction the other way", () => {
    expect(dragOffset(120)).toBe(120);
    expect(dragOffset(-100)).toBeCloseTo(-100 * FRICTION);
    expect(dragOffset(0)).toBe(0);
  });
});
