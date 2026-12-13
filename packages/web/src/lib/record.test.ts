import { expect, test } from "bun:test";
import { listBack, noMatch, readRecordFilters, recordHref, rememberList } from "./record.ts";

test("a record address keeps its words, project and state, and old lane and thing become words", () => {
  const filters = { q: "a+b & 100%", project: "game", state: "answered" as const };
  expect(readRecordFilters(recordHref(filters).split("?")[1]!)).toEqual(filters);
  expect(readRecordFilters("lane=terrainislands&thing=terrain-islands&project=p")).toEqual({
    q: "terrainislands terrain-islands",
    project: "p",
    state: undefined,
  });
  expect(readRecordFilters("state=bogus&q=%20")).toEqual({
    q: undefined,
    project: undefined,
    state: undefined,
  });
  expect(recordHref({ q: "  " })).toBe("/record");
});

test("an empty list says which filters left it empty", () => {
  expect(noMatch({})).toBe("No asks yet.");
  expect(noMatch({ q: "settle", project: "game", state: "open" })).toBe(
    "No asks matching “settle” in game that are open.",
  );
});

test("the way back from an ask is the list it was opened from; from a link, FYI for an fyi", () => {
  expect(listBack(true)).toEqual({ href: "/fyi", name: "FYI" });
  expect(listBack()).toEqual({ href: "/record", name: "Record" });
  rememberList("/record?q=fog", "Record");
  expect(listBack(true)).toEqual({ href: "/record?q=fog", name: "Record" });
});
