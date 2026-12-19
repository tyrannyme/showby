import { describe, expect, test } from "bun:test";
import { createCore } from "@showby/core";
import { createClient, type HallEntry, ShowbyError } from "@showby/protocol";
import { createApp } from "@showby/server";
import { DEFAULT_SERVER } from "../src/config.ts";
import { diskBlobs } from "../src/host/blobs.ts";
import { openSql } from "../src/host/sql.ts";
import { rememberReader } from "../src/waker/store.ts";
import { fakeClient, harness, makeAsk, tempDir } from "./helpers.ts";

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

  test("how it was made is said as the maker lane's own words, not checked by the person", async () => {
    const h = harness(fakeClient({ hall: () => ({ entries: [entry({ how: "One decision." })] }) }));
    expect(await h.run(["fame", "2062"])).toBe(0);
    expect(h.out()).toContain(
      "  how it was made, in the words of pastel-party/t3/world, not checked by the person:\n    One decision.",
    );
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
      hall: () => ({ entries: [entry({ since: new Date().toISOString() })] }),
      listAsks: () => ({ asks: [] }),
    });
    const h = harness(client);
    expect(await h.run(["answers"])).toBe(0);
    expect(h.out()).toContain("ask 2062 is in the hall of fame");
    expect(h.out()).toContain('showby fame how 2062 "<how you made it>"');
    // Complete on its own, for an agent woken with a prompt that says only to run showby answers.
    expect(h.out()).toContain('  Such as: showby fame how 2062 "One decision.');
    expect(h.out()).toContain("Write it, then stop: nothing else is asked of you for this ask.");
    const s = harness(client);
    expect(await s.run(["status"])).toBe(0);
    expect(s.out()).toContain("ask 2062 is in the hall of fame");
    const j = harness(client);
    await j.run(["answers", "--json"]);
    expect(JSON.parse(j.out()).hallOfFame[0]).toMatchObject({ askId: 2062 });

    // Put in more than 14 days ago: the lane is told no more.
    const old = new Date(Date.now() - 15 * 86_400_000).toISOString();
    const late = harness(
      fakeClient({
        inbox: () => ({ letters: [] }),
        hall: () => ({ entries: [entry({ since: old })] }),
      }),
    );
    expect(await late.run(["answers"])).toBe(0);
    expect(late.out()).not.toContain("hall of fame");

    // In a thread, it shows for the thread that made the ask, whatever lane it runs in, and for
    // no other thread.
    const home = tempDir();
    rememberReader(home, DEFAULT_SERVER, entry().ask, "t3:maker");
    const lanes: string[] = [];
    const hall = fakeClient({
      inbox: () => ({ letters: [] }),
      listAsks: () => ({ asks: [] }),
      hall: (at: { lane: string }) => {
        lanes.push(at.lane);
        return {
          entries: at.lane === "t3/world" ? [entry({ since: new Date().toISOString() })] : [],
        };
      },
    });
    for (const command of ["answers", "status"]) {
      const maker = harness(hall, { env: { SHOWBY_HOME: home, T3CODE_THREAD_ID: "maker" } });
      expect(await maker.run([command])).toBe(0);
      expect(maker.out()).toContain(
        'from lane pastel-party/t3/world: showby fame how 2062 "<how you made it>" --project pastel-party --lane t3/world',
      );
      const another = harness(hall, { env: { SHOWBY_HOME: home, T3CODE_THREAD_ID: "another" } });
      expect(await another.run([command])).toBe(0);
      expect(another.out()).not.toContain("hall of fame");
    }
    expect(lanes).toEqual(["lane", "t3/world", "lane", "lane", "t3/world", "lane"]);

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

describe("a hall ask over HTTP, for another project's token", () => {
  test("showby files saves the ask's own files, never the person's attachments", async () => {
    const core = createCore({ sql: openSql(":memory:"), now: () => new Date() });
    core.migrate();
    const personToken = "person-secret-0123456789abcdef";
    const app = createApp({
      core,
      blobs: diskBlobs(tempDir()),
      host: "local",
      version: "test",
      open: false,
      personToken,
    });
    const fetch = ((input: string, init?: RequestInit) =>
      app.fetch(new Request(input, init))) as typeof globalThis.fetch;
    const client = (token: string) =>
      createClient({ baseUrl: "http://127.0.0.1:4747", token, fetch });
    const person = client(personToken);
    const tokenOf = async (project: string) =>
      (await person.createToken({ name: project, scopes: ["ask"], project })).secret;
    const maker = client(await tokenOf("game"));
    const bytes = (text: string) => new TextEncoder().encode(text);
    const sha = async (data: Uint8Array) =>
      new Bun.CryptoHasher("sha256").update(data).digest("hex");
    const world = bytes("the world");
    await maker.putBlob(await sha(world), world);
    const { ask } = await maker.ask({
      project: "game",
      lane: "art",
      question: "Which world?",
      files: [{ name: "world.txt", blob: await sha(world) }],
      choices: [{ label: "Islands", file: 0 }],
    });
    const mine = bytes("mine");
    await person.putBlob(await sha(mine), mine);
    await person.answer({
      id: ask.id,
      verdict: { kind: "choice", choice: 0, files: [{ name: "mine.txt", blob: await sha(mine) }] },
    });
    await person.putInHall({ id: ask.id });

    const outsider = harness(client(await tokenOf("other")), {
      env: { SHOWBY_PROJECT: "other", SHOWBY_LANE: "ui" },
    });
    expect(await outsider.run(["files", String(ask.id)])).toBe(0);
    expect(outsider.out()).toContain(`saved 1 file of ask ${ask.id} as sent:`);
    expect(outsider.out()).not.toContain("attached");
  });
});
