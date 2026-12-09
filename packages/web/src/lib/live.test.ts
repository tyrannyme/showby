import { describe, expect, test } from "bun:test";
import { stepLive } from "./live.ts";

describe("the live socket", () => {
  test("a hidden page keeps its socket; leaving or freezing closes it at once; coming back reconnects and refetches", () => {
    // Being hidden is not a signal at all; only coming back or being put away is.
    expect(stepLive("open", "back")).toEqual({ phase: "open" });
    expect(stepLive("open", "put-away")).toEqual({ phase: "closed", disconnect: true });
    expect(stepLive("closed", "put-away")).toEqual({ phase: "closed" });
    expect(stepLive("closed", "back")).toEqual({ phase: "open", reconnect: true });
  });
});
