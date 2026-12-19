import { describe, expect, test } from "bun:test";
import { dragSlop, HOLD, stillHeld } from "./use-map-gestures.ts";

const finger = { pointerType: "touch", pointers: 1, dx: 0, dy: 0 };

describe("a long press on the map", () => {
  test("a finger or pen held still is a long press; a mouse has its right click instead", () => {
    expect(stillHeld(finger)).toBe(true);
    expect(stillHeld({ ...finger, pointerType: "pen" })).toBe(true);
    expect(stillHeld({ ...finger, pointerType: "mouse" })).toBe(false);
  });

  test("a wobble within the slop still holds; moving past it pans or drags instead", () => {
    expect(stillHeld({ ...finger, dx: 5, dy: 5 })).toBe(true);
    expect(stillHeld({ ...finger, dx: HOLD.slop, dy: 0 })).toBe(true);
    expect(stillHeld({ ...finger, dx: HOLD.slop, dy: 1 })).toBe(false);
    expect(stillHeld({ ...finger, dx: 0, dy: -20 })).toBe(false);
  });

  test("a second finger makes it a pinch, never a long press", () => {
    expect(stillHeld({ ...finger, pointers: 2 })).toBe(false);
  });

  test("a finger starts a drag only past the long press's slop, so a hold never drags its note", () => {
    expect(dragSlop("touch")).toBe(HOLD.slop);
    expect(dragSlop("mouse")).toBeLessThan(HOLD.slop);
    expect(HOLD.ms).toBe(500);
  });
});
