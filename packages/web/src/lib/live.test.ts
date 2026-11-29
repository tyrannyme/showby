import { describe, expect, test } from "bun:test";
import { initialPhase, type LivePhase, type LiveSignal, stepLive } from "./live.ts";

function run(phase: LivePhase, signals: LiveSignal[]): LivePhase {
  return signals.reduce((at, signal) => stepLive(at, signal).phase, phase);
}

describe("the live socket", () => {
  test("N2: a hidden page stops counting as looking", () => {
    expect(stepLive("open", "hidden")).toEqual({ phase: "grace", startGrace: true });
    expect(stepLive("grace", "grace-over")).toEqual({ phase: "closed", disconnect: true });
    expect(run("open", ["hidden", "grace-over"])).toBe("closed");
  });

  test("N2: switching tabs for a moment keeps the socket", () => {
    expect(stepLive("grace", "visible")).toEqual({ phase: "open", cancelGrace: true });
    expect(run("open", ["hidden", "visible", "hidden", "visible"])).toBe("open");
    // A timer that fires after the page came back does nothing.
    expect(stepLive("open", "grace-over")).toEqual({ phase: "open" });
  });

  test("N2: leaving or freezing the page closes the socket at once", () => {
    expect(stepLive("open", "put-away")).toEqual({ phase: "closed", disconnect: true });
    expect(stepLive("grace", "put-away")).toEqual({
      phase: "closed",
      cancelGrace: true,
      disconnect: true,
    });
  });

  test("N2: nothing reopens the socket while hidden; coming back reconnects and refetches", () => {
    for (const signal of ["hidden", "grace-over", "put-away"] as const) {
      expect(stepLive("closed", signal)).toEqual({ phase: "closed" });
    }
    expect(stepLive("closed", "visible")).toEqual({ phase: "open", reconnect: true });
  });

  test("N2: a page that starts hidden does not open the socket", () => {
    expect(initialPhase("hidden")).toBe("closed");
    expect(initialPhase("visible")).toBe("open");
  });
});
