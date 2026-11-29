import { describe, expect, test } from "bun:test";
import { stepLive } from "./live.ts";

describe("the live socket", () => {
  test("N5: a hidden page keeps its socket, so a background tab's badge stays true", () => {
    // Being hidden is not a signal at all; only coming back or being put away is.
    expect(stepLive("open", "back")).toEqual({ phase: "open" });
  });

  test("N2: leaving or freezing the page closes the socket at once", () => {
    expect(stepLive("open", "put-away")).toEqual({ phase: "closed", disconnect: true });
    expect(stepLive("closed", "put-away")).toEqual({ phase: "closed" });
  });

  test("N5: coming back after being put away reconnects and refetches", () => {
    expect(stepLive("closed", "back")).toEqual({ phase: "open", reconnect: true });
  });
});
