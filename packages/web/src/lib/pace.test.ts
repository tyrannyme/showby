import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "@showby/protocol";
import { heldAfter, holdLane, NO_EDITS, paceChange, readPace, unholdLane } from "./pace.ts";

describe("the Pace form", () => {
  test("sends only the numbers that changed, and nothing while a field is empty or wrong", () => {
    const settings = { ...DEFAULT_SETTINGS, heldLanes: ["game/*"] };
    expect(paceChange(settings, NO_EDITS)).toEqual({});
    const edits = { ...NO_EDITS, texts: { windowSeconds: "900", picture: "7", page: "60" } };
    expect(paceChange(settings, edits)).toEqual({ windowSeconds: 900, price: { picture: 7 } });
    expect(paceChange(settings, { ...NO_EDITS, texts: { windowSeconds: "" } })).toBeNull();
    expect(paceChange(settings, { ...NO_EDITS, texts: { laneLimit: "0" } })).toBeNull();
    expect(paceChange(settings, { ...NO_EDITS, texts: { laneLimit: "1.5" } })).toBeNull();
    expect(paceChange(settings, { ...NO_EDITS, texts: { unknown: "0" } })).toEqual({
      price: { unknown: 0 },
    });
  });

  test("an empty or invalid field says what it needs", () => {
    expect(readPace("windowSeconds", "")).toEqual({ problem: "Needs a number above 0." });
    expect(readPace("windowSeconds", "0")).toEqual({ problem: "Needs a number above 0." });
    expect(readPace("laneLimit", " ")).toEqual({ problem: "Needs a whole number above 0." });
    expect(readPace("picture", "-1")).toEqual({ problem: "Needs a number of 0 or more." });
    expect(readPace("picture", "0")).toBe(0);
    expect(readPace("notNowMinutes", "45")).toBe(45);
  });

  test("held lanes are edits on the list as it is when saved, so a lane held elsewhere stays", () => {
    let edits = holdLane(NO_EDITS, "web/*");
    edits = unholdLane(edits, "game/*");
    expect(heldAfter(["game/*"], edits)).toEqual(["web/*"]);
    // Meanwhile another device held "art/*".
    expect(heldAfter(["game/*", "art/*"], edits)).toEqual(["art/*", "web/*"]);
    // Holding again what was removed, or removing what was added, undoes the edit.
    expect(holdLane(unholdLane(NO_EDITS, "a/*"), "a/*")).toEqual(NO_EDITS);
    expect(unholdLane(holdLane(NO_EDITS, "a/*"), "a/*")).toEqual(NO_EDITS);
  });
});
