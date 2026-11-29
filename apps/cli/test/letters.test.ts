import { describe, expect, test } from "bun:test";
import type { Letter } from "@showby/protocol";
import { fakeClient, harness, makeLetter } from "./helpers.ts";

describe("answers", () => {
  test("B2: each letter is printed before it is acked", async () => {
    const events: string[] = [];
    const letters = [
      makeLetter(),
      makeLetter({ id: 2, askId: 8, kind: "return", reason: "Too dark", verdict: undefined }),
    ];
    const client = fakeClient(
      {
        inbox: () => ({ letters }),
        ack: (input: { ids: number[] }) => ({ acked: input.ids.length }),
      },
      [],
      events,
    );
    const h = harness(client, { events });
    expect(await h.run(["answers"])).toBe(0);
    expect(events.indexOf("stdout")).toBeGreaterThan(-1);
    expect(events.indexOf("stdout")).toBeLessThan(events.indexOf("call:ack"));
    expect(client.calls.find((c) => c.method === "ack")?.args[0]).toEqual({ ids: [1, 2] });
    expect(h.out()).toContain('ask 7: chose "B"');
    expect(h.out()).toContain("ask 8: returned by the reviewer: Too dark");
  });

  test("B2: when printing fails, nothing is acked", async () => {
    const client = fakeClient({
      inbox: () => ({ letters: [makeLetter()] }),
      ack: () => ({ acked: 1 }),
    });
    const h = harness(client);
    h.ctx.stdout = {
      write: () => {
        throw new Error("broken pipe");
      },
    };
    expect(await h.run(["answers"])).toBe(1);
    expect(client.calls.some((c) => c.method === "ack")).toBe(false);
  });

  test("--peek prints without acking", async () => {
    const client = fakeClient({ inbox: () => ({ letters: [makeLetter()] }) });
    const h = harness(client);
    expect(await h.run(["answers", "--peek"])).toBe(0);
    expect(client.calls.map((c) => c.method)).toEqual(["inbox"]);
  });

  test("an empty inbox prints a plain line and exits 0", async () => {
    const client = fakeClient({ inbox: () => ({ letters: [] }) });
    const h = harness(client);
    expect(await h.run(["answers", "--lane", "other"])).toBe(0);
    expect(h.out()).toBe("no answers yet\n");
    expect(client.calls[0]?.args[0]).toEqual({ project: "test", lane: "other" });
  });

  test("verdicts in words: none, text, custom", async () => {
    const at = "2026-01-01T00:00:00.000Z";
    const letters: Letter[] = [
      makeLetter({ id: 1, verdict: { id: 1, askId: 7, at, answer: { kind: "none" } } }),
      makeLetter({
        id: 2,
        verdict: { id: 2, askId: 7, at, answer: { kind: "text", text: "Use red" } },
      }),
      makeLetter({
        id: 3,
        verdict: {
          id: 3,
          askId: 7,
          at,
          answer: { kind: "custom", control: "p/rate", value: { stars: 4 } },
        },
      }),
    ];
    const client = fakeClient({ inbox: () => ({ letters }), ack: () => ({ acked: 3 }) });
    const h = harness(client);
    await h.run(["answers", "--json"]);
    const out = JSON.parse(h.out()).letters.map((l: { summary: string }) => l.summary);
    expect(out).toEqual([
      "none of these",
      'answered in words: "Use red"',
      'answered with p/rate: {"stars":4}',
    ]);
  });
});

describe("wait", () => {
  test("times out with exit 3", async () => {
    const waits: number[] = [];
    const client = fakeClient({
      inbox: async (input: { wait?: number }) => {
        waits.push(input.wait ?? 0);
        await Bun.sleep(Math.min((input.wait ?? 0) * 1000, 50));
        return { letters: [] };
      },
    });
    const h = harness(client);
    const started = Date.now();
    expect(await h.run(["wait", "--lane", "l", "--timeout", "0.3"])).toBe(3);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(waits.length).toBeGreaterThan(1);
    expect(h.err()).toContain("No answer");
    expect(client.calls.some((c) => c.method === "ack")).toBe(false);
  });

  test("returns the letter when it arrives, then acks", async () => {
    let polls = 0;
    const client = fakeClient({
      inbox: () => ({ letters: ++polls < 3 ? [] : [makeLetter()] }),
      ack: () => ({ acked: 1 }),
    });
    const h = harness(client);
    expect(await h.run(["wait", "--ask", "7", "--lane", "test/lane", "--timeout", "5"])).toBe(0);
    expect(h.out()).toContain('chose "B"');
    expect(client.calls.at(-1)?.method).toBe("ack");
    expect(client.calls[0]?.args[0]).toMatchObject({ lane: "test/lane", ask: 7 });
  });
});
