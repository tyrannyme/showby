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
  test("gives the ask id and recovery command when an old server fails to withdraw it", async () => {
    const h = harness(
      fakeClient({
        ask: () => ({ ask: makeAsk(), replaced: [], warnings: [] }),
        withdraw: () => {
          throw new Error("connection lost");
        },
      }),
    );
    expect(await h.run(["fyi", "Deployed"])).toBe(2);
    expect(h.err()).not.toContain("nothing was sent");
    expect(h.err()).toContain("ask 7");
    expect(h.err()).toContain("showby withdraw 7");
  });

  test("showby fyi sends one line as an fyi, with no file needed, or with files", async () => {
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

    // It takes files too, such as a screenshot.
    writeFileSync(join(h.ctx.cwd, "shot.png"), "png");
    expect(await h.run(["fyi", "Level 3 is blocked out", "shot.png"])).toBe(0);
    const shot = client.calls.findLast((c) => c.method === "ask")?.args[0] as AskInput;
    expect(shot.files.map((file) => file.name)).toEqual(["shot.png"]);
  });

  test("a line over 280 characters is refused before anything is sent, and a Showby too old for fyis gets it taken back", async () => {
    const client = fyiClient();
    const h = harness(client);
    expect(await h.run(["fyi", "x".repeat(281)])).toBe(2);
    expect(h.err()).toContain("at most 280");
    expect(client.calls).toEqual([]);
    const old = fyiClient("ask");
    const o = harness(old);
    expect(await o.run(["fyi", "Deployed"])).toBe(2);
    expect(old.calls.map((c) => c.method)).toContain("withdraw");
    expect(o.err()).toContain("too old to take an fyi");
    expect(o.err()).toContain("withdrew ask 7");
  });
});

describe("asking advice", () => {
  test("an ask in words needs choices, goes without files when it has them, and is advised on", async () => {
    const client = fyiClient("ask");
    const h = harness(client);
    expect(await h.run(["ask", "Ship it today?"])).toBe(1);
    expect(h.err()).toContain("--choice Yes --choice No");
    expect(await h.run(["ask", "Ship it today?", "--choice", "Yes", "--choice", "No"])).toBe(0);
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input.files).toEqual([]);

    // Advice comes before sending: a long question, or one with no choices.
    const two = [{ label: "Picture band" }, { label: "Lists first" }];
    expect(askAdvice("Which?", two)).toEqual([]);
    const advice = askAdvice("x".repeat(141), []);
    expect(advice[0]).toContain("141 characters");
    expect(advice[1]).toContain("--choice Yes --choice No");
    // A note that goes through the options one by one is pointed at --about.
    for (const note of [
      "Today it is full. A: a band. B: a strip.",
      "Picture band: small. Lists first: big",
    ])
      expect(askAdvice("Which?", two, note)[0]).toContain("--about");
    expect(askAdvice("Which?", two, "Both keep the lists. I'd pick A.")).toEqual([]);
    // Quoted, so a label with a comma reads as one.
    expect(choiceList({ choices: [{ label: "Yes, relay it" }, { label: "No" }] })).toBe(
      '"Yes, relay it", "No"',
    );
  });
});

describe("files", () => {
  const notes = {
    index: 0,
    name: "notes.txt",
    blob: new Bun.CryptoHasher("sha256").update("sent").digest("hex"),
    size: 4,
    mime: "text/plain",
    kind: "page",
    price: 5,
  };

  test("reserves original and generated names regardless of case", () => {
    expect(savedNames(["take.wav", "take.wav", "0-TAKE.wav"])).toEqual([
      "0-0-take.wav",
      "1-take.wav",
      "0-TAKE.wav",
    ]);
    expect(savedNames(["TAKE.wav", "take.wav"])).toEqual(["0-TAKE.wav", "1-take.wav"]);
  });

  test("without --force a file created during the download is never overwritten", async () => {
    const out = tempDir();
    const path = join(out, "notes.txt");
    const client = fakeClient({
      getAsk: () => ({ ask: makeAsk({ files: [notes] }) }),
      readFile: () => {
        writeFileSync(path, "someone else's notes");
        return new Response("sent");
      },
    });
    const h = harness(client);
    expect(await h.run(["files", "7", "--out", out])).toBe(2);
    expect(readFileSync(path, "utf8")).toBe("someone else's notes");
    expect(h.err()).toContain("--force");
  });

  test("the default download folder also keeps other files unless forced", async () => {
    const h = harness(
      fakeClient({
        getAsk: () => ({ ask: makeAsk({ files: [notes] }) }),
        readFile: () => new Response("sent"),
      }),
    );
    const path = join(h.ctx.cwd, "files", "7", "notes.txt");
    await Bun.write(path, "keep me");
    expect(await h.run(["files", "7"])).toBe(2);
    expect(readFileSync(path, "utf8")).toBe("keep me");
    expect(await h.run(["files", "7", "--force"])).toBe(0);
    expect(readFileSync(path, "utf8")).toBe("sent");
  });

  test("showby files saves each file of an ask as it was sent, under a safe name", async () => {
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
    // Names keep the sent name, made safe on disk.
    expect(savedNames(["a.png", "b.png"])).toEqual(["a.png", "b.png"]);
    expect(savedNames(["x/../y.png", "..hidden"])).toEqual(["x_.._y.png", "_hidden"]);
  });

  test("--out keeps each take when an original name matches a generated name", async () => {
    const names = ["take.wav", "take.wav", "0-take.wav", "0-0-take.wav"];
    const files = names.map((name, index) => ({
      index,
      name,
      blob: String(index),
      size: 1,
      mime: "audio/wav",
      kind: "sound",
      price: 5,
    }));
    const client = fakeClient({
      getAsk: () => ({ ask: makeAsk({ id: 12, files }) }),
      readFile: (_id: number, index: number) => new Response(String(index)),
    });
    const h = harness(client);
    expect(await h.run(["files", "12", "--out", tempDir(), "--json"])).toBe(0);
    const saved: { path: string }[] = JSON.parse(h.out()).files;
    expect(saved.map(({ path }) => readFileSync(path, "utf8"))).toEqual(["0", "1", "2", "3"]);
    expect(saved[2]!.path).toEndWith("0-take.wav");
  });

  test("--out refuses to replace a file with other bytes, unless --force; the same bytes are fine", async () => {
    const sent = "the old notes";
    const sha = new Bun.CryptoHasher("sha256").update(sent).digest("hex");
    const file = { index: 0, name: "notes.txt", blob: sha, size: 13, kind: "page", price: 5 };
    const client = fakeClient({
      getAsk: () => ({ ask: makeAsk({ id: 12, files: [file] as never }) }),
      readFile: () => new Response(sent),
    });
    const out = tempDir();
    writeFileSync(join(out, "notes.txt"), "my current notes");
    const h = harness(client);
    expect(await h.run(["files", "12", "--out", out])).toBe(2);
    expect(h.err()).toContain(`${join(out, "notes.txt")} already exists and differs`);
    expect(h.err()).toContain("--force");
    expect(readFileSync(join(out, "notes.txt"), "utf8")).toBe("my current notes");

    writeFileSync(join(out, "notes.txt"), sent);
    expect(await harness(client).run(["files", "12", "--out", out])).toBe(0);

    writeFileSync(join(out, "notes.txt"), "my current notes");
    expect(await harness(client).run(["files", "12", "--out", out, "--force"])).toBe(0);
    expect(readFileSync(join(out, "notes.txt"), "utf8")).toBe(sent);
  });
});
