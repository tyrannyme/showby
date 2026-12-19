import { describe, expect, test } from "bun:test";
import { shareSnoozeEnd } from "../src/index.ts";

const made = "2026-05-01T10:00:00.000Z";

describe("an ask put away by sharing", () => {
  test("the snooze a link set ends a day after it was made", () => {
    expect(shareSnoozeEnd(made)).toBe("2026-05-02T10:00:00.000Z");
  });
});
