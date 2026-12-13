import { describe, expect, test } from "bun:test";
import { PERSON } from "../src/index.ts";
import { clip, refusal, rig } from "./helpers.ts";

describe("quick asks", () => {
  test("a quick ask is Yes or No by default, out of the window, in its own line, and answered like any ask", () => {
    const r = rig();
    const big = r.ask({ files: [clip(r, 900)], thing: "big" }).ask;
    const first = r.ask({ kind: "quick", question: "Readable?", thing: "icon" }).ask;
    r.advance(1);
    const second = r.ask({ kind: "quick", question: "Keep?", files: [] }).ask;
    expect(first).toMatchObject({ kind: "quick", state: "open", place: "window" });
    expect(first.choices).toEqual([{ label: "Yes" }, { label: "No" }]);
    const queue = r.core.queue(PERSON, undefined);
    expect(queue.window.map((a) => a.id)).toEqual([big.id]);
    expect(queue.quick).toBe(2);
    expect(r.core.quick(PERSON, undefined).asks.map((a) => a.id)).toEqual([first.id, second.id]);

    r.core.answer(PERSON, { id: first.id, verdict: { kind: "not_now" } });
    r.core.answer(PERSON, { id: second.id, verdict: { kind: "choice", choice: 1 } });
    expect(r.core.quick(PERSON, undefined).asks).toEqual([]);
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter).toMatchObject({ askId: second.id, choiceLabel: "No" });
  });

  test("a quick ask has its own limit and never replaces an ordinary ask", () => {
    const r = rig();
    for (let i = 0; i < 4; i++) r.ask({ thing: `ask-${i}` });
    r.core.putSettings(PERSON, { quickLimit: 2 });
    r.ask({ kind: "quick", thing: "ask-0" });
    r.ask({ kind: "quick", thing: "b", again: true });
    const full = refusal(() => r.ask({ kind: "quick", thing: "c", again: true }));
    expect(full.code).toBe("lane_full");
    expect(full.hint).toContain("quickLimit");
    expect(r.ask({ kind: "quick", thing: "b", again: true }).replaced).toHaveLength(1);
    expect(r.core.queue(PERSON, undefined).window).toHaveLength(4);
  });

  test("a quick ask is short: one picture or a short clip, no note, two short choices", () => {
    const r = rig();
    const refused = (input: Parameters<typeof r.ask>[0]) =>
      refusal(() => r.ask({ kind: "quick", ...input })).message;
    expect(refused({ question: "x".repeat(101) })).toContain("101");
    expect(refused({ note: "more" })).toContain("note");
    expect(refused({ files: [r.file("a.png"), r.file("b.png")] })).toContain("one file");
    expect(refused({ files: [r.file("p.html", { blobMime: "text/html" })] })).toContain("page");
    expect(refused({ files: [clip(r, 16)] })).toContain("15 s");
    expect(refused({ files: [r.file("c.mp4", { blobMime: "video/mp4" })] })).toContain("length");
    expect(refused({ choices: [{ label: "Only" }] })).toContain("two");
    expect(refused({ choices: [{ label: "x".repeat(25) }, { label: "No" }] })).toContain("24");
    expect(
      refused({ choices: [{ label: "Yes", description: "Ship" }, { label: "No" }] }),
    ).toContain("description");
    const ok = r.ask({
      kind: "quick",
      files: [clip(r, 15)],
      choices: [{ label: "Keep" }, { label: "Redo" }],
    });
    expect(ok.ask.choices.map((c) => c.label)).toEqual(["Keep", "Redo"]);
  });
});
