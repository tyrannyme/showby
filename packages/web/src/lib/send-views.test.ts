import { describe, expect, test } from "bun:test";
import { sendsViews, toggleSendViews, withViews } from "./send-views.ts";

const opinion = { share: 1, label: "Aris", choice: 0, at: "2026-12-01T00:00:00.000Z" };

describe("sending friends' views with an answer", () => {
  test("ticked by default; unticked, and ticked again, it stays as the person left it", () => {
    expect(sendsViews(41)).toBe(true);
    toggleSendViews(41);
    expect(sendsViews(41)).toBe(false);
    expect(withViews({ id: 41, opinions: [opinion] }, { kind: "none" })).toBe(false);
    toggleSendViews(41);
    expect(withViews({ id: 41, opinions: [opinion] }, { kind: "none" })).toBe(true);
  });

  test("only an answer that writes a letter, on an ask with views, sends them", () => {
    expect(withViews({ id: 42, opinions: [opinion] }, { kind: "not_now" })).toBe(false);
    expect(withViews({ id: 42 }, { kind: "choice", choice: 0 })).toBe(false);
    expect(withViews({ id: 42, opinions: [opinion] }, { kind: "text", text: "Hm" })).toBe(true);
    expect(
      withViews({ id: 42, opinions: [opinion] }, { kind: "custom", control: "p/c", value: 1 }),
    ).toBe(true);
  });
});
