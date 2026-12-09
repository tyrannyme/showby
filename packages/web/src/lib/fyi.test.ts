import { describe, expect, test } from "bun:test";
import type { Ask } from "@showby/protocol";
import { dayLabel, groupFyis, headline, newestUnseen, shownFyis, timeOfDay } from "./fyi";

function fyi(id: number, state: Ask["state"]): Ask {
  return {
    id,
    kind: "fyi",
    project: "game",
    lane: "main",
    question: `Step ${id} done.`,
    choices: [],
    files: [],
    state,
    price: 0,
    createdAt: "2026-12-05T10:00:00Z",
    queuedAt: "2026-12-05T10:00:00Z",
  };
}

describe("the fyi list", () => {
  test("F3: shows unseen and seen fyis, not replaced or withdrawn ones", () => {
    const list = [fyi(4, "unseen"), fyi(3, "superseded"), fyi(2, "seen"), fyi(1, "withdrawn")];
    expect(shownFyis(list).map((each) => each.id)).toEqual([4, 2]);
  });

  test("F3: marks seen up to the newest unseen fyi on screen", () => {
    expect(newestUnseen([fyi(4, "seen"), fyi(3, "unseen"), fyi(2, "unseen")])).toBe(3);
    expect(newestUnseen([fyi(2, "seen")])).toBeUndefined();
  });
});

function at(id: number, createdAt: string, lane = "main", project = "game"): Ask {
  return { ...fyi(id, "seen"), createdAt, lane, project };
}

describe("scanning the fyi list", () => {
  test("F4: a short lead before a colon is the headline", () => {
    expect(headline("Twilight landed: dusk only darkens")).toEqual({
      head: "Twilight landed",
      rest: "dusk only darkens",
    });
    expect(headline("Lane outline, item 2: glow rock's light")).toEqual({
      head: "Lane outline, item 2",
      rest: "glow rock's light",
    });
  });

  test("F4: a line with no short lead has no headline", () => {
    expect(headline("Merged the new title screen")).toEqual({
      rest: "Merged the new title screen",
    });
    expect(headline("Deployed at 11:46 to the box")).toEqual({
      rest: "Deployed at 11:46 to the box",
    });
    expect(headline(`${"a".repeat(61)}: rest`).head).toBeUndefined();
    expect(headline("Nothing after: ").head).toBeUndefined();
  });

  test("F4: groups by day, then by runs of one lane, keeping time order", () => {
    const now = new Date(2026, 11, 6, 18, 0).getTime();
    const iso = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).toISOString();
    const days = groupFyis(
      [
        at(6, iso(6, 12)),
        at(5, iso(6, 11)),
        at(4, iso(6, 10), "lane/outline"),
        at(3, iso(6, 9)),
        at(2, iso(5, 12)),
        at(1, iso(2, 12)),
      ],
      now,
    );
    expect(days.map((day) => day.label)).toEqual(["Today", "Yesterday", "Dec 2"]);
    expect(days[0]!.runs.map((run) => [run.lane, run.asks.map((ask) => ask.id)])).toEqual([
      ["main", [6, 5]],
      ["lane/outline", [4]],
      ["main", [3]],
    ]);
  });

  test("F4: a day in another year says its year", () => {
    const now = new Date(2026, 0, 3, 12, 0).getTime();
    expect(dayLabel(new Date(2025, 11, 30, 12, 0).toISOString(), now)).toBe("Dec 30, 2025");
  });

  test("F4: a row shows its local time of day", () => {
    expect(timeOfDay(new Date(2026, 11, 6, 9, 47).toISOString())).toBe("09:47");
  });
});
