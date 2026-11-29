import { describe, expect, test } from "bun:test";
import { keys, refreshFor } from "./stale.ts";

describe("refreshing after an event", () => {
  test("N5: a shown page refetches what the event touched, and the badge", () => {
    const plan = refreshFor({ type: "ask.created", askId: 7 }, false);
    expect(plan.every((step) => step.refetch)).toBe(true);
    expect(plan.map((step) => step.key)).toContain(keys.queue);
    expect(plan.map((step) => step.key)).toContainEqual(keys.badge);
  });

  test("N5: a hidden page refetches only the badge's counts; the rest waits until it is shown", () => {
    const plan = refreshFor({ type: "ask.created", askId: 7 }, true);
    expect(plan.filter((step) => step.refetch).map((step) => step.key)).toEqual([keys.badge]);
    expect(plan.find((step) => step.key === keys.queue)?.refetch).toBe(false);
    expect(plan.some((step) => step.key[0] === "ask" && !step.refetch)).toBe(true);
  });

  test("N5: an event that touches no count leaves the badge alone", () => {
    const plan = refreshFor({ type: "theme.changed" }, true);
    expect(plan.map((step) => step.key)).not.toContainEqual(keys.badge);
  });
});
