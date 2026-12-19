import { describe, expect, test } from "bun:test";
import { keys, refreshBatch, refreshFor } from "./stale.ts";

describe("refreshing after an event", () => {
  test("a shown page refetches what the event touched, and the badge", () => {
    const plan = refreshFor({ type: "ask.created", askId: 7 }, false);
    expect(plan.every((step) => step.refetch)).toBe(true);
    expect(plan.map((step) => step.key)).toContain(keys.queue);
    expect(plan.map((step) => step.key)).toContainEqual(keys.badge);
  });

  test("a hidden page refetches only the badge's counts, the rest waiting until shown; an event that touches no count leaves the badge alone", () => {
    const plan = refreshFor({ type: "ask.created", askId: 7 }, true);
    expect(plan.filter((step) => step.refetch).map((step) => step.key)).toEqual([keys.badge]);
    expect(plan.find((step) => step.key === keys.queue)?.refetch).toBe(false);
    expect(plan.some((step) => step.key[0] === "ask" && !step.refetch)).toBe(true);
    const quiet = refreshFor({ type: "theme.changed" }, true);
    expect(quiet.map((step) => step.key)).not.toContainEqual(keys.badge);
  });

  test("a change to the hall of fame refreshes the hall and that ask, and no list of asks", () => {
    const plan = refreshFor({ type: "hall.changed", askId: 7 }, false).map((step) => step.key);
    expect(plan).toEqual([keys.hall, keys.ask(7)]);
  });

  test("an agent's change to a map refreshes the maps, and no ask", () => {
    for (const type of ["map.changed", "map.seen"] as const) {
      expect(refreshFor({ type }, false).map((step) => step.key)).toEqual([keys.maps]);
    }
  });
});

test("one batch refreshes each list and detail once and still defers hidden views", () => {
  const events = [
    { type: "ask.created", askId: 7 },
    { type: "ask.superseded", askId: 6 },
    { type: "ask.held", askId: 7 },
  ] as const;
  const keysRead = refreshBatch(events, false).map((step) => step.key);
  expect(keysRead).toEqual([
    keys.queue,
    keys.held,
    keys.quick,
    keys.asks,
    keys.projects,
    keys.pushLog,
    keys.ask(7),
    keys.badge,
    keys.ask(6),
  ]);
  expect(refreshBatch(events, true).filter((step) => step.refetch)).toEqual([
    { key: keys.badge, refetch: true },
  ]);
});

test("a creation already in the window needs no second queue read, but a later change does", () => {
  const created = { type: "ask.created", askId: 7 } as const;
  const window = [{ id: 7 }];
  const replay = refreshBatch([created], false, window).map((step) => step.key);
  expect(replay).not.toContain(keys.queue);
  expect(replay).toContain(keys.projects);
  expect(refreshBatch([created], false, [{ id: 6 }]).some((step) => step.key === keys.queue)).toBe(
    true,
  );
  const changed = refreshBatch([created, { type: "ask.answered", askId: 7 }], false, window);
  expect(changed.some((step) => step.key === keys.queue)).toBe(true);
});
