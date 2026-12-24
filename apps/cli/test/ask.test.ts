import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AskInput, ShowbyError } from "@showby/protocol";
import { checkTakes, sha256File } from "../src/commands/ask.ts";
import { bitrateWarning } from "../src/clips.ts";
import { DEFAULT_SERVER } from "../src/config.ts";
import { makePoster } from "../src/poster.ts";
import { askingSession, threadOf } from "../src/waker/asker.ts";
import { listWaiting, lockWaker, readerOf } from "../src/waker/store.ts";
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
        project: input.project,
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

const ffmpeg = Bun.which("ffmpeg");

describe("a clip's poster", () => {
  test("without ffmpeg, or from bytes it cannot read, there is none", async () => {
    const cwd = files({ "take.mp4": "not a clip" });
    expect(await makePoster(join(cwd, "take.mp4"), null)).toBeNull();
    if (ffmpeg) expect(await makePoster(join(cwd, "take.mp4"), ffmpeg)).toBeNull();
  });

  test.skipIf(!ffmpeg)(
    "ffmpeg makes a small JPEG still, sent beside the clip; a picture and a broken clip go without",
    async () => {
      const cwd = files({ "broken.mp4": "not a clip", "shot.png": "png" });
      // A built-in encoder, so any ffmpeg can make it.
      const made = Bun.spawnSync(
        [ffmpeg!, "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:duration=1"].concat([
          "-c:v",
          "ffv1",
          join(cwd, "take.mkv"),
        ]),
      );
      expect(made.exitCode).toBe(0);
      const still = (await makePoster(join(cwd, "take.mkv")))!;
      expect(Array.from(still.subarray(0, 3))).toEqual([0xff, 0xd8, 0xff]);
      expect(still.length).toBeLessThan(64 * 1024);

      const client = askClient();
      const h = harness(client, { cwd });
      const args = ["ask", "Which?", "take.mkv", "broken.mp4", "shot.png", "--options"];
      expect(await h.run(args.concat(["--thing", "takes"]))).toBe(0);
      const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
      const poster = input.files[0]!.poster!;
      expect(input.files.map((f) => f.poster)).toEqual([poster, undefined, undefined]);
      const puts = client.calls.filter((c) => c.method === "putBlob").map((c) => c.args[0]);
      expect(puts).toContain(poster);
    },
  );
});

describe("a clip browsers cannot play", () => {
  /** An MP4 whose one video track's sample entry is `entry`: just the boxes the probe reads. */
  function mp4(entry: string): Uint8Array {
    const box = (type: string, ...body: Uint8Array[]) => {
      const size = 8 + body.reduce((n, b) => n + b.length, 0);
      const out = new Uint8Array(size);
      new DataView(out.buffer).setUint32(0, size);
      out.set(new TextEncoder().encode(type), 4);
      let at = 8;
      for (const b of body) out.set(b, (at += b.length) - b.length);
      return out;
    };
    const raw = (text: string) => new TextEncoder().encode(text);
    const zeros = (n: number) => new Uint8Array(n);
    const one = new Uint8Array([0, 0, 0, 1]);
    const stsd = box("stsd", zeros(4), one, box(entry, zeros(16)));
    const mdia = box(
      "mdia",
      box("hdlr", zeros(8), raw("vide"), zeros(12)),
      box("minf", box("stbl", stsd)),
    );
    return new Uint8Array(
      Buffer.concat([
        box("ftyp", raw("isom"), zeros(4), raw("isom")),
        box("moov", box("trak", mdia)),
      ]),
    );
  }

  test("is refused before anything goes up, with the way to encode it; a playable one goes through", async () => {
    const cwd = tempDir();
    writeFileSync(join(cwd, "f1.mp4"), mp4("mp4v"));
    writeFileSync(join(cwd, "good.mp4"), mp4("avc1"));
    writeFileSync(join(cwd, "odd.mp4"), mp4("xyz1"));
    await checkTakes([join(cwd, "good.mp4"), join(cwd, "odd.mp4")]);

    const client = askClient();
    const h = harness(client, { cwd });
    expect(await h.run(["ask", "Which?", "good.mp4", "f1.mp4", "--options", "--thing", "f"])).toBe(
      2,
    );
    expect(client.calls.filter((c) => ["putBlob", "ask"].includes(c.method))).toEqual([]);
    const said = h.err();
    expect(said).toContain(
      "f1.mp4 is MPEG-4 Part 2 video (mp4v), which an iPhone or some browsers cannot play",
    );
    expect(said).toContain("ffmpeg -i f1.mp4 -c:v libopenh264 -pix_fmt yuv420p f1-h264.mp4");
    expect(said).toContain("ffmpeg -i f1.mp4 -c:v libvpx-vp9 f1.webm");
  });

  test("a PNG with no visible pixel is refused too, with the way to drop its alpha", async () => {
    const cwd = tempDir();
    // 1×1 RGBA, alpha 0: the PNG signature, IHDR, one filtered row, IEND.
    const hex =
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f" +
      "15c4890000000d49444154789c63f8ffff3f030008fc02fea79aa0a00000000049454e44ae426082";
    writeFileSync(join(cwd, "eyes.png"), Buffer.from(hex, "hex"));
    const client = askClient();
    const h = harness(client, { cwd });
    expect(await h.run(["ask", "Eyes?", "eyes.png", "--thing", "eyes"])).toBe(2);
    expect(client.calls.filter((c) => ["putBlob", "ask"].includes(c.method))).toEqual([]);
    expect(h.err()).toContain("Every pixel of eyes.png is fully transparent (alpha 0)");
    expect(h.err()).toContain("ffmpeg -i eyes.png -pix_fmt rgb24 eyes-opaque.png");
  });
});

describe("ask", () => {
  test("after --, help flags are question text and file names", async () => {
    const client = askClient();
    const h = harness(client, { cwd: files({ "-h": "picture" }) });
    expect(await h.run(["ask", "--", "--help", "-h"])).toBe(0);
    expect(client.calls.find((c) => c.method === "ask")?.args[0]).toMatchObject({
      question: "--help",
      files: [{ name: "-h" }],
    });
  });

  test("hashes each file by streaming, uploads only those the server lacks, then asks", async () => {
    const cwd = files({ "a.png": "aaa", "b.png": "bbb" });
    expect(await sha256File(join(cwd, "a.png"))).toBe(sha("aaa"));
    const client = askClient(new Set([sha("aaa")]));
    const h = harness(client, { cwd });
    const args = ["ask", "Which?", "a.png", "b.png", "--thing", "logo", "--project", "game"];
    expect(await h.run(args)).toBe(0);
    const puts = client.calls.filter((c) => c.method === "putBlob").map((c) => c.args[0]);
    expect(puts).toEqual([sha("bbb")]);
    const order = client.calls.map((c) => c.method);
    expect(order.indexOf("ask")).toBeGreaterThan(order.lastIndexOf("putBlob"));
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input.files.map((f) => f.blob)).toEqual([sha("aaa"), sha("bbb")]);
    expect(input).toMatchObject({
      project: "game",
      lane: "lane",
      thing: "logo",
      question: "Which?",
    });
    expect(h.out()).toContain("ask 7 is open");
    expect(h.out()).toContain("  lane: game/lane");
  });

  test("--options makes each file a choice labelled A, B, C or by --label, and --choice adds named ones", async () => {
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
      "Keep both",
    ]);
    expect(code).toBe(0);
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input.choices).toEqual([
      { label: "A", file: 0 },
      { label: "B", file: 1 },
      { label: "C", file: 2 },
      { label: "Keep both" },
    ]);

    // --label values name the options in order.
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
    const labelled = client.calls.findLast((c) => c.method === "ask")?.args[0] as AskInput;
    expect(labelled.choices).toEqual([
      { label: "warm", file: 0 },
      { label: "cool", file: 1 },
    ]);
    expect(labelled.files.map((f) => f.label)).toEqual(["warm", "cool"]);
  });

  test("--multi lets the person pick several of two choices or more, and never on a quick ask", async () => {
    const client = askClient();
    const h = harness(client);
    expect(await h.run(["ask", "Which apply?", "--choice", "A", "--choice", "B", "--multi"])).toBe(
      2,
    );
    // The fake server knows nothing of several picks, so the ask is taken back.
    expect(h.err()).toContain("too old to take an ask with several picks");
    expect(client.calls.find((c) => c.method === "ask")?.args[0]).toMatchObject({ multi: true });
    expect(await h.run(["ask", "Which?", "--choice", "A", "--multi"])).toBe(1);
    expect(h.err()).toContain(
      "--multi lets the person pick several choices, but this ask has 1 choice.",
    );
    expect(await h.run(["ask", "Keep?", "--quick", "--multi"])).toBe(1);
    expect(h.err()).toContain("so it has no --multi");
  });

  test("--about describes the file, --label or --choice just before it", async () => {
    const cwd = files({ "1.png": "1", "2.png": "2" });
    const client = askClient();
    const h = harness(client, { cwd });
    const last = () => client.calls.findLast((c) => c.method === "ask")?.args[0] as AskInput;
    const run = (...args: string[]) => h.run(["ask", "Pick", ...args]);
    expect(
      await run("1.png", "--about", "Warm light", "2.png", "--options", "--choice", "Keep both"),
    ).toBe(0);
    expect(last().choices).toEqual([
      { label: "A", file: 0, description: "Warm light" },
      { label: "B", file: 1 },
      { label: "Keep both" },
    ]);
    await run(
      "1.png",
      "2.png",
      "--options",
      "--label",
      "warm",
      "--label",
      "cool",
      "--about",
      "Blue",
    );
    expect(last().choices?.[1]).toEqual({ label: "cool", file: 1, description: "Blue" });
    await run("--choice", "Yes", "--about", "Ship today", "--choice", "No");
    expect(last().choices).toEqual([{ label: "Yes", description: "Ship today" }, { label: "No" }]);

    const asks = client.calls.filter((c) => c.method === "ask").length;
    expect(await run("--about", "x", "--choice", "Yes")).toBe(1);
    expect(h.err()).toContain("nothing comes before");
    expect(await run("--choice", "Yes", "--about", "a", "--about", "b")).toBe(1);
    expect(await run("1.png", "--about", "x")).toBe(1);
    expect(h.err()).toContain("add --options");
    expect(await run("--choice", "Yes", "--about", "x".repeat(121))).toBe(2);
    expect(h.err()).toContain("121 characters");
    expect(client.calls.filter((c) => c.method === "ask").length).toBe(asks);
  });

  test("a full lane prints the server's message and hint and exits 2; --json prints JSON", async () => {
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

    // --json prints the result as JSON on stdout, and warnings on stderr.
    const ok = fakeClient({
      hasBlob: () => true,
      ask: () => ({ ask: makeAsk(), replaced: [], warnings: ["no thing"] }),
    });
    const j = harness(ok, { cwd });
    expect(await j.run(["ask", "Q", "a.png", "--json"])).toBe(0);
    expect(JSON.parse(j.out()).ask.id).toBe(7);
    expect(j.err()).toContain("warning: no thing");
  });

  test("the wake command never appears in any request, and a waker is started for it", async () => {
    const cwd = files({ "a.png": "a" });
    const client = askClient();
    const h = harness(client, { cwd });
    const command = "notify-agent --secret-marker-8231";
    expect(await h.run(["ask", "Q", "a.png", "--thing", "t", "--wake", command])).toBe(0);
    expect(JSON.stringify(client.calls)).not.toContain("secret-marker-8231");
    const wakes = listWaiting(h.ctx.env.SHOWBY_HOME as string);
    expect(wakes.map((w) => w.wake.command)).toEqual([command]);
    expect(wakes[0]?.wake).toMatchObject({ askId: 7, project: "test", lane: "lane", cwd });

    // On a remote Showby it starts a background waker when none is running.
    const remote = harness(askClient(), {
      cwd,
      env: { SHOWBY_URL: "http://showby.example.test:4747", SHOWBY_TOKEN: "t" },
    });
    const started: string[][] = [];
    remote.ctx.background = (args) => void started.push(args);
    expect(await remote.run(["ask", "Q", "a.png", "--wake", "true"])).toBe(0);
    expect(started).toEqual([["waker"]]);
    expect(remote.err()).toContain("Started a waker in the background");
    const [stored] = listWaiting(remote.ctx.env.SHOWBY_HOME as string);
    expect(stored?.wake.server).toBe("http://showby.example.test:4747");
    // The token came from the environment, so the wake keeps it; a saved login's is not copied.
    expect(stored?.wake.token).toBe("t");
    expect(wakes[0]?.wake.token).toBeUndefined();

    // With a waker already holding the lock, no second one starts.
    const release = lockWaker(remote.ctx.env.SHOWBY_HOME as string);
    expect(await remote.run(["ask", "Q", "a.png", "--wake", "true"])).toBe(0);
    expect(started).toHaveLength(1);
    release?.();
  });

  test("an ask without --wake takes SHOWBY_WAKE, then its lane's default, then its project's; --no-wake none", async () => {
    const cwd = files({ "a.png": "a" });
    const home = tempDir();
    const at = (env: Record<string, string> = {}) =>
      harness(askClient(), { cwd, env: { SHOWBY_HOME: home, ...env } });
    const woken = async (args: string[], env?: Record<string, string>) => {
      rmSync(join(home, "wakes"), { recursive: true, force: true });
      const h = at(env);
      expect(await h.run(["ask", "Q", "a.png", ...args])).toBe(0);
      return { command: listWaiting(home)[0]?.wake.command, out: h.out() };
    };
    expect((await woken([])).command).toBeUndefined();

    expect(await at().run(["wake", "set", "wake-project"])).toBe(0);
    const project = await woken([]);
    expect(project.command).toBe("wake-project");
    expect(project.out).toContain("wake: the default for test, runs when the answer arrives");
    // Only --lane names a lane, so the checkout's lane (SHOWBY_LANE) set the project's default.
    expect(await at().run(["wake", "set", "wake-lane", "--lane", "lane"])).toBe(0);
    expect((await woken([])).command).toBe("wake-lane");
    expect((await woken([], { SHOWBY_LANE: "other" })).command).toBe("wake-project");
    expect((await woken([], { SHOWBY_WAKE: "wake-env" })).command).toBe("wake-env");
    expect((await woken(["--wake", "wake-flag"], { SHOWBY_WAKE: "wake-env" })).command).toBe(
      "wake-flag",
    );
    expect((await woken(["--no-wake"], { SHOWBY_WAKE: "wake-env" })).command).toBeUndefined();
    expect(await at().run(["ask", "Q", "a.png", "--wake", "x", "--no-wake"])).toBe(1);

    const list = at();
    expect(await list.run(["wake"])).toBe(0);
    expect(list.out()).toBe(
      "test: wake-project\ntest/lane: wake-lane\nA default applies only to asks made outside a T3 Code thread (a script, a terminal); an ask made in one wakes that thread.\n",
    );
    expect(await at().run(["wake", "clear", "--lane", "lane"])).toBe(0);
    const cleared = at();
    expect(await cleared.run(["wake", "clear"])).toBe(0);
    expect(cleared.out()).toBe(
      "asks from project test have no default wake now. An ask made in a T3 Code thread still wakes that thread, and --wake names a wake for any ask.\n",
    );
    expect((await woken([])).command).toBeUndefined();
  });

  test("an ask made in a T3 Code thread wakes that thread, before any default, and remembers who asked", async () => {
    const cwd = files({ "a.png": "a" });
    const home = tempDir();
    const thread = { T3CODE_THREAD_ID: "thread-a", T3CODE_CLI_PATH: "/opt/t3 code/t3" };
    const at = (env: Record<string, string> = {}) =>
      harness(askClient(), { cwd, env: { SHOWBY_HOME: home, ...env } });
    const woken = async (args: string[], env?: Record<string, string>) => {
      rmSync(join(home, "wakes"), { recursive: true, force: true });
      const h = at(env);
      expect(await h.run(["ask", "Q", "a.png", ...args])).toBe(0);
      const asker = readerOf(home, DEFAULT_SERVER, 7);
      return { wake: listWaiting(home)[0]?.wake, out: h.out(), asker };
    };
    // Set by another thread for the project: it no longer catches this thread's asks.
    expect(await at().run(["wake", "set", "wake-project"])).toBe(0);
    const own = await woken([], thread);
    // Quoted for the shell the waker runs it with: sh, or cmd on Windows.
    expect(own.wake?.command).toBe(
      process.platform === "win32"
        ? '"/opt/t3 code/t3" thread send "thread-a" "Showby has something for you. Run showby answers and do what it says."'
        : "'/opt/t3 code/t3' thread send 'thread-a' 'Showby has something for you. Run showby answers and do what it says.'",
    );
    expect(own.wake?.session).toBe("t3:thread-a");
    expect(own.wake?.doorbell).toBe(true);
    expect(own.asker).toBe("t3:thread-a");
    expect(own.out).toContain(
      "wake: this T3 Code thread (thread-a), rung when the answer arrives, unless it was rung for something it has not read",
    );

    // --wake and SHOWBY_WAKE still come first, and the asker is remembered all the same.
    const flag = await woken(["--wake", "wake-flag"], thread);
    expect(flag.wake).toMatchObject({ command: "wake-flag", session: "t3:thread-a" });
    // A wake of its own is run per batch, as before: it is no doorbell.
    expect(flag.wake?.doorbell).toBeUndefined();
    expect((await woken([], { ...thread, SHOWBY_WAKE: "wake-env" })).wake?.command).toBe(
      "wake-env",
    );
    const none = await woken(["--no-wake"], thread);
    expect(none.wake).toBeUndefined();
    expect(none.asker).toBe("t3:thread-a");

    // Outside any session the defaults apply, and no asker is known.
    const outside = await woken([]);
    expect(outside.wake?.command).toBe("wake-project");
    expect(outside.wake?.session).toBeUndefined();
    expect(outside.asker).toBeUndefined();

    // A session Showby cannot wake on its own is still known as the asker; defaults wake it.
    const claude = await woken([], { CLAUDE_CODE_SESSION_ID: "s-1" });
    expect(claude.wake).toMatchObject({ command: "wake-project", session: "claude-code:s-1" });
    expect(claude.asker).toBe("claude-code:s-1");
  });

  test("an ask whose wake sends to another T3 Code thread is read by that thread, and rings it once", async () => {
    const cwd = files({ "a.png": "a" });
    const home = tempDir();
    const child = { T3CODE_THREAD_ID: "child", T3CODE_CLI_PATH: "/bin/t3" };
    const asked = async (wake: string) => {
      rmSync(join(home, "wakes"), { recursive: true, force: true });
      const h = harness(askClient(), { cwd, env: { SHOWBY_HOME: home, ...child } });
      expect(await h.run(["ask", "Q", "a.png", "--wake", wake])).toBe(0);
      return {
        wake: listWaiting(home)[0]?.wake,
        reader: readerOf(home, DEFAULT_SERVER, 7),
        out: h.out(),
      };
    };
    const parent = await asked('/bin/t3 thread send parent "Run showby answers"');
    expect(parent.reader).toBe("t3:parent");
    expect(parent.wake).toMatchObject({ session: "t3:parent", doorbell: true });
    expect(parent.out).toContain("read by: T3 Code thread (parent), which the wake sends to");
    // The wake Showby builds for a thread whose id has a quote, for sh and for cmd, names it.
    for (const platform of ["linux", "win32"] as const) {
      const own = askingSession({ T3CODE_THREAD_ID: "it's", T3CODE_CLI_PATH: "/bin/t3" }, platform);
      expect(threadOf(own?.wake as string)).toBe("it's");
    }
    expect(threadOf('ntfy publish x "thread send failed"')).toBeUndefined();
    expect(threadOf("t3   thread\tsend   'a b'  \"hi there\" more")).toBe("a b");
    expect(threadOf("t3 thread send parent --wait hi")).toBe("parent");
    // A wake that names no one thread for certain leaves the answer with the thread that asked.
    for (const wake of [
      "./notify.sh",
      '/bin/t3 thread send "$T3CODE_THREAD_ID" hi',
      "t3 thread send a x; t3 thread send b y",
      // Doing anything else besides, it is a command of its own, run every time, whole.
      '[ "$SHOWBY_CHOICE" = Merge ] && gh pr merge 12; t3 thread send parent hi',
      "t3 thread send parent hi | tee log",
      // A flag is not a thread.
      "t3 thread send --wait parent hi",
      "/bin/t3 thread send parent",
    ]) {
      const own = await asked(wake);
      expect(own.reader).toBe("t3:child");
      expect(own.wake?.doorbell).toBeUndefined();
    }
  });

  test("showby wake says defaults catch only asks made outside a session, and warns about one set to a thread", async () => {
    const home = tempDir();
    const at = () => harness(askClient(), { env: { SHOWBY_HOME: home } });
    const set = at();
    expect(await set.run(["wake", "set", "/bin/t3 thread send 'thread-a' -"])).toBe(0);
    expect(set.out()).toContain(
      "This wakes one T3 Code thread. An ask made in a T3 Code thread wakes that thread instead, so asks from other threads no longer use this default",
    );
    const list = at();
    expect(await list.run(["wake"])).toBe(0);
    expect(list.out()).toContain("only to asks made outside a T3 Code thread");
    const plain = at();
    expect(await plain.run(["wake", "set", "./after-review.sh", "--lane", "x"])).toBe(0);
    expect(plain.out()).not.toContain("This wakes one T3 Code thread");
  });
});

describe("a clip whose index sits at the end", () => {
  const box = (type: string, ...parts: (Uint8Array | string)[]) => {
    const body = Buffer.concat(
      parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : p)),
    );
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const ftyp = box("ftyp", "isom", u32(0), "isom");
  const stco = box("stco", u32(0), u32(1), u32(ftyp.length + 8));
  const moov = box("moov", box("trak", box("mdia", box("minf", box("stbl", stco)))));
  const clip = Buffer.concat([ftyp, box("mdat", "FRAME"), moov]);

  test("goes up with its index moved to the front, under its own name, and says so", async () => {
    const cwd = tempDir();
    writeFileSync(join(cwd, "take.mp4"), clip);
    const sent: { sha: string; bytes: Uint8Array; path: string }[] = [];
    const client = fakeClient({
      hasBlob: () => false,
      putBlob: async (sha: string, file: Blob & { name?: string }) => {
        sent.push({ sha, bytes: await file.bytes(), path: file.name ?? "" });
        return { sha256: sha, size: file.size };
      },
      ask: () => ({ ask: makeAsk(), replaced: [], warnings: [] }),
    });
    const h = harness(client, { cwd });
    expect(await h.run(["ask", "Does it play?", "take.mp4", "--choice", "Yes"])).toBe(0);
    const [up] = sent;
    expect(up!.bytes.length).toBe(clip.length);
    expect(Buffer.from(up!.bytes.subarray(ftyp.length + 4, ftyp.length + 8)).toString()).toBe(
      "moov",
    );
    // The chunk offset now points past moov, at the same frame.
    const at = Buffer.from(up!.bytes).indexOf("stco") + 12;
    const offset = Buffer.from(up!.bytes).readUInt32BE(at);
    expect(Buffer.from(up!.bytes.subarray(offset, offset + 5)).toString()).toBe("FRAME");
    const input = client.calls.find((c) => c.method === "ask")?.args[0] as AskInput;
    expect(input.files[0]).toMatchObject({ name: "take.mp4", blob: up!.sha });
    expect(h.err()).toContain("Moved the index (moov) of take.mp4 to the front");
    // The copy is gone; the agent's own file is untouched.
    expect(existsSync(up!.path)).toBe(false);
    expect(Buffer.compare(readFileSync(join(cwd, "take.mp4")), clip)).toBe(0);
  });

  test("a clip far heavier than a phone needs is named with the line that makes a lighter one", () => {
    const probed = { mime: "video/mp4", width: 1280, height: 720, duration: 16 };
    const warning = bitrateWarning("sovereign-3.mp4", 11.6e6, probed);
    expect(warning).toContain("sovereign-3.mp4 is 5.8 Mbit/s for 1280×720 video");
    expect(warning).toContain(
      "ffmpeg -i sovereign-3.mp4 -c:v libopenh264 -b:v 2M -pix_fmt yuv420p -movflags +faststart sovereign-3-phone.mp4",
    );
    expect(bitrateWarning("light.mp4", 4e6, probed)).toBeUndefined();
    expect(bitrateWarning("song.m4a", 11.6e6, { mime: "audio/mp4", duration: 16 })).toBeUndefined();
  });
});

describe("repeats", () => {
  test.skipIf(!ffmpeg)("a quick clip over 15 s is refused before it goes up", async () => {
    const cwd = tempDir();
    const made = Bun.spawnSync(
      [ffmpeg!, "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=5:duration=16"].concat(
        ["-c:v", "ffv1", join(cwd, "long.mkv")],
      ),
    );
    expect(made.exitCode).toBe(0);
    const client = askClient();
    const h = harness(client, { cwd });
    expect(await h.run(["ask", "Keep?", "long.mkv", "--quick", "--thing", "t"])).toBe(2);
    expect(client.calls.filter((c) => ["putBlob", "ask"].includes(c.method))).toEqual([]);
    expect(h.err()).toContain("A quick clip or sound is at most 15 s; long.mkv is 16.0 s");
    // An ordinary ask takes it.
    expect(await h.run(["ask", "Keep?", "long.mkv", "--thing", "t"])).toBe(0);
  });

  test("--again is sent only when given", async () => {
    const cwd = files({ "a.png": "png" });
    const client = askClient();
    const h = harness(client, { cwd });
    expect(await h.run(["ask", "Q", "a.png", "--thing", "t", "--no-wake"])).toBe(0);
    expect(await h.run(["ask", "Q", "a.png", "--thing", "t", "--no-wake", "--again"])).toBe(0);
    const sent = client.calls.filter((c) => c.method === "ask").map((c) => c.args[0] as AskInput);
    expect(sent.map((input) => input.again)).toEqual([undefined, true]);
  });
});
