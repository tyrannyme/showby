import { describe, expect, test } from "bun:test";
import { type HallEntry, ShowbyError } from "@showby/protocol";
import { fakeClient, harness, makeAsk } from "./helpers.ts";

const KB = 1024;

function entry(overrides: Partial<HallEntry> = {}): HallEntry {
  const ask = makeAsk({
    id: 2062,
    project: "pastel-party",
    lane: "t3/world",
    question: "Which world?",
    state: "answered",
    note: "The shared world's shape.\nThe maps are illustrations.",
    files: ["islands", "ring"].map((name, index) => ({
      index,
      name: `${name}.png`,
      blob: "a".repeat(64),
      size: 512 * KB,
      mime: "image/png",
      kind: "picture",
      price: 5,
    })),
    choices: [
      { label: "Islands", file: 0, description: "Floating islands round the city" },
      { label: "Ring", file: 1 },
    ],
    verdict: {
      id: 1,
      askId: 2062,
      at: "2026-12-19T10:00:00.000Z",
      answer: { kind: "choice", choice: 0 },
    },
  });
  return { ask, since: "2026-12-19T12:00:00.000Z", why: "Seven real directions.", ...overrides };
}

describe("fame", () => {
  test("lists the hall with what each ask shows and why, and prints one whole", async () => {
    const quick = entry({
      ask: makeAsk({
        id: 1988,
        project: "royal-guard",
        question: "Does the jump feel right?",
        choices: [{ label: "Yes" }, { label: "No" }],
        files: [
          {
            index: 0,
            name: "jump.mp4",
            blob: "b".repeat(64),
            size: KB,
            mime: "video/mp4",
            kind: "clip",
            duration: 8,
            price: 13,
          },
        ],
      }),
      why: undefined,
    });
    const client = fakeClient({
      hall: (input?: { id?: number }) => ({
        entries: input?.id === 2062 ? [entry()] : input?.id ? [] : [entry(), quick],
      }),
    });
    const h = harness(client);
    expect(await h.run(["fame"])).toBe(0);
    expect(h.out()).toContain("Read one before you make an ask like it.");
    expect(h.out()).toContain("#2062  Which world?");
    expect(h.out()).toContain("pastel-party · 2 pictures, 2 choices");
    expect(h.out()).toContain("why: Seven real directions.");
    expect(h.out()).toContain("royal-guard · 1 clip, yes or no");

    const one = harness(client);
    expect(await one.run(["fame", "2062"])).toBe(0);
    const text = one.out();
    expect(text).toContain("ask 2062, in the hall of fame since 2026-12-19");
    expect(text).toContain('    "Islands": Floating islands round the city');
    expect(text).toContain("  files: 2 pictures, one per choice, 1.0 MB in all");
    expect(text).toContain("  the person chose: Islands");
    expect(text).toContain("  how it was made: not written yet by pastel-party/t3/world");
    expect(text).toContain("  to open its pictures: showby files 2062");

    const missing = harness(client);
    expect(await missing.run(["fame", "5"])).toBe(2);
    expect(missing.err()).toContain("Ask 5 is not in the hall of fame");
  });

  test("an empty hall says so", async () => {
    const h = harness(fakeClient({ hall: () => ({ entries: [] }) }));
    expect(await h.run(["fame"])).toBe(0);
    expect(h.out()).toContain("The hall of fame is empty");
  });

  test("how names the lane it runs in, and the server decides whether it made the ask", async () => {
    const client = fakeClient({
      writeHow: (input: { how: string; lane: string }) => {
        if (input.lane !== "t3/world") {
          throw new ShowbyError("forbidden", "Only the lane that made ask 2062 may write how.");
        }
        return entry({ how: input.how || undefined });
      },
    });
    const h = harness(client, { env: { SHOWBY_PROJECT: "pastel-party", SHOWBY_LANE: "t3/world" } });
    expect(await h.run(["fame", "how", "2062", "One decision."])).toBe(0);
    expect(client.calls[0]?.args[0]).toEqual({
      id: 2062,
      project: "pastel-party",
      lane: "t3/world",
      how: "One decision.",
    });
    expect(h.out()).toContain("wrote how ask 2062 was made");
    const cleared = harness(client, {
      env: { SHOWBY_PROJECT: "pastel-party", SHOWBY_LANE: "t3/world" },
    });
    expect(await cleared.run(["fame", "how", "2062", "--clear"])).toBe(0);
    expect(cleared.out()).toContain("took away");
    const other = harness(client);
    expect(await other.run(["fame", "how", "2062", "Mine"])).toBe(2);
    expect(other.err()).toContain("Only the lane that made ask 2062");
    expect(await harness(client).run(["fame", "how", "2062"])).toBe(1);
  });

  test("answers and status in the maker's lane say the ask is in the hall until the how is written", async () => {
    const client = fakeClient({
      inbox: () => ({ letters: [] }),
      hall: () => ({ entries: [entry()] }),
      listAsks: () => ({ asks: [] }),
    });
    const h = harness(client);
    expect(await h.run(["answers"])).toBe(0);
    expect(h.out()).toContain("ask 2062 is in the hall of fame");
    expect(h.out()).toContain('showby fame how 2062 "<how you made it>"');
    const s = harness(client);
    expect(await s.run(["status"])).toBe(0);
    expect(s.out()).toContain("ask 2062 is in the hall of fame");
    const j = harness(client);
    await j.run(["answers", "--json"]);
    expect(JSON.parse(j.out()).hallOfFame[0]).toMatchObject({ askId: 2062 });

    const written = fakeClient({
      inbox: () => ({ letters: [] }),
      hall: () => ({ entries: [entry({ how: "Done." })] }),
    });
    const w = harness(written);
    await w.run(["answers"]);
    expect(w.out()).not.toContain("hall of fame");
  });

  test("files saves a hall ask's files with a token that may not read the record", async () => {
    const client = fakeClient({
      getAsk: () => {
        throw new ShowbyError("forbidden", 'This needs the "watch" scope.');
      },
      hall: () => ({ entries: [entry()] }),
      readFile: () => new Response("png"),
    });
    const h = harness(client);
    expect(await h.run(["files", "2062"])).toBe(0);
    expect(h.out()).toContain("saved 2 files of ask 2062");
  });
});
