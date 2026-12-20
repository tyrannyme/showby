import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "@showby/protocol";
import { heldAfter, holdLane, limitChange, NO_EDITS, readLimit, unholdLane } from "./limits.ts";

describe("the Limits form", () => {
  test("sends only the numbers that changed, and nothing while a field is empty or wrong", () => {
    const settings = { ...DEFAULT_SETTINGS, heldLanes: ["game/*"] };
    expect(limitChange(settings, NO_EDITS)).toEqual({});
    const edits = { ...NO_EDITS, texts: { laneLimit: "6", quickLimit: "100" } };
    expect(limitChange(settings, edits)).toEqual({ laneLimit: 6 });
    expect(limitChange(settings, { ...NO_EDITS, texts: { notNowMinutes: "" } })).toBeNull();
    expect(limitChange(settings, { ...NO_EDITS, texts: { laneLimit: "0" } })).toBeNull();
    expect(limitChange(settings, { ...NO_EDITS, texts: { laneLimit: "1.5" } })).toBeNull();
  });

  test("an empty or invalid field says what it needs", () => {
    expect(readLimit("laneLimit", " ")).toEqual({ problem: "Needs a whole number above 0." });
    expect(readLimit("notNowMinutes", "0")).toEqual({
      problem: "Needs a number above 0, at most 525600.",
    });
    expect(readLimit("notNowMinutes", "45")).toBe(45);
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
