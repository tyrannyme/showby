import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AskInput, ShowbyError } from "@showby/protocol";
import { sha256File } from "../src/commands/ask.ts";
import { listWaiting, takeLock } from "../src/waker/store.ts";
import { fakeClient, harness, makeAsk, tempDir } from "./helpers.ts";

function files(names: Record<string, string>): string {
  const dir = tempDir();
  for (const [name, body] of Object.entries(names)) writeFileSync(join(dir, name), body);
  return dir;
}

function askClient(held: Set<string> = new Set()) {
  return fakeClient({
    hasBlob: (sha: string) => held.has(sha),
    putBlob: (sha: string) => ({ sha256: sha, size: 1 }),
    ask: (input: AskInput) => ({
      ask: makeAsk({
        lane: input.lane,
        question: input.question,
        choices: input.choices ?? [],
      }),
      replaced: [],
      warnings: [],
    }),
  });
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("ask", () => {
  test("hashes a file with SHA-256 by streaming", async () => {
    const dir = files({ "a.txt": "hello" });
    expect(await sha256File(join(dir, "a.txt"))).toBe(sha("hello"));
  });

  test("uploads only the files the server lacks, then asks", async () => {
    const cwd = files({ "a.png": "aaa", "b.png": "bbb" });
    const client = askClient(new Set([sha("aaa")]));
    const h = harness(client, { cwd });
    expect(await h.run(["ask", "Which?", "a.png", "b.png", "--thing", "logo"])).toBe(0);
    const puts = client.calls.filter((c) => c.method === "putBlob").map((c) => c.args[0]);
    expect(puts).toEqual([sha("bbb")]);
    const order = client.calls.map((c) => c.method);
    expect(order.indexOf("ask")).toBeGreaterThan(order.lastIndexOf("putBlob"));
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input.files.map((f) => f.blob)).toEqual([sha("aaa"), sha("bbb")]);
    expect(input).toMatchObject({
      project: "test",
      lane: "lane",
      thing: "logo",
      question: "Which?",
    });
    expect(h.out()).toContain("ask 7 is open");
  });

  test("--options makes each file a choice labelled A, B, C, and --choice adds named ones", async () => {
    const cwd = files({ "1.png": "1", "2.png": "2", "3.png": "3" });
    const client = askClient();
    const h = harness(client, { cwd });
    const code = await h.run([
      "ask",
      "Pick",
      "1.png",
      "2.png",
      "3.png",
      "--options",
      "--choice",
      "Neither",
    ]);
    expect(code).toBe(0);
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input.choices).toEqual([
      { label: "A", file: 0 },
      { label: "B", file: 1 },
      { label: "C", file: 2 },
      { label: "Neither" },
    ]);
  });

  test("--label values name the options in order", async () => {
    const cwd = files({ "1.png": "1", "2.png": "2" });
    const client = askClient();
    const h = harness(client, { cwd });
    await h.run([
      "ask",
      "Pick",
      "1.png",
      "2.png",
      "--options",
      "--label",
      "warm",
      "--label",
      "cool",
    ]);
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input.choices).toEqual([
      { label: "warm", file: 0 },
      { label: "cool", file: 1 },
    ]);
    expect(input.files.map((f) => f.label)).toEqual(["warm", "cool"]);
  });

  test("A3: a full lane prints the server's message and hint and exits 2", async () => {
    const cwd = files({ "a.png": "a" });
    const client = fakeClient({
      hasBlob: () => true,
      ask: () => {
        throw new ShowbyError("lane_full", "Lane is full.", { hint: "Withdraw one first." });
      },
    });
    const h = harness(client, { cwd });
    expect(await h.run(["ask", "Q", "a.png", "--thing", "t"])).toBe(2);
    expect(h.err()).toContain("Lane is full.");
    expect(h.err()).toContain("Withdraw one first.");
  });

  test("B5: the wake command never appears in any request", async () => {
    const cwd = files({ "a.png": "a" });
    const client = askClient();
    const h = harness(client, { cwd });
    const command = "notify-agent --secret-marker-8231";
    expect(await h.run(["ask", "Q", "a.png", "--thing", "t", "--wake", command])).toBe(0);
    expect(JSON.stringify(client.calls)).not.toContain("secret-marker-8231");
    const wakes = listWaiting(h.ctx.env.SHOWBY_HOME as string);
    expect(wakes.map((w) => w.wake.command)).toEqual([command]);
    expect(wakes[0]?.wake).toMatchObject({ askId: 7, project: "test", lane: "lane", cwd });
  });

  test("B3: ask --wake on a remote Showby starts a background waker when none is running", async () => {
    const cwd = files({ "a.png": "a" });
    const h = harness(askClient(), {
      cwd,
      env: { SHOWBY_URL: "http://showby.example.test:4747", SHOWBY_TOKEN: "t" },
    });
    const started: string[][] = [];
    h.ctx.background = (args) => void started.push(args);
    expect(await h.run(["ask", "Q", "a.png", "--wake", "true"])).toBe(0);
    expect(started).toEqual([["waker"]]);
    expect(h.err()).toContain("Started a waker in the background");
    expect(listWaiting(h.ctx.env.SHOWBY_HOME as string)[0]?.wake.server).toBe(
      "http://showby.example.test:4747",
    );

    // With a waker already holding the lock, no second one starts.
    const release = takeLock(h.ctx.env.SHOWBY_HOME as string);
    expect(await h.run(["ask", "Q", "a.png", "--wake", "true"])).toBe(0);
    expect(started).toHaveLength(1);
    release?.();
  });

  test("--json prints the result as JSON on stdout and warnings on stderr", async () => {
    const cwd = files({ "a.png": "a" });
    const client = fakeClient({
      hasBlob: () => true,
      ask: () => ({ ask: makeAsk(), replaced: [], warnings: ["no thing"] }),
    });
    const h = harness(client, { cwd });
    expect(await h.run(["ask", "Q", "a.png", "--json"])).toBe(0);
    expect(JSON.parse(h.out()).ask.id).toBe(7);
    expect(h.err()).toContain("warning: no thing");
  });
});
