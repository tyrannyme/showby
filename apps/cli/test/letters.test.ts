import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type Ask, type Letter, ShowbyError } from "@showby/protocol";
import { DEFAULT_SERVER } from "../src/config.ts";
import { lookedAt, rememberReader, setHoldWake } from "../src/waker/store.ts";
import { fakeClient, harness, makeAsk, makeLetter, tempDir } from "./helpers.ts";

describe("answers", () => {
  test("in a session it reads and marks read only its own answers, and says what it left", async () => {
    const home = tempDir();
    rememberReader(home, DEFAULT_SERVER, { id: 7, project: "test", lane: "lane" }, "t3:thread-a");
    rememberReader(home, DEFAULT_SERVER, { id: 8, project: "test", lane: "lane" }, "t3:thread-b");
    rememberReader(home, DEFAULT_SERVER, { id: 10, project: "test", lane: "lane" }, "t3:thread-b");
    const at = new Date().toISOString();
    const letters = [7, 8, 9, 10].map((askId) => makeLetter({ id: askId, askId, at }));
    const read = (env: Record<string, string>) => {
      const client = fakeClient({
        inbox: () => ({ letters }),
        ack: (input: { ids: number[] }) => ({ acked: input.ids.length }),
      });
      const h = harness(client, { env: { SHOWBY_HOME: home, ...env } });
      return { h, client, acked: () => client.calls.find((c) => c.method === "ack")?.args[0] };
    };
    // Thread a gets its own answer and the one no session is known to have asked.
    const a = read({ T3CODE_THREAD_ID: "thread-a" });
    expect(await a.h.run(["answers"])).toBe(0);
    expect(a.acked()).toEqual({ ids: [7, 9] });
    expect(a.h.out()).toContain("ask 7: ");
    expect(a.h.out()).toContain("ask 9: ");
    expect(a.h.out()).not.toContain("ask 8: ");
    expect(a.h.out()).toContain(
      "Left 2 answers unread, each read by another session: ask 8 for T3 Code thread (thread-b), ask 10 for T3 Code thread (thread-b).",
    );
    // A session with nothing of its own says so, and leaves the rest.
    const c = read({ T3CODE_THREAD_ID: "thread-c" });
    expect(await c.h.run(["answers", "--json"])).toBe(0);
    expect(c.acked()).toEqual({ ids: [9] });
    expect(JSON.parse(c.h.out())).toMatchObject({
      leftFor: [
        { askId: 7, session: "t3:thread-a" },
        { askId: 8, session: "t3:thread-b" },
        { askId: 10, session: "t3:thread-b" },
      ],
    });
    // Outside a session it reads them all, as before.
    const outside = read({});
    expect(await outside.h.run(["answers"])).toBe(0);
    expect(outside.acked()).toEqual({ ids: [7, 8, 9, 10] });
    expect(outside.h.out()).not.toContain("Left");
  });

  test("an answer its own session has not read for a day goes to the next one that looks", async () => {
    const home = tempDir();
    rememberReader(home, DEFAULT_SERVER, { id: 8, project: "test", lane: "lane" }, "t3:thread-b");
    const at = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
    const client = fakeClient({
      inbox: () => ({ letters: [makeLetter({ id: 8, askId: 8, at })] }),
      ack: () => ({ acked: 1 }),
    });
    const env = { SHOWBY_HOME: home, T3CODE_THREAD_ID: "thread-a" };
    const h = harness(client, { env });
    expect(await h.run(["answers"])).toBe(0);
    expect(h.out()).toContain("ask 8: ");
    expect(h.out()).toContain(
      "Not asked by you, and unread for over a day by the session that asked: ask 8 from T3 Code thread (thread-b).",
    );
    expect(h.out()).not.toContain("Left 1");
    expect(client.calls.find((c) => c.method === "ack")?.args[0]).toEqual({ ids: [8] });
  });

  test("showby show marks the answer read for the session that reads it, and for no other", async () => {
    const home = tempDir();
    rememberReader(home, DEFAULT_SERVER, { id: 7, project: "test", lane: "lane" }, "t3:thread-a");
    const { verdict } = makeLetter();
    const shown = async (thread: string) => {
      const client = fakeClient({
        getAsk: () => ({
          ask: makeAsk({ id: 7, state: "answered", verdict }),
          verdicts: [],
          takes: [],
          history: [],
        }),
        inbox: () => ({ letters: [makeLetter({ id: 3 })] }),
        ack: () => ({ acked: 1 }),
      });
      const h = harness(client, { env: { SHOWBY_HOME: home, T3CODE_THREAD_ID: thread } });
      expect(await h.run(["show", "7"])).toBe(0);
      return client.calls.find((c) => c.method === "ack")?.args[0];
    };
    expect(await shown("thread-b")).toBeUndefined();
    expect(await shown("thread-a")).toEqual({ ids: [3] });
  });

  test("in a session it reads every lane it reads answers in, each with its ask's own token", async () => {
    const home = tempDir();
    // The parent asked in its own lane; its child asked in another, with its own token, for it.
    rememberReader(home, DEFAULT_SERVER, { id: 7, project: "test", lane: "lane" }, "t3:parent");
    const child = { id: 2178, project: "pastel", lane: "child-branch" };
    rememberReader(home, DEFAULT_SERVER, child, "t3:parent", "child-token");
    const lanes: Record<string, Letter[]> = {
      "test/lane": [makeLetter({ id: 1, askId: 7 })],
      "pastel/child-branch": [
        makeLetter({
          id: 2,
          askId: 2178,
          project: "pastel",
          lane: "child-branch",
          at: new Date().toISOString(),
        }),
      ],
    };
    const made: string[] = [];
    const clientFor = (token: string) =>
      fakeClient({
        inbox: (input: { project: string; lane: string }) => ({
          letters: lanes[`${input.project}/${input.lane}`] ?? [],
        }),
        ack: (input: { ids: number[] }) => (made.push(`${token}:${input.ids}`), { acked: 1 }),
      });
    const read = (thread: string, lane = "lane", project = "test") => {
      const h = harness(clientFor("login"), {
        env: {
          SHOWBY_HOME: home,
          T3CODE_THREAD_ID: thread,
          SHOWBY_PROJECT: project,
          SHOWBY_LANE: lane,
        },
      });
      h.ctx.makeClient = (options) => clientFor(options.token ?? "none");
      return h;
    };
    // The child, in its own lane, is told the answer is read by its parent.
    const kid = read("child", "child-branch", "pastel");
    expect(await kid.run(["answers"])).toBe(0);
    expect(kid.out()).toContain(
      "Left 1 answer unread: ask 2178 is read by another session, T3 Code thread (parent).",
    );
    expect(made).toEqual([]);
    // The parent, in its own lane, reads both, each saying its lane, and acks each with its token.
    const parent = read("parent");
    expect(await parent.run(["answers"])).toBe(0);
    expect(parent.out()).toContain("ask 7: ");
    expect(parent.out()).toContain("ask 2178: ");
    expect(parent.out()).toContain("lane: pastel/child-branch");
    // The login here has no token; the child lane is read and acked with the child's own.
    expect(made.toSorted()).toEqual(["child-token:2", "none:1"]);
    // Outside a session, only the lane given.
    const outside = harness(clientFor("login"), { env: { SHOWBY_HOME: home } });
    expect(await outside.run(["answers", "--peek"])).toBe(0);
    expect(outside.out()).not.toContain("2178");
  });

  test("in a session that holds lanes it lists, fresh, the asks still held for its second look", async () => {
    const home = tempDir();
    rememberReader(home, DEFAULT_SERVER, { id: 7, project: "test", lane: "lane" }, "t3:thread-a");
    const hold = (pattern: string, session: string) =>
      setHoldWake(home, {
        server: DEFAULT_SERVER,
        pattern,
        command: "ring",
        cwd: home,
        createdAt: "",
        session,
      });
    hold("crew/*", "t3:thread-a");
    hold("other/*", "t3:thread-b");
    // 2133 was held and is answered now: it is no longer in the held list, so it is not shown.
    const held = [
      makeAsk({
        id: 2155,
        state: "held",
        project: "crew",
        lane: "a",
        question: "Is the hum gone?",
      }),
      makeAsk({ id: 2158, state: "held", project: "crew", lane: "b" }),
      makeAsk({ id: 2160, state: "held", project: "other", lane: "a" }),
    ];
    let heldReadAt = "";
    const read = (env: Record<string, string>) => {
      const client = fakeClient({
        inbox: () => ({ letters: [makeLetter({ id: 1, askId: 7 })] }),
        ack: (input: { ids: number[] }) => ({ acked: input.ids.length }),
        held: async () => {
          await Bun.sleep(5);
          heldReadAt = new Date().toISOString();
          return { asks: held };
        },
      });
      const h = harness(client, { env: { SHOWBY_HOME: home, ...env } });
      return { h, client };
    };
    const a = read({ T3CODE_THREAD_ID: "thread-a" });
    expect(await a.h.run(["answers"])).toBe(0);
    const out = a.h.out();
    expect(out).toContain("ask 7: ");
    expect(out).toContain("2 asks held for your second look:");
    expect(out).toContain("2155  held window  crew/a  Is the hum gone?");
    expect(out).toContain('showby release 2155, or showby return 2155 --reason "<why>"');
    expect(out).toContain("showby release 2158");
    expect(out).not.toContain("2160");
    expect(out.indexOf("ask 7: ")).toBeLessThan(out.indexOf("held for your second look"));
    // The time it looked is taken before the held asks are read, so one held meanwhile is unseen.
    expect(lookedAt(home, DEFAULT_SERVER, "t3:thread-a")! < heldReadAt).toBe(true);

    const json = read({ T3CODE_THREAD_ID: "thread-a" });
    expect(await json.h.run(["answers", "--json"])).toBe(0);
    const parsed = JSON.parse(json.h.out());
    expect(parsed.held.map((ask: Ask) => ask.id)).toEqual([2155, 2158]);
    expect(parsed.letters.map((l: Letter) => l.askId)).toEqual([7]);

    // Outside a session, or in one that holds nothing, the held asks are not asked for.
    for (const env of [{}, { T3CODE_THREAD_ID: "thread-c" }] as Record<string, string>[]) {
      const other = read(env);
      expect(await other.h.run(["answers"])).toBe(0);
      expect(other.client.calls.some((c) => c.method === "held")).toBe(false);
      expect(other.h.out()).not.toContain("second look");
    }
    // --peek reads without marking anything read, held asks included.
    const peekHome = read({ T3CODE_THREAD_ID: "thread-b" });
    expect(await peekHome.h.run(["answers", "--peek"])).toBe(0);
    expect(peekHome.h.out()).toContain("1 ask held for your second look:");
    expect(lookedAt(home, DEFAULT_SERVER, "t3:thread-b")).toBeUndefined();
  });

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
    expect(peek.calls.map((c) => c.method)).toEqual(["inbox", "handOver", "hall"]);

    const empty = fakeClient({ inbox: () => ({ letters: [] }) });
    const h = harness(empty);
    expect(await h.run(["answers", "--lane", "other"])).toBe(0);
    expect(h.out()).toBe("no answers yet in test/other\n");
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

describe("an answer the person took back", () => {
  const back = (id: number) => makeLetter({ id, kind: "taken_back", verdict: undefined });

  test("is told as nothing but that, and says when a newer answer is there too", async () => {
    const run = async (letters: Letter[]) => {
      const h = harness(fakeClient({ inbox: () => ({ letters }), ack: () => ({ acked: 1 }) }));
      expect(await h.run(["answers"])).toBe(0);
      return h.out();
    };
    const alone = await run([back(2)]);
    expect(alone).toStartWith("ask 7: ANSWER TAKEN BACK.");
    expect(alone).toContain("Stop acting on it");
    expect(alone).toContain("The ask is open again");
    const both = await run([back(2), makeLetter({ id: 3 })]);
    expect(both).toStartWith("2 messages: ask 7");
    expect(both).toContain("that newer answer is the one to act on");
    expect(both).toContain('chose "B"');
  });

  test("--peek leaves out an answer taken back while it was being read", async () => {
    const h = harness(
      fakeClient({
        inbox: () => ({ letters: [makeLetter()] }),
        handOver: () => ({ standing: [] }),
      }),
    );
    expect(await h.run(["answers", "--peek"])).toBe(0);
    expect(h.out()).toBe("no answers yet in test/lane\n");
  });

  test("wait --ask says so, marks it read and waits on for the new answer", async () => {
    const inboxes = [[back(2)], [makeLetter({ id: 3 })]];
    const acked: number[][] = [];
    const h = harness(
      fakeClient({
        getAsk: () => ({ ask: makeAsk(), verdicts: [], takes: [7], history: [] }),
        inbox: () => ({ letters: inboxes.shift() ?? [] }),
        ack: (input: { ids: number[] }) => (acked.push(input.ids), { acked: 1 }),
      }),
    );
    expect(await h.run(["wait", "--ask", "7", "--json"])).toBe(0);
    expect(h.err()).toContain("ANSWER TAKEN BACK");
    expect(JSON.parse(h.out()).letters.map((l: Letter) => l.id)).toEqual([3]);
    expect(acked).toEqual([[2], [3]]);
  });

  test("show says the ask is open again, and never what the answer was", async () => {
    const at = "2026-01-01T00:00:00.000Z";
    const answer = { kind: "text", text: "Use red" };
    const detail = {
      ask: makeAsk(),
      verdicts: [{ id: 1, askId: 7, at, answer, takenBackAt: at }],
      takes: [7],
      history: [
        { at, type: "ask.answered", data: { answer, label: "Use red" } },
        { at, type: "ask.taken_back", data: { told: true } },
      ],
    };
    for (const flags of [[], ["--json"]]) {
      const h = harness(fakeClient({ getAsk: () => detail }));
      expect(await h.run(["show", "7", ...flags])).toBe(0);
      expect(h.out()).not.toContain("Use red");
      expect(h.out()).toContain(flags.length ? "ask.taken_back" : "took their answer back");
    }
  });
});

describe("an answer cut from the output by head or tail", () => {
  const letters = [7, 8, 9].map((askId) => makeLetter({ id: askId, askId }));
  const read = [
    { askId: 9, readAt: "2026-01-01T10:00:00.000Z" },
    { askId: 7, readAt: "2026-01-01T09:00:00.000Z" },
  ];
  const run = async (argv: string[], inbox: object, env: Record<string, string> = {}) => {
    const h = harness(fakeClient({ inbox: () => inbox, ack: () => ({ acked: 1 }) }), { env });
    expect(await h.run(argv)).toBe(0);
    return h.out();
  };

  test("is still named, on the first line and the last", async () => {
    const lines = (await run(["answers"], { letters })).trimEnd().split("\n");
    expect(lines[0]).toBe("3 answers: ask 7, ask 8, ask 9");
    expect(lines.at(-1)).toBe(
      "Marked read: ask 7, ask 8, ask 9. showby show <id> prints one again.",
    );
    const peeked = (await run(["answers", "--peek"], { letters })).trimEnd().split("\n");
    expect(peeked.at(-1)).toBe("Still unread: ask 7, ask 8, ask 9.");
    // One answer needs no count above it, and wait closes the same way.
    const one = (await run(["wait"], { letters: [letters[0]!] })).trimEnd().split("\n");
    expect(one[0]).toStartWith("ask 7: ");
    expect(one.at(-1)).toBe("Marked read: ask 7. showby show <id> prints one again.");
  });

  test("is named as read, with when, once nothing is unread", async () => {
    expect(await run(["answers"], { letters: [], read })).toBe(
      "no unread answers in test/lane\nRead in the last day: ask 9 at 2026-01-01T10:00:00.000Z, ask 7 at 2026-01-01T09:00:00.000Z. If you have not seen one, showby show <id> prints it again.\n",
    );
    expect(JSON.parse(await run(["answers", "--json"], { letters: [], read })).read).toEqual(read);
    expect(await run(["answers"], { letters, read })).not.toContain("Read in the last day");
    // In a session, another session's answers are not named.
    const home = tempDir();
    rememberReader(home, DEFAULT_SERVER, { id: 9, project: "test", lane: "lane" }, "t3:thread-b");
    const env = { SHOWBY_HOME: home, T3CODE_THREAD_ID: "thread-a" };
    const mine = await run(["answers"], { letters: [], read }, env);
    expect(mine).toContain("ask 7 at ");
    expect(mine).not.toContain("ask 9 at ");
  });
});

describe("files attached to an answer", () => {
  test("answers saves each one and prints where; one it cannot save says why and how to save it", async () => {
    const at = "2026-01-01T00:00:00.000Z";
    const bytes = new TextEncoder().encode("the person's sketch");
    const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    const letter = makeLetter({
      verdict: {
        id: 41,
        askId: 7,
        at,
        answer: {
          kind: "text",
          text: "Like this",
          files: [
            {
              name: "sketch.png",
              blob: sha,
              mime: "image/png",
              size: bytes.length,
              kind: "picture",
            },
            { name: "gone.mp4", blob: "b".repeat(64), mime: "video/mp4", size: 9, kind: "clip" },
          ],
        },
      },
    });
    const client = fakeClient({
      inbox: () => ({ letters: [letter] }),
      ack: () => ({ acked: 1 }),
      readAnswerFile: (verdictId: number, index: number) => {
        if (verdictId !== 41) throw new Error("wrong verdict");
        if (index === 1) throw new ShowbyError("not_found", "There is no such file.");
        return new Response(bytes);
      },
    });
    const h = harness(client);
    expect(await h.run(["answers"])).toBe(0);
    const saved = join(h.ctx.env.SHOWBY_HOME!, "files", "7", "answer", "sketch.png");
    expect(await Bun.file(saved).text()).toBe("the person's sketch");
    expect(h.out()).toContain(`  attached: ${saved}\n`);
    expect(h.out()).toContain(
      "  attached: gone.mp4 (clip, 9 B); not saved: There is no such file.\n",
    );
    expect(h.out()).toContain("  to save the attached files: showby files 7\n");

    const again = harness(client, { env: { SHOWBY_HOME: h.ctx.env.SHOWBY_HOME! } });
    await again.run(["answers", "--json"]);
    const [json] = JSON.parse(again.out()).letters;
    expect(json.attachments).toEqual([
      { index: 0, name: "sketch.png", kind: "picture", size: bytes.length, path: saved },
      { index: 1, name: "gone.mp4", kind: "clip", size: 9, problem: "There is no such file." },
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

for (const command of [["ask", "Ship?", "--choice", "Yes"], ["try"]]) {
  describe(`${command[0]} --wait`, () => {
    const submit = {
      hasBlob: () => true,
      ask: () => ({ ask: makeAsk(), replaced: [], warnings: [] }),
    };

    test("follows a replacement and acks its letter", async () => {
      let polled = false;
      const client = fakeClient({
        ...submit,
        getAsk: ({ id }: { id: number }) => ({
          ask:
            id === 7
              ? makeAsk({ state: "superseded", replacedBy: 8 })
              : makeAsk({ id, state: "answered" }),
        }),
        inbox: ({ ask }: { ask: number }) => {
          if (ask === 8) return { letters: [makeLetter({ id: 42, askId: 8 })] };
          if (polled) throw new Error("still polling the superseded ask");
          polled = true;
          return { letters: [] };
        },
        ack: () => ({ acked: 1 }),
      });
      const h = harness(client);
      expect(await h.run([...command, "--wait", "--json"])).toBe(0);
      expect(h.err()).toContain("Ask 7 was replaced by ask 8");
      expect(JSON.parse(h.out())).toMatchObject({ ask: { id: 7 }, letters: [{ askId: 8 }] });
      expect(client.calls.at(-1)).toMatchObject({ method: "ack", args: [{ ids: [42] }] });
    });

    for (const state of ["withdrawn", "answered"] as const) {
      test(`stops when the ask is ${state} and there is no letter left`, async () => {
        let polled = false;
        const h = harness(
          fakeClient({
            ...submit,
            getAsk: () => ({ ask: makeAsk({ state }) }),
            inbox: ({ wait }: { wait: number }) => {
              if (polled && wait) throw new Error("still polling a finished ask");
              polled = true;
              return { letters: [] };
            },
          }),
        );
        expect(await h.run([...command, "--wait"])).toBe(2);
        expect(h.err()).toContain(state === "withdrawn" ? "was withdrawn" : "already read");
      });
    }
  });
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
    const client = fakeClient({
      getAsk: () => {
        throw new ShowbyError("forbidden", "This token needs the watch scope.");
      },
      inbox: holding(2),
      ack: () => ({ acked: 1 }),
    });
    const h = harness(client);
    expect(await h.run(["wait", "--ask", "7", "--lane", "test/lane", "--timeout", "5"])).toBe(0);
    expect(h.out()).toContain('chose "B"');
    expect(client.calls.at(-1)?.method).toBe("ack");
    expect(client.calls[1]?.args[0]).toMatchObject({ lane: "test/lane", ask: 7 });

    const own = fakeClient({
      getAsk: () => ({ ask: makeAsk({ project: "game", lane: "art" }) }),
      inbox: () => ({ letters: [makeLetter({ project: "game", lane: "art" })] }),
      ack: () => ({ acked: 1 }),
    });
    // SHOWBY_PROJECT and SHOWBY_LANE are set, and --lane is given: the ask's own lane wins.
    const o = harness(own);
    expect(await o.run(["wait", "--ask", "7", "--lane", "elsewhere"])).toBe(0);
    expect(own.calls.find((c) => c.method === "inbox")?.args[0]).toMatchObject({
      project: "game",
      lane: "art",
      ask: 7,
    });
    expect(o.out()).toContain("lane: game/art");
  });
});

describe("wait --ask for an ask that can never be answered", () => {
  const asks: Record<number, Ask> = {
    7: makeAsk({ state: "superseded", replacedBy: 8 }),
    8: makeAsk({ id: 8, state: "superseded", replacedBy: 9 }),
    9: makeAsk({ id: 9, project: "game", lane: "art" }),
    10: makeAsk({ id: 10, state: "withdrawn" }),
    11: makeAsk({ id: 11, state: "answered" }),
    12: makeAsk({ id: 12, kind: "fyi", state: "seen" }),
  };
  const getAsk = (input: { id: number }) => {
    const ask = asks[input.id];
    if (!ask) throw new ShowbyError("not_found", `There is no ask ${input.id}.`);
    return { ask };
  };

  test("a replacement answered while polling is printed and acked even at the timeout", async () => {
    let replaced = false;
    const client = fakeClient({
      getAsk: ({ id }: { id: number }) => ({
        ask:
          id === 2
            ? makeAsk({ id, state: "answered" })
            : replaced
              ? makeAsk({ id, state: "superseded", replacedBy: 2 })
              : makeAsk({ id }),
      }),
      inbox: ({ ask }: { ask: number }) => {
        replaced = true;
        return { letters: ask === 2 ? [makeLetter({ id: 42, askId: 2 })] : [] };
      },
      ack: () => ({ acked: 1 }),
    });
    const h = harness(client);
    expect(await h.run(["wait", "--ask", "1", "--timeout", "0"])).toBe(0);
    expect(h.err()).toContain("Ask 1 was replaced by ask 2");
    expect(h.out()).toContain("ask 2:");
    expect(client.calls.at(-1)).toMatchObject({ method: "ack", args: [{ ids: [42] }] });
  });

  test("a superseded ask is followed to its newest replacement, and says so", async () => {
    const letter = makeLetter({ askId: 9, project: "game", lane: "art" });
    const client = fakeClient({ getAsk, inbox: () => ({ letters: [letter] }), ack: () => ({}) });
    const h = harness(client);
    expect(await h.run(["wait", "--ask", "7"])).toBe(0);
    expect(h.err()).toBe("Ask 7 was replaced by ask 9, so this waits for ask 9.\n");
    expect(client.calls.find((c) => c.method === "inbox")?.args[0]).toMatchObject({
      project: "game",
      lane: "art",
      ask: 9,
    });
  });

  test("a withdrawn, missing, already-read ask or an fyi is refused at once", async () => {
    const cases: [string, string][] = [
      ["10", "Ask 10 was withdrawn, so it will never be answered."],
      ["99", "There is no ask 99 on this Showby."],
      ["11", "Ask 11 was answered and its answer was already read"],
      ["12", "Fyi 12 has nothing to answer, so nothing comes back from it."],
    ];
    for (const [id, message] of cases) {
      const client = fakeClient({ getAsk, inbox: () => ({ letters: [] }) });
      const h = harness(client);
      expect(await h.run(["wait", "--ask", id])).toBe(2);
      expect(h.err()).toContain(message);
    }
  });

  test("an answered ask whose letter is still unread prints it", async () => {
    const letter = makeLetter({ askId: 11 });
    const client = fakeClient({ getAsk, inbox: () => ({ letters: [letter] }), ack: () => ({}) });
    const h = harness(client);
    expect(await h.run(["wait", "--ask", "11", "--timeout", "1"])).toBe(0);
    expect(h.out()).toContain('chose "B"');
  });
});
