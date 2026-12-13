import { describe, expect, test } from "bun:test";
import { PERSON, sameShape } from "../src/index.ts";
import { clip, refusal, rig } from "./helpers.ts";

describe("the same file twice", () => {
  test("a file still waiting in the lane is refused, naming the ask and --after", () => {
    const r = rig();
    const file = r.file("bl-a.mp4", { blobMime: "video/mp4", blobDuration: 12 });
    const first = r.ask({ files: [file], thing: "a" }).ask;
    const error = refusal(() => r.ask({ files: [file], question: "Better now?" }));
    expect(error.code).toBe("conflict");
    expect(error.message).toContain(`"bl-a.mp4" is already in ask ${first.id}`);
    expect(error.hint).toContain(`--after ${first.id}`);
    expect(error.hint).toContain("--again");
  });

  test("--after, the same thing and --again still ask", () => {
    const r = rig();
    const file = r.file("a.png");
    const first = r.ask({ files: [file], thing: "a" }).ask;
    const second = r.ask({ files: [file], thing: "a", after: first.id });
    expect(second.replaced).toEqual([first.id]);
    expect(r.ask({ files: [file], thing: "a" }).replaced).toEqual([second.ask.id]);
    expect(r.ask({ files: [file], thing: "b", again: true }).ask.state).toBe("open");
  });

  test("a waiting ask in another lane or of another kind says to withdraw it first", () => {
    const r = rig();
    const file = r.file("a.png");
    const quick = r.ask({ kind: "quick", files: [file], question: "Keep?" }).ask;
    const error = refusal(() => r.ask({ files: [file, r.file("b.png")], question: "Which?" }));
    expect(error.message).toContain(`ask ${quick.id}`);
    expect(error.hint).toContain(`showby withdraw ${quick.id}`);
    const other = refusal(() => r.ask({ lane: "lane-b", files: [file], kind: "quick" }));
    expect(other.hint).toContain(`showby withdraw ${quick.id}`);
  });

  test("an answer from the last hour counts; an older one, another project or an fyi does not", () => {
    const r = rig();
    const file = r.file("a.png");
    const first = r.ask({ files: [file], thing: "a" }).ask;
    r.advance(2 * 3600);
    r.core.answer(PERSON, { id: first.id, verdict: { kind: "text", text: "Fine" } });
    r.advance(10 * 60);
    const error = refusal(() => r.ask({ files: [file], thing: "a" }));
    expect(error.message).toContain("answered 10 minutes ago");
    expect(error.hint).toContain(`showby show ${first.id}`);
    expect(r.ask({ project: "other", files: [file] }).ask.state).toBe("open");
    expect(r.ask({ kind: "fyi", question: "Shipped: a", files: [file] }).ask.state).toBe("unseen");
    r.advance(51 * 60);
    expect(r.ask({ files: [file], thing: "a" }).ask.state).toBe("open");
  });

  test("a withdrawn or returned ask does not count, so asking again after a return works", () => {
    const r = rig();
    const file = r.file("a.png");
    const gone = r.ask({ files: [file], thing: "a" }).ask;
    r.core.withdraw(PERSON, { id: gone.id });
    r.core.putSettings(PERSON, { heldLanes: ["default/lane-a"] });
    const held = r.ask({ files: [file], thing: "a" }).ask;
    expect(held.state).toBe("held");
    r.core.return(PERSON, { id: held.id, reason: "Frames are black" });
    expect(r.ask({ files: [file], thing: "a" }).ask.state).toBe("held");
  });
});

describe("a run of quick asks", () => {
  const brute = "Blunderbuss Brute: devastating close, weak far?";
  const wide = "Blunderbuss Wide: devastating close, weak far?";

  test("one quick ask per alternative is refused, pointing at one ask with --options", () => {
    const r = rig();
    const a = r.ask({
      kind: "quick",
      question: brute,
      thing: "blunderbuss-a",
      files: [clip(r, 12)],
    });
    r.advance(4);
    const error = refusal(() =>
      r.ask({ kind: "quick", question: wide, thing: "blunderbuss-b", files: [clip(r, 12)] }),
    );
    expect(error.code).toBe("conflict");
    expect(error.message).toContain(`Quick ask ${a.ask.id} asked a question of the same shape`);
    expect(error.hint).toContain(`withdraw ask ${a.ask.id}`);
    expect(error.hint).toContain("--options");
    expect(error.hint).toContain("--again");
  });

  test("the same thing answered a few minutes ago is refused; later, or with --again, it asks", () => {
    const r = rig();
    const first = r.ask({ kind: "quick", question: "Keep the jump?", thing: "jump" }).ask;
    r.core.answer(PERSON, { id: first.id, verdict: { kind: "choice", choice: 1 } });
    r.advance(60);
    const error = refusal(() => r.ask({ kind: "quick", question: "Better now?", thing: "jump" }));
    expect(error.message).toContain('about the same thing, "jump"');
    expect(error.hint).not.toContain("withdraw");
    expect(
      r.ask({ kind: "quick", question: "Better now?", thing: "jump", again: true }).ask.state,
    ).toBe("open");
    r.advance(11 * 60);
    expect(
      r.ask({ kind: "quick", question: "Keep the dash?", thing: "jump" }).replaced,
    ).toHaveLength(1);
  });

  test("unrelated quick asks, other lanes and a replacement of the same thing still ask", () => {
    const r = rig();
    r.ask({ kind: "quick", question: brute, thing: "a" });
    expect(r.ask({ kind: "quick", question: "Is the logo readable at 16 px?" }).ask.state).toBe(
      "open",
    );
    expect(r.ask({ kind: "quick", question: wide, lane: "lane-b" }).ask.state).toBe("open");
    expect(r.ask({ kind: "quick", question: brute, thing: "a" }).replaced).toHaveLength(1);
  });
});

describe("sameShape", () => {
  test("matches one side of a colon, or the same words but one", () => {
    expect(
      sameShape(
        "Blunderbuss Brute: devastating close, weak far?",
        "Blunderbuss Cannon: devastating close, weak far?",
      ),
    ).toBe(true);
    expect(sameShape("Big Red Cannon: too loud?", "Wide: too loud?")).toBe(true);
    expect(sameShape("Jump: too floaty?", "Jump: too fast?")).toBe(true);
    expect(sameShape("Is the red version right?", "Is the blue version right?")).toBe(true);
    expect(sameShape("Keep?", "keep")).toBe(true);
  });

  test("leaves different questions alone", () => {
    expect(sameShape("Keep?", "Redo?")).toBe(false);
    expect(sameShape("Is the logo readable?", "Does the menu feel slow?")).toBe(false);
    expect(sameShape("Ship it: today?", "Merge: now?")).toBe(false);
    expect(sameShape("Is the jump right?", "Is the jump too fast now?")).toBe(false);
  });
});
