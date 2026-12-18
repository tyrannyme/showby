import { describe, expect, test } from "bun:test";
import { shareSnoozeEnd, waitsOn } from "../src/index.ts";

const made = "2026-05-01T10:00:00.000Z";
let ids = 0;
const link = (label: string, createdAt = made) => ({
  id: ++ids,
  label,
  createdAt,
  expiresAt: "2026-05-08T10:00:00.000Z",
});

describe("an ask put away by sharing", () => {
  test("the snooze a link set ends a day after it was made", () => {
    expect(shareSnoozeEnd(made)).toBe("2026-05-02T10:00:00.000Z");
  });

  test("it waits on every friend with a live link while a link's snooze holds it", () => {
    const shares = [link("Sam"), link("Ana", "2026-05-01T09:00:00.000Z")];
    expect(waitsOn({ snoozedUntil: shareSnoozeEnd(made), shares })).toEqual(["Sam", "Ana"]);
  });

  test("a not-now of the person's own, or no snooze at all, is not waiting on a friend", () => {
    expect(waitsOn({ snoozedUntil: "2026-05-03T00:00:00.000Z", shares: [link("Sam")] })).toEqual(
      [],
    );
    expect(waitsOn({ shares: [link("Sam")] })).toEqual([]);
    expect(waitsOn({ snoozedUntil: shareSnoozeEnd(made) })).toEqual([]);
  });
});
