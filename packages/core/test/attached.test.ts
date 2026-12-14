import { describe, expect, test } from "bun:test";
import type { Actor } from "@showby/protocol";
import { PERSON } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

describe("files attached to an answer", () => {
  test("go with a choice or stand in for the line, kept with their size and kind", () => {
    const r = rig();
    const ask = r.ask({ choices: [{ label: "Keep" }, { label: "Redo" }] }).ask;
    const shot = r.file("mine.png", { blobMime: "image/png" });
    const answered = r.core.answer(PERSON, {
      id: ask.id,
      verdict: { kind: "choice", choice: 1, files: [{ name: shot.name, blob: shot.blob }] },
    });
    expect(answered.verdict?.answer).toEqual({
      kind: "choice",
      choice: 1,
      files: [{ name: "mine.png", blob: shot.blob, mime: "image/png", size: 100, kind: "picture" }],
    });
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter!.verdict?.answer).toEqual(answered.verdict!.answer);

    const plain = r.ask({ thing: "words" }).ask;
    const notes = r.file("notes.txt", { blobMime: "text/plain" });
    const alone = r.core.answer(PERSON, {
      id: plain.id,
      verdict: { kind: "text", files: [{ name: "notes.txt", blob: notes.blob }] },
    });
    expect(alone.state).toBe("answered");
    expect(alone.verdict?.answer).toMatchObject({ kind: "text", files: [{ name: "notes.txt" }] });
  });

  test("a written answer needs a line or a file, and every file must be uploaded first", () => {
    const r = rig();
    const ask = r.ask({}).ask;
    expect(
      refusal(() => r.core.answer(PERSON, { id: ask.id, verdict: { kind: "text" } })).code,
    ).toBe("invalid");
    const missing = refusal(() =>
      r.core.answer(PERSON, {
        id: ask.id,
        verdict: { kind: "text", files: [{ name: "x.png", blob: "a".repeat(64) }] },
      }),
    );
    expect(missing.code).toBe("missing_blob");
    expect(r.core.getAsk(PERSON, { id: ask.id }).ask.state).toBe("open");
  });

  test("reach the agent of the ask's own lane, and every reader, but no other lane's token", () => {
    const r = rig();
    const ask = r.ask({ lane: "art" }).ask;
    const shot = r.file("mine.png", { blobMime: "image/png" });
    const verdict = r.core.answer(PERSON, {
      id: ask.id,
      verdict: { kind: "text", text: "Like this", files: [{ name: "mine.png", blob: shot.blob }] },
    }).verdict!;
    const own: Actor = { scopes: ["ask"], lane: "art" };
    const other: Actor = { scopes: ["ask"], lane: "music" };
    const watcher: Actor = { scopes: ["watch"], lane: "music" };
    expect(r.core.answerFileBlob(own, verdict.id, 0)).toMatchObject({
      blob: shot.blob,
      name: "mine.png",
      mime: "image/png",
      size: 100,
    });
    expect(r.core.answerFileBlob(watcher, verdict.id, 0)?.blob).toBe(shot.blob);
    expect(r.core.answerFileBlob(other, verdict.id, 0)).toBeNull();
    expect(r.core.answerFileBlob(own, verdict.id, 1)).toBeNull();
    expect(r.core.answerFileBlob(own, verdict.id + 1, 0)).toBeNull();
  });
});
