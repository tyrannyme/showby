import { describe, expect, test } from "bun:test";
import { syncPlan, turnOnPlan } from "./push-sync.ts";

describe("turning notifications on", () => {
  test("N1: with nothing held, one subscribe and nothing unsubscribed", () => {
    expect(turnOnPlan(null, false)).toEqual({ unsubscribe: false, subscribe: true });
  });

  test("N1: a usable subscription is registered as it is: no replacement", () => {
    expect(turnOnPlan({ endpoint: "a", keyMatches: true }, false)).toEqual({
      unsubscribe: false,
      subscribe: false,
    });
  });

  test("N1: one made for another key, or found gone, is replaced once", () => {
    for (const plan of [
      turnOnPlan({ endpoint: "a", keyMatches: false }, false),
      turnOnPlan({ endpoint: "a", keyMatches: true }, true),
    ]) {
      expect(plan).toEqual({ unsubscribe: true, subscribe: true });
    }
  });
});

describe("checking the subscription on load and after turning on", () => {
  test("N1: what the browser holds is what was registered, and the server has it: nothing to do", () => {
    expect(syncPlan({ held: "a", sent: "a", server: "live" })).toEqual({});
    expect(syncPlan({ held: "a", sent: "a", server: "unknown" })).toEqual({});
    expect(syncPlan({ held: null, sent: null, server: "unknown" })).toEqual({});
  });

  test("N1: a different subscription in the browser is registered and the old one removed", () => {
    expect(syncPlan({ held: "b", sent: "a", server: "live" })).toEqual({
      register: true,
      forget: "a",
    });
    // Held but never registered from this page, such as after the worker resubscribed.
    expect(syncPlan({ held: "b", sent: null, server: "unknown" })).toEqual({ register: true });
  });

  test("N1: a subscription the server found gone is dropped here too, so the page offers to turn on", () => {
    expect(syncPlan({ held: "a", sent: "a", server: "gone" })).toEqual({ drop: true, forget: "a" });
  });

  test("N1: one removed from the server on purpose leaves this device off", () => {
    expect(syncPlan({ held: "a", sent: "a", server: "absent" })).toEqual({ drop: true });
  });

  test("N1: nothing in the browser any more: the server forgets what was registered", () => {
    expect(syncPlan({ held: null, sent: "a", server: "live" })).toEqual({ forget: "a" });
  });
});
