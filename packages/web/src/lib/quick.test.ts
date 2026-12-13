import { describe, expect, test } from "bun:test";
import type { Ask } from "@showby/protocol";
import { answerFor, wayOf } from "./quick";

const card = { width: 400, height: 600 };
const still = { dx: 0, dy: 0, vx: 0, vy: 0 };

describe("the quick page", () => {
  test("a card goes past a quarter of the way or when flicked; up only when mostly up", () => {
    expect(wayOf({ ...still, dx: 90 }, card)).toBeNull();
    expect(wayOf({ ...still, dx: 110 }, card)).toBe("right");
    expect(wayOf({ ...still, dx: -110 }, card)).toBe("left");
    expect(wayOf({ ...still, dx: 20, vx: -0.8 }, card)).toBe("left");
    expect(wayOf({ ...still, dy: -130 }, card)).toBe("up");
    expect(wayOf({ ...still, dx: 150, dy: -130 }, card)).toBe("right");
  });

  test("right is the first choice, left the second, up is not now", () => {
    const ask = { choices: [{ label: "Keep" }, { label: "Redo" }] } as Ask;
    expect(answerFor(ask, "right")).toEqual({
      verdict: { kind: "choice", choice: 0 },
      label: "Keep",
    });
    expect(answerFor(ask, "left").label).toBe("Redo");
    expect(answerFor(ask, "up").verdict).toEqual({ kind: "not_now" });
  });

  test("a note goes with a choice as its text, and never with not now", () => {
    const ask = { choices: [{ label: "Yes" }, { label: "No" }] } as Ask;
    expect(answerFor(ask, "left", "  a bit darker ").verdict).toEqual({
      kind: "choice",
      choice: 1,
      text: "a bit darker",
    });
    expect(answerFor(ask, "right", "   ").verdict).toEqual({ kind: "choice", choice: 0 });
    expect(answerFor(ask, "up", "later").verdict).toEqual({ kind: "not_now" });
  });
});
