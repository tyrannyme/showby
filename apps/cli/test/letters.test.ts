import { describe, expect, test } from "bun:test";
import type { Letter } from "@showby/protocol";
import { fakeClient, harness, makeAsk, makeLetter } from "./helpers.ts";

describe("answers", () => {
  test("each letter is printed before it is acked, and when printing fails nothing is acked", async () => {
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

    const broken = fakeClient({ inbox: () => ({ letters }), ack: () => ({ acked: 2 }) });
    const b = harness(broken);
    b.ctx.stdout = {
      write: () => {
        throw new Error("broken pipe");
      },
    };
    expect(await b.run(["answers"])).toBe(1);
    expect(broken.calls.some((c) => c.method === "ack")).toBe(false);
  });

  test("--peek prints without acking, an empty inbox says so, and --json gives each verdict in words", async () => {
    const peek = fakeClient({ inbox: () => ({ letters: [makeLetter()] }) });
    expect(await harness(peek).run(["answers", "--peek"])).toBe(0);
    expect(peek.calls.map((c) => c.method)).toEqual(["inbox"]);

    const empty = fakeClient({ inbox: () => ({ letters: [] }) });
    const h = harness(empty);
    expect(await h.run(["answers", "--lane", "other"])).toBe(0);
    expect(h.out()).toBe("no answers yet\n");
    expect(empty.calls[0]?.args[0]).toEqual({ project: "test", lane: "other" });

    const at = "2026-01-01T00:00:00.000Z";
    const verdict = (id: number, answer: object) =>
      makeLetter({ id, verdict: { id, askId: 7, at, answer } as Letter["verdict"] });
    const letters: Letter[] = [
      verdict(1, { kind: "none" }),
      verdict(2, { kind: "text", text: "Use red" }),
      verdict(3, { kind: "custom", control: "p/rate", value: { stars: 4 } }),
    ];
    const words = harness(fakeClient({ inbox: () => ({ letters }), ack: () => ({ acked: 3 }) }));
    await words.run(["answers", "--json"]);
    expect(JSON.parse(words.out()).letters.map((l: { summary: string }) => l.summary)).toEqual([
      "none of these",
      'answered in words: "Use red"',
      'answered with p/rate: {"stars":4}',
    ]);
  });
});

/** An inbox that holds a long-poll a little, as a server does, and has a letter from the `at`th poll. */
function holding(at: number, letter = makeLetter()) {
  let polls = 0;
  return async (input: { wait?: number }) => {
    await Bun.sleep(Math.min((input.wait ?? 0) * 1000, 110));
    return { letters: ++polls >= at ? [letter] : [] };
  };
}

describe("wait", () => {
  test("times out with exit 3, acking nothing", async () => {
    const client = fakeClient({ inbox: holding(Infinity) });
    const h = harness(client);
    const started = Date.now();
    expect(await h.run(["wait", "--lane", "l", "--timeout", "0.3"])).toBe(3);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(client.calls.filter((c) => c.method === "inbox").length).toBeGreaterThan(1);
    expect(h.err()).toContain("No answer for lane test/l within 0.3 seconds.");
    expect(client.calls.some((c) => c.method === "ack")).toBe(false);
  });

  test("returns the letter when it arrives, then acks; --ask waits in the ask's own project and lane", async () => {
    const client = fakeClient({ inbox: holding(2), ack: () => ({ acked: 1 }) });
    const h = harness(client);
    expect(await h.run(["wait", "--ask", "7", "--lane", "test/lane", "--timeout", "5"])).toBe(0);
    expect(h.out()).toContain('chose "B"');
    expect(client.calls.at(-1)?.method).toBe("ack");
    expect(client.calls[0]?.args[0]).toMatchObject({ lane: "test/lane", ask: 7 });

    const own = fakeClient({
      getAsk: () => ({ ask: makeAsk({ project: "game", lane: "art" }) }),
      inbox: () => ({ letters: [makeLetter({ project: "game", lane: "art" })] }),
      ack: () => ({ acked: 1 }),
    });
    const o = harness(own);
    delete o.ctx.env.SHOWBY_PROJECT;
    delete o.ctx.env.SHOWBY_LANE;
    expect(await o.run(["wait", "--ask", "7"])).toBe(0);
    expect(own.calls.find((c) => c.method === "inbox")?.args[0]).toMatchObject({
      project: "game",
      lane: "art",
      ask: 7,
    });
    expect(o.out()).toContain("lane: game/art");
  });
});
