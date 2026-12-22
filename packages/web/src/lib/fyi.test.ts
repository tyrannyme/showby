import { describe, expect, test } from "bun:test";
import type { Ask } from "@showby/protocol";
import {
  dayLabel,
  groupFyis,
  headline,
  leadPicture,
  newestUnseen,
  shortLine,
  shownFyis,
} from "./fyi";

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
    createdAt: "2026-12-05T10:00:00Z",
    queuedAt: "2026-12-05T10:00:00Z",
  };
}

describe("the fyi list", () => {
  test("the list shows unseen and seen fyis, not replaced or withdrawn ones, and marks seen up to the newest unseen on screen", () => {
    const list = [fyi(4, "unseen"), fyi(3, "superseded"), fyi(2, "seen"), fyi(1, "withdrawn")];
    expect(shownFyis(list).map((each) => each.id)).toEqual([4, 2]);
    expect(newestUnseen([fyi(4, "seen"), fyi(3, "unseen"), fyi(2, "unseen")])).toBe(3);
    expect(newestUnseen([fyi(2, "seen")])).toBeUndefined();
  });
});

function at(id: number, createdAt: string, lane = "main", project = "game"): Ask {
  return { ...fyi(id, "seen"), createdAt, lane, project };
}

const iso = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).toISOString();

describe("scanning the fyi list", () => {
  test("a short lead before a colon is the headline; a line without one has none", () => {
    expect(headline("Twilight landed: dusk only darkens")).toEqual({
      head: "Twilight landed",
      rest: "dusk only darkens",
    });
    expect(headline("Lane outline, item 2: glow rock's light")).toEqual({
      head: "Lane outline, item 2",
      rest: "glow rock's light",
    });
    expect(headline("Merged the new title screen")).toEqual({
      rest: "Merged the new title screen",
    });
    expect(headline("Deployed at 11:46 to the box")).toEqual({
      rest: "Deployed at 11:46 to the box",
    });
    expect(headline(`${"a".repeat(61)}: rest`).head).toBeUndefined();
    expect(headline("Nothing after: ").head).toBeUndefined();
  });

  test("a row is the headline, or the first sentence of a line without one", () => {
    expect(shortLine("Crafting works: every boss drops its own material")).toBe("Crafting works");
    expect(shortLine("Loads in 0.4 s now. Try it from the town.")).toBe("Loads in 0.4 s now");
    expect(shortLine("Merged the new title screen")).toBe("Merged the new title screen");
  });

  test("a block's picture is its newest: a picture, or a clip that has a still", () => {
    const file = (kind: string, poster?: string) =>
      ({
        name: "f",
        mime: "x/y",
        kind,
        size: 1,
        sha256: "a",
        poster,
      }) as unknown as Ask["files"][0];
    const words = fyi(4, "seen");
    const bare = { ...fyi(3, "seen"), files: [file("clip"), file("sound")] };
    const clip = { ...fyi(2, "seen"), files: [file("page"), file("clip", "still")] };
    const picture = { ...fyi(1, "seen"), files: [file("picture")] };
    expect(leadPicture([words, bare, clip, picture])).toEqual({ ask: clip, index: 1 });
    expect(leadPicture([words, bare])).toBeUndefined();
  });

  test("groups by day, then one block per project, the latest first; another year says its year", () => {
    const now = new Date(2026, 11, 6, 18, 0).getTime();
    const days = groupFyis(
      [
        at(6, iso(6, 12)),
        at(5, iso(6, 11), "main", "site"),
        at(4, iso(6, 10), "lane/outline"),
        at(2, iso(5, 12)),
        at(1, iso(2, 12)),
      ],
      now,
    );
    expect(days.map((day) => day.label)).toEqual(["Today", "Yesterday", "Dec 2"]);
    expect(
      days[0]!.blocks.map((block) => [block.project, block.asks.map((ask) => ask.id)]),
    ).toEqual([
      ["game", [6, 4]],
      ["site", [5]],
    ]);
    const january = new Date(2026, 0, 3, 12, 0).getTime();
    expect(dayLabel(new Date(2025, 11, 30, 12, 0).toISOString(), january)).toBe("Dec 30, 2025");
  });
});
