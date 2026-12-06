import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AskInput } from "@showby/protocol";
import { askAdvice } from "../src/commands/ask.ts";
import { savedNames } from "../src/commands/asks.ts";
import { choiceList } from "../src/print.ts";
import { fakeClient, harness, makeAsk, tempDir } from "./helpers.ts";

function fyiClient(kind: "ask" | "fyi" = "fyi") {
  return fakeClient({
    hasBlob: () => false,
    putBlob: (sha: string) => ({ sha256: sha, size: 1 }),
    ask: (input: AskInput) => ({
      ask: makeAsk({
        kind,
        question: input.question,
        state: kind === "fyi" ? "unseen" : "open",
        place: undefined,
      }),
      replaced: [],
      warnings: [],
    }),
    withdraw: () => makeAsk({ state: "withdrawn" }),
  });
}

describe("fyi", () => {
  test("F1: showby fyi sends one line as an fyi, with no file needed", async () => {
    const client = fyiClient();
    const h = harness(client);
    expect(await h.run(["fyi", "Merged the title screen", "--thing", "title"])).toBe(0);
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input).toMatchObject({
      kind: "fyi",
      question: "Merged the title screen",
      thing: "title",
      files: [],
    });
    expect(h.out()).toContain("fyi 7 is posted");
    expect(h.err()).toBe("");
  });

  test("F1: showby fyi takes files, such as a screenshot", async () => {
    const cwd = tempDir();
    writeFileSync(join(cwd, "shot.png"), "png");
    const client = fyiClient();
    const h = harness(client, { cwd });
    expect(await h.run(["fyi", "Level 3 is blocked out", "shot.png"])).toBe(0);
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input.files.map((file) => file.name)).toEqual(["shot.png"]);
  });

  test("F2: a line over 280 characters is refused before anything is sent", async () => {
    const client = fyiClient();
    const h = harness(client);
    expect(await h.run(["fyi", "x".repeat(281)])).toBe(2);
    expect(h.err()).toContain("at most 280");
    expect(client.calls).toEqual([]);
  });

  test("F1: a Showby too old for fyis gets the ask taken back, and says so", async () => {
    const client = fyiClient("ask");
    const h = harness(client);
    expect(await h.run(["fyi", "Deployed"])).toBe(2);
    expect(client.calls.map((c) => c.method)).toContain("withdraw");
    expect(h.err()).toContain("too old to take an fyi");
  });
});

describe("asking advice", () => {
  test("A10: an ask in words needs choices, and goes without files when it has them", async () => {
    const client = fyiClient("ask");
    const h = harness(client);
    expect(await h.run(["ask", "Ship it today?"])).toBe(1);
    expect(h.err()).toContain("--choice Yes --choice No");
    expect(await h.run(["ask", "Ship it today?", "--choice", "Yes", "--choice", "No"])).toBe(0);
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input.files).toEqual([]);
  });

  test("warns about a long question and about an ask with no choices", () => {
    expect(askAdvice("Which?", 2)).toEqual([]);
    const advice = askAdvice("x".repeat(141), 0);
    expect(advice[0]).toContain("141 characters");
    expect(advice[1]).toContain("--choice Yes --choice No");
  });

  test("choices are quoted, so a label with a comma reads as one", () => {
    expect(choiceList([{ label: "Yes, relay it" }, { label: "No" }])).toBe('"Yes, relay it", "No"');
  });
});

describe("files", () => {
  test("A11: showby files saves each file of an ask as it was sent", async () => {
    const out = tempDir();
    const client = fakeClient({
      getAsk: () => ({
        ask: makeAsk({
          id: 12,
          files: [
            {
              index: 0,
              name: "a.png",
              blob: "1",
              size: 1,
              mime: "image/png",
              kind: "picture",
              price: 5,
            },
            {
              index: 1,
              name: "a.png",
              blob: "2",
              size: 1,
              mime: "image/png",
              kind: "picture",
              price: 5,
            },
          ],
        }),
        verdicts: [],
        history: [],
        takes: [12],
      }),
      readFile: (_id: number, index: number) => new Response(`bytes ${index}`),
    });
    const h = harness(client);
    expect(await h.run(["files", "12", "--out", out, "--project", "ignored"])).toBe(0);
    expect(readFileSync(join(out, "0-a.png"), "utf8")).toBe("bytes 0");
    expect(readFileSync(join(out, "1-a.png"), "utf8")).toBe("bytes 1");
    expect(h.out()).toContain("saved 2 files of ask 12");
  });

  test("A11: saved names keep the sent name, safe on disk", () => {
    expect(savedNames(["a.png", "b.png"])).toEqual(["a.png", "b.png"]);
    expect(savedNames(["x/../y.png", "..hidden"])).toEqual(["x_.._y.png", "_hidden"]);
  });
});
