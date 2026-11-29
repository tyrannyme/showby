import { describe, expect, test } from "bun:test";
import { type AskInput, ShowbyError } from "@showby/protocol";
import { TRY_QUESTION, TRY_THING, sampleTake } from "../src/commands/try.ts";
import { fakeClient, harness, makeAsk, makeLetter } from "./helpers.ts";

function tryClient(extra: Record<string, (...args: never[]) => unknown> = {}) {
  const held = new Set<string>();
  return fakeClient({
    hasBlob: (sha: string) => held.has(sha),
    putBlob: (sha: string) => {
      held.add(sha);
      return { sha256: sha, size: 1 };
    },
    ask: (input: AskInput) => ({
      ask: makeAsk({
        id: 3,
        project: input.project,
        lane: input.lane,
        question: input.question,
        thing: input.thing,
        choices: input.choices ?? [],
      }),
      replaced: [],
      warnings: [],
    }),
    ...extra,
  });
}

describe("try", () => {
  test("U1: the sample take is three well-formed SVG pictures, the same every time", () => {
    const take = sampleTake();
    expect(take.map((each) => each.name)).toEqual(["picture.svg", "clip.svg", "sound.svg"]);
    for (const { svg } of take) {
      expect(
        svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"'),
      ).toBe(true);
      expect(svg.trimEnd().endsWith("</svg>")).toBe(true);
      expect(svg).not.toMatch(/<script|href=|&(?!amp;|lt;|gt;|quot;)/);
    }
    expect(sampleTake()).toEqual(take);
  });

  test("U1: a first ask with nothing to hand: three options, a thing, and where to answer", async () => {
    const client = tryClient();
    const h = harness(client);
    expect(await h.run(["try"])).toBe(0);
    const puts = client.calls.filter((c) => c.method === "putBlob");
    expect(puts).toHaveLength(3);
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input).toMatchObject({
      project: "test",
      lane: "lane",
      question: TRY_QUESTION,
      thing: TRY_THING,
      choices: [
        { label: "A", file: 0 },
        { label: "B", file: 1 },
        { label: "C", file: 2 },
      ],
    });
    expect(input.files.map((file) => [file.name, file.mime])).toEqual([
      ["picture.svg", "image/svg+xml"],
      ["clip.svg", "image/svg+xml"],
      ["sound.svg", "image/svg+xml"],
    ]);
    expect(h.out()).toContain("ask 3 is open");
    expect(h.out()).toContain("Answer it at http://127.0.0.1:4747");
    expect(h.out()).toContain("showby wait --ask 3");
    expect(h.out()).toContain("showby answers");
  });

  test("U1: running it again sends the same thing, so it replaces the earlier sample", async () => {
    const client = tryClient();
    const h = harness(client);
    await h.run(["try"]);
    await h.run(["try", "--project", "elsewhere", "--lane", "trial"]);
    const asks = client.calls.filter((c) => c.method === "ask").map((c) => c.args[0] as AskInput);
    expect(asks.map((each) => each.thing)).toEqual([TRY_THING, TRY_THING]);
    expect(asks[1]).toMatchObject({ project: "elsewhere", lane: "trial" });
    // The bytes are the same, so the second run uploads nothing.
    expect(client.calls.filter((c) => c.method === "putBlob")).toHaveLength(3);
  });

  test("U1: --wait waits for the answer to that ask and prints it", async () => {
    const client = tryClient({
      inbox: () => ({ letters: [makeLetter({ askId: 3, question: TRY_QUESTION })] }),
      ack: () => ({ acked: 1 }),
    });
    const h = harness(client);
    expect(await h.run(["try", "--wait"])).toBe(0);
    const inbox = client.calls.find((c) => c.method === "inbox")?.args[0];
    expect(inbox).toMatchObject({ project: "test", lane: "lane", ask: 3 });
    expect(h.out()).toContain("Waiting for the answer here.");
    expect(h.out()).toContain('ask 3: chose "B"');
  });

  test("U1: --json prints the ask and the page's address for a program", async () => {
    const h = harness(tryClient(), { env: { SHOWBY_URL: "http://127.0.0.1:4848" } });
    expect(await h.run(["try", "--json"])).toBe(0);
    const out = JSON.parse(h.out()) as { ask: { id: number }; page: string };
    expect(out.ask.id).toBe(3);
    expect(out.page).toBe("http://127.0.0.1:4848");
  });

  test("U1: with nothing listening on a loopback SHOWBY_URL, it starts Showby on that port", async () => {
    let up = false;
    const client = tryClient({
      me: () => {
        if (!up) throw new ShowbyError("unreachable", "nothing there");
        return { open: true, scopes: [] };
      },
    });
    const h = harness(client, { env: { SHOWBY_URL: "http://127.0.0.1:4848" } });
    const started: string[][] = [];
    h.ctx.background = (args) => {
      started.push(args);
      up = true;
    };
    expect(await h.run(["try"])).toBe(0);
    expect(started).toEqual([["serve", "--port", "4848"]]);
    expect(h.err()).toContain("started in the background on port 4848");
  });

  test("U1: when another program holds the port, it says so and names another port", async () => {
    const client = tryClient({
      me: () => {
        throw new ShowbyError("internal", "Showby refused the request (status 501, internal).");
      },
    });
    const h = harness(client);
    const started: string[][] = [];
    h.ctx.background = (args) => void started.push(args);
    expect(await h.run(["try"])).toBe(1);
    expect(started).toEqual([]);
    expect(h.err()).toContain("Something answers at port 4747");
    expect(h.err()).toContain("showby login http://127.0.0.1:4757");
  });
});
