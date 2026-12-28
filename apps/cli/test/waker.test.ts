import { describe, expect, setSystemTime, test } from "bun:test";
import type { Socket } from "bun";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { type Ask, type Letter, ShowbyError } from "@showby/protocol";
import { saveLogin, tokenFor } from "../src/config.ts";
import { askingSession, sessionName } from "../src/waker/asker.ts";
import {
  liveUrl,
  OPEN_QUESTION,
  RING_AGAIN_MS,
  runWaker,
  shellExec,
  type LiveSocket,
} from "../src/waker/run.ts";
import {
  addWake,
  listFinished,
  listWaiting,
  lockWaker,
  rememberReader,
  rungFor,
  setRung,
  setHoldWake,
  setLooked,
  splitLane,
  wakeKey,
  wakerRunning,
  wakesDir,
  type Wake,
} from "../src/waker/store.ts";
import { fakeClient, harness, makeAsk, makeLetter, tempDir } from "./helpers.ts";

const SERVER = "http://127.0.0.1:4747";

function wake(overrides: Partial<Wake> = {}): Wake {
  return {
    server: SERVER,
    project: "test",
    lane: "lane",
    askId: 7,
    command: "wake-the-agent --marker-5521",
    cwd: tempDir(),
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

/** A live feed that never opens, as from a server without one. */
function noLive(): LiveSocket {
  const target = new EventTarget();
  setTimeout(() => target.dispatchEvent(new Event("close")), 5);
  return {
    addEventListener: (type: string, listener: () => void) =>
      target.addEventListener(type, listener),
    close() {},
  } as LiveSocket;
}

async function until(done: () => boolean, ms = 2000): Promise<void> {
  for (const end = Date.now() + ms; !done() && Date.now() < end;) await Bun.sleep(10);
}

/** Leave only the initial inbox check and the scan for new wakes active. */
function quietLive(): LiveSocket {
  return { addEventListener() {}, ping() {}, close() {}, terminate() {} };
}

function inboxWith(letters: Letter[]) {
  return fakeClient({
    inbox: (input: { ask?: number }) => ({
      letters: letters.filter((l) => input.ask === undefined || l.askId === input.ask),
    }),
  });
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/**
 * A stand-in for the T3 Code CLI, in a folder with a space. `thread show` says what its state
 * file holds: a question open, none, a failure or nonsense; `thread send` writes what it got.
 */
function fakeT3() {
  const folder = join(tempDir(), "t3 code");
  mkdirSync(folder);
  const file = (name: string) => join(folder, name);
  writeFileSync(
    file("t3.ts"),
    `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const at = (name) => ${JSON.stringify(folder)} + "/" + name;
if (args[1] === "send") appendFileSync(at("sent.jsonl"), JSON.stringify(args) + "\\n");
else if (args[1] === "show") {
  appendFileSync(at("shows"), args.join(" ") + "\\n");
  const state = readFileSync(at("state"), "utf8").trim();
  if (state === "fail") process.exit(1);
  if (state === "nonsense") console.log("Thread is lovely today");
  else console.log(JSON.stringify({ thread: { threadId: args[2], pendingRequestCount: state === "open" ? 1 : 0 }, messages: [] }));
}
`,
  );
  const windows = process.platform === "win32";
  const cli = file(windows ? "t3.cmd" : "t3");
  writeFileSync(
    cli,
    windows
      ? `@"${process.execPath}" "%~dp0t3.ts" %*\r\n`
      : `#!/bin/sh\nexec '${process.execPath}' '${file("t3.ts")}' "$@"\n`,
  );
  if (!windows) chmodSync(cli, 0o755);
  const lines = (name: string) =>
    existsSync(file(name))
      ? readFileSync(file(name), "utf8").trim().split("\n").filter(Boolean)
      : [];
  return {
    bell: askingSession({ T3CODE_THREAD_ID: "thread-a", T3CODE_CLI_PATH: cli })?.wake as string,
    set: (state: "open" | "none" | "fail" | "nonsense") => writeFileSync(file("state"), state),
    sent: () => lines("sent.jsonl").map((line) => JSON.parse(line) as string[]),
    shows: () => lines("shows"),
  };
}
const lettersFor = (...ids: number[]) =>
  inboxWith(ids.map((id) => makeLetter({ id, askId: id, project: "p", lane: "l" })));

describe("waker", () => {
  test("a session's key is said with the id its tool gives", () => {
    expect(sessionName("t3:thread-a")).toBe("T3 Code thread (thread-a)");
    expect(sessionName("claude-code:s-1")).toBe("Claude Code session (s-1)");
    expect(sessionName("codex:c-1")).toBe("Codex thread (c-1)");
    expect(sessionName("someone")).toBe("someone");
  });

  test("a manual waker only uses SHOWBY_TOKEN for the selected server, including in commands", async () => {
    const h = harness(fakeClient({}), { env: { SHOWBY_TOKEN: "from-env" } });
    const primary = "http://127.0.0.1:4848";
    saveLogin(h.ctx.cwd, { url: primary + "/" });
    const tokens: Record<string, string | undefined> = {};
    h.ctx.makeClient = ({ baseUrl, token }) => {
      tokens[baseUrl] = token;
      return fakeClient({
        getAsk: () => ({ ask: makeAsk() }),
        inbox: () => ({ letters: [makeLetter()] }),
      });
    };
    const commands: Record<string, string> = {};
    for (const server of [primary, SERVER]) {
      const cwd = tempDir();
      writeFileSync(join(cwd, "env.ts"), 'console.log(process.env.SHOWBY_TOKEN ?? "absent")');
      addWake(h.ctx.cwd, wake({ server, cwd, command: `"${process.execPath}" env.ts > token` }));
      commands[server] = join(cwd, "token");
    }
    expect(await h.run(["waker", "--once"])).toBe(0);
    expect({
      tokens,
      primary: readFileSync(commands[primary]!, "utf8").trim(),
      other: readFileSync(commands[SERVER]!, "utf8").trim(),
    }).toEqual({
      tokens: { [primary]: "from-env", [SERVER]: undefined },
      primary: "from-env",
      other: "absent",
    });
  });

  for (const code of ["unauthorized", "unreachable"] as const) {
    test(`--once exits with an error for an ${code} inbox`, async () => {
      const error = new ShowbyError(code, "Inbox failed.");
      const fail = () => {
        throw error;
      };
      const h = harness(fakeClient({ getAsk: fail, inbox: fail }));
      addWake(h.ctx.cwd, wake());
      expect(await h.run(["waker", "--once"])).toBe(1);
      expect(h.err()).toContain("Inbox failed.");
      expect(listWaiting(h.ctx.cwd)).toHaveLength(1);
    });
  }

  test("--once exits with an error when a wake runs out of tries", async () => {
    const h = harness(fakeClient({}));
    addWake(h.ctx.cwd, wake({ command: "exit 1", attempts: 4, letter: makeLetter() }));
    expect(await h.run(["waker", "--once"])).toBe(1);
    expect(h.out()).toContain("gave up on 1");
    expect(listFinished(h.ctx.cwd, "failed")).toHaveLength(1);
  });

  test("a running waker uses a new saved login for the inbox and checks watch again", async () => {
    const stateDir = tempDir();
    const ctx = { env: { SHOWBY_HOME: stateDir } };
    saveLogin(stateDir, { url: SERVER, token: "old" });
    addWake(stateDir, wake());
    const reads: (string | undefined)[] = [];
    const sockets: (string | undefined)[] = [];
    const controller = new AbortController();
    const done = runWaker({
      stateDir,
      tokenFor: (server) => tokenFor(ctx, server),
      clientFor: (_, token) =>
        fakeClient({
          getAsk: ({ id }: { id: number }) => {
            if (token === "old") throw new ShowbyError("forbidden", "No watch scope.");
            return { ask: makeAsk({ id, state: id === 7 ? "withdrawn" : "open" }) };
          },
          inbox: () => {
            reads.push(token);
            return { letters: [] };
          },
        }),
      openLive: (_, token) => {
        sockets.push(token);
        return quietLive();
      },
      signal: controller.signal,
      quietMs: 0,
      scanMs: 10,
    });
    await until(() => reads.length > 0);
    saveLogin(stateDir, { url: SERVER, token: "new" });
    addWake(stateDir, wake({ askId: 8 }));
    await until(() => reads.length > 1);
    controller.abort();
    await done;
    expect(reads).toEqual(["old", "new"]);
    expect(sockets).toEqual(["old", "new"]);
    expect(listFinished(stateDir, "dropped").map((s) => s.wake.askId)).toEqual([7]);
  });

  test("a stored wake survives a restart, runs once, and never leaves this machine", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    const runs: number[] = [];
    const exec = async (batch: Wake[]) => (runs.push(...batch.map((w) => w.askId)), 0);

    // First waker starts before the answer exists: nothing runs, the wake stays.
    await runWaker({ stateDir, clientFor: () => inboxWith([]), once: true, exec });
    expect(runs).toEqual([]);
    expect(listWaiting(stateDir)).toHaveLength(1);

    // A fresh waker (a restart) finds the stored wake and the answer.
    const client = inboxWith([makeLetter()]);
    await runWaker({ stateDir, clientFor: () => client, once: true, exec });
    expect(runs).toEqual([7]);
    expect(listWaiting(stateDir)).toHaveLength(0);
    expect(listFinished(stateDir, "done").map((s) => s.wake.askId)).toEqual([7]);

    // Restarting again does not run it a second time, and the letter was never acked.
    await runWaker({ stateDir, clientFor: () => client, once: true, exec });
    expect(runs).toEqual([7]);
    expect(client.calls.some((c) => c.method === "ack")).toBe(false);
    // Its requests never carry the command.
    expect(JSON.stringify(client.calls)).not.toContain("marker-5521");
  });

  test("two wakers never run the same wake twice", async () => {
    const stateDir = tempDir();
    for (const askId of [1, 2, 3]) addWake(stateDir, wake({ askId }));
    const letters = [1, 2, 3].map((askId) => makeLetter({ id: askId, askId }));
    const runs: number[] = [];
    const exec = async (batch: Wake[]) => {
      runs.push(...batch.map((w) => w.askId));
      await Bun.sleep(30);
      return 0;
    };
    await Promise.all(
      [0, 1, 2, 3].map(() =>
        runWaker({ stateDir, clientFor: () => inboxWith(letters), once: true, exec }),
      ),
    );
    expect(runs.toSorted()).toEqual([1, 2, 3]);
    // Only one waker at a time holds the lock of a state directory.
    const release = lockWaker(stateDir);
    expect(release).toBeDefined();
    expect(lockWaker(stateDir)).toBeUndefined();
    expect(wakerRunning(stateDir)).toBe(true);
    release?.();
    expect(wakerRunning(stateDir)).toBe(false);
  });

  test("two wakers started together leave one running", async () => {
    const stateDir = tempDir();
    const controller = new AbortController();
    const options = {
      stateDir,
      clientFor: () => inboxWith([]),
      openLive: noLive,
      signal: controller.signal,
      quietMs: 0,
      scanMs: 20,
    };
    let ended = 0;
    const both = [runWaker(options), runWaker(options)].map((run) => run.finally(() => ended++));
    await until(() => ended > 0, 500);
    // The one that lost the race has already gone; the other runs until stopped.
    expect(ended).toBe(1);
    expect(wakerRunning(stateDir)).toBe(true);
    controller.abort();
    await Promise.all(both);
    expect(wakerRunning(stateDir)).toBe(false);
  });

  test("a lock left by a waker that died does not stop a new one, which takes back its claims", async () => {
    const stateDir = tempDir();
    // A waker that took the lock and was killed, leaving its lock file behind.
    const store = resolve(import.meta.dir, "../src/waker/store.ts");
    await using holder = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { lockWaker } = await import(${JSON.stringify(store)}); lockWaker(${JSON.stringify(stateDir)}); await Bun.sleep(1); Bun.gc(true); console.log("held"); setInterval(() => {}, 1000);`,
      ],
      { stdout: "pipe" },
    );
    const reader = holder.stdout.getReader();
    await reader.read();
    expect(wakerRunning(stateDir)).toBe(true);
    holder.kill(9);
    await holder.exited;
    expect(readdirSync(wakesDir(stateDir))).toContain("waker.lock");
    // Its claim names a process that is alive now (this one), as after a reboot reuses the id.
    const key = wakeKey(SERVER, 7);
    mkdirSync(join(wakesDir(stateDir), "running"), { recursive: true });
    writeFileSync(
      join(wakesDir(stateDir), "running", `${process.pid}~${key}.json`),
      JSON.stringify(wake()),
    );
    const runs: number[] = [];
    await runWaker({
      stateDir,
      clientFor: () => inboxWith([makeLetter()]),
      once: true,
      exec: async (batch) => (runs.push(...batch.map((w) => w.askId)), 0),
    });
    expect(runs).toEqual([7]);
  });

  test("a wake whose folder was removed since runs in the nearest one still there", async () => {
    const dir = tempDir();
    const gone = join(dir, "worktrees", "done", "out");
    const command = process.platform === "win32" ? "cd > ran.txt" : "pwd > ran.txt";
    expect(await shellExec([wake({ cwd: gone, command })])).toBe(0);
    expect(existsSync(join(dir, "ran.txt"))).toBe(true);
  });

  test("a slow wake holds up no other, and --once returns only when both have finished", async () => {
    const stateDir = tempDir();
    // Different commands, so they are not one batch.
    addWake(stateDir, wake({ askId: 1, command: "wake-one" }));
    addWake(stateDir, wake({ askId: 2, command: "wake-two" }));
    const letters = [1, 2].map((askId) => makeLetter({ id: askId, askId }));
    // Whichever is run first is slow, as a command running a whole agent turn.
    let slow: number | undefined;
    const finished: number[] = [];
    const exec = async ([w]: Wake[]) => {
      if (!w) return 1;
      slow ??= w.askId;
      if (w.askId === slow) await Bun.sleep(300);
      finished.push(w.askId);
      return 0;
    };
    const result = await runWaker({
      stateDir,
      clientFor: () => inboxWith(letters),
      once: true,
      exec,
    });
    expect(result.ran).toBe(2);
    // The other finished while the slow one ran, and --once waited for the slow one.
    expect(finished).toEqual([3 - (slow as number), slow as number]);
    expect(listFinished(stateDir, "done")).toHaveLength(2);
  });

  test("each wake reads its lane with its agent's own token, and runs with it; settled, it keeps none", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake({ askId: 1, project: "pa", token: "token-a" }));
    addWake(stateDir, wake({ askId: 2, project: "pb", token: "token-b" }));
    if (process.platform !== "win32") {
      for (const name of readdirSync(wakesDir(stateDir)).filter((n) => n.endsWith(".json"))) {
        expect(statSync(join(wakesDir(stateDir), name)).mode & 0o777).toBe(0o600);
      }
    }
    const letters = [
      makeLetter({ id: 1, askId: 1, project: "pa" }),
      makeLetter({ id: 2, askId: 2, project: "pb" }),
    ];
    const reads: string[] = [];
    // Each token may only read its own project, as a token limited with --project.
    const clientFor = (_server: string, token?: string) =>
      fakeClient({
        inbox: (input: { project: string }) => {
          reads.push(`${token}:${input.project}`);
          if (token !== `token-${input.project.slice(1)}`) {
            throw new ShowbyError("forbidden", "This token may not use that project.");
          }
          return { letters: letters.filter((l) => l.project === input.project) };
        },
      });
    const ran: string[] = [];
    await runWaker({
      stateDir,
      clientFor,
      once: true,
      exec: async (batch) => (ran.push(...batch.map((w) => `${w.askId}:${w.token}`)), 0),
    });
    expect(ran.toSorted()).toEqual(["1:token-a", "2:token-b"]);
    expect(reads.toSorted()).toEqual(["token-a:pa", "token-b:pb"]);
    const done = readdirSync(join(wakesDir(stateDir), "done"));
    expect(done).toHaveLength(2);
    for (const name of done) {
      expect(readFileSync(join(wakesDir(stateDir), "done", name), "utf8")).not.toContain("token-");
    }
  });

  test("a valid token cannot wake a revoked agent in the same lane", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake({ askId: 1, token: "revoked" }));
    addWake(stateDir, wake({ askId: 2, token: "valid" }));
    const ran: number[] = [];
    await runWaker({
      stateDir,
      once: true,
      clientFor: (_, token) =>
        fakeClient({
          inbox: () => {
            if (token === "revoked") throw new ShowbyError("unauthorized", "Token revoked.");
            return { letters: [1, 2].map((askId) => makeLetter({ id: askId, askId })) };
          },
        }),
      exec: async (batch) => (ran.push(...batch.map((w) => w.askId)), 0),
    });
    expect(ran).toEqual([2]);
    expect(listWaiting(stateDir).map((s) => s.wake.askId)).toEqual([1]);
  });

  test("a lane its token may not read is said to be refused, not unreachable", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake({ token: "other" }));
    let said = "";
    await runWaker({
      stateDir,
      clientFor: () =>
        fakeClient({
          inbox: () => {
            throw new ShowbyError("forbidden", 'This token may only use projects matching "pa".');
          },
        }),
      once: true,
      log: { write: (text) => void (said += text) },
    });
    expect(said).toContain("refused to show lane test/lane");
    expect(said).not.toContain("could not reach");
  });

  test("a failing command is retried with backoff, then marked failed", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    let runs = 0;
    let said = "";
    const options = {
      stateDir,
      clientFor: () => inboxWith([makeLetter()]),
      once: true,
      exec: async () => (runs++, 1),
      maxAttempts: 3,
      backoffMs: 20,
      log: { write: (text: string) => void (said += text) },
    };
    // The clock stands still between runs, so a slow machine cannot make a retry due early.
    const start = Date.now();
    setSystemTime(start);
    try {
      await runWaker(options);
      expect(runs).toBe(1);
      // Not due yet: a run right away does nothing.
      await runWaker(options);
      expect(runs).toBe(1);
      setSystemTime(start + 20);
      await runWaker(options);
      expect(runs).toBe(2);
      // The next wait is twice as long.
      setSystemTime(start + 59);
      await runWaker(options);
      expect(runs).toBe(2);
      setSystemTime(start + 60);
      await runWaker(options);
    } finally {
      setSystemTime();
    }
    expect(runs).toBe(3);
    expect(listFinished(stateDir, "failed")).toHaveLength(1);
    expect(listWaiting(stateDir)).toHaveLength(0);
    expect(said).toContain("gave up");
  });

  test("the command runs in the platform shell, in its folder, seeing the ask, project, lane, server and letter", async () => {
    const stateDir = tempDir();
    const cwd = tempDir();
    await Bun.write(
      join(cwd, "env.ts"),
      `console.log(JSON.stringify({ ask: process.env.SHOWBY_ASK, project: process.env.SHOWBY_PROJECT, lane: process.env.SHOWBY_LANE, url: process.env.SHOWBY_URL, token: process.env.SHOWBY_TOKEN, choice: process.env.SHOWBY_CHOICE, note: process.env.SHOWBY_NOTE, held: process.env.SHOWBY_HELD, wake: process.env.SHOWBY_WAKE ?? null, letter: JSON.parse(process.env.SHOWBY_LETTER ?? "null") }));`,
    );
    // The redirect needs the shell.
    addWake(
      stateDir,
      wake({ cwd, command: `"${process.execPath}" env.ts > env.json`, token: "agent-token" }),
    );
    const verdict = {
      id: 1,
      askId: 7,
      at: "",
      answer: { kind: "choice", choice: 1, text: "Ship it" },
    };
    const result = await runWaker({
      stateDir,
      clientFor: () => inboxWith([makeLetter({ verdict } as Partial<Letter>)]),
      once: true,
      // The waker's own token and default wake, from whoever started it, never reach the command.
      env: { ...process.env, SHOWBY_TOKEN: "waker-token", SHOWBY_WAKE: "wake-someone-else" },
    });
    expect(result.ran).toBe(1);
    const seen = JSON.parse(readFileSync(join(cwd, "env.json"), "utf8"));
    expect(seen).toMatchObject({
      ask: "7",
      project: "test",
      lane: "lane",
      url: SERVER,
      token: "agent-token",
      choice: "B",
      note: "Ship it",
      held: "",
      wake: null,
    });
    expect(seen.letter.choiceLabel).toBe("B");
  });

  test("a T3 Code thread's own wake reaches its CLI with the thread and the words as one argument each", async () => {
    const stateDir = tempDir();
    // A stand-in for the T3 Code CLI in a folder with a space, which writes the arguments it got.
    const folder = join(tempDir(), "t3 code");
    mkdirSync(folder);
    await Bun.write(
      join(folder, "args.ts"),
      `await Bun.write(${JSON.stringify(join(folder, "args.json"))}, JSON.stringify(process.argv.slice(2)));`,
    );
    const windows = process.platform === "win32";
    const cli = join(folder, windows ? "t3.cmd" : "t3");
    writeFileSync(
      cli,
      windows
        ? `@"${process.execPath}" "%~dp0args.ts" %*\r\n`
        : `#!/bin/sh\nexec '${process.execPath}' '${join(folder, "args.ts")}' "$@"\n`,
    );
    if (!windows) chmodSync(cli, 0o755);
    const session = askingSession({ T3CODE_THREAD_ID: "thread-a", T3CODE_CLI_PATH: cli });
    addWake(stateDir, wake({ command: session?.wake as string, session: session?.id }));
    const result = await runWaker({
      stateDir,
      clientFor: () => inboxWith([makeLetter()]),
      once: true,
    });
    expect(result.ran).toBe(1);
    expect(JSON.parse(readFileSync(join(folder, "args.json"), "utf8"))).toEqual([
      "thread",
      "send",
      "thread-a",
      "Showby has something for you. Run showby answers and do what it says.",
    ]);
  });

  test("a hold's wake runs once for each ask its pattern holds, with retries and a failed record", async () => {
    const stateDir = tempDir();
    const cwd = tempDir();
    setHoldWake(stateDir, {
      server: SERVER,
      pattern: "crew/*",
      command: "wake-the-holder",
      cwd,
      createdAt: new Date().toISOString(),
    });
    const held = [
      makeAsk({ id: 20, state: "held", project: "crew", lane: "a" }),
      makeAsk({ id: 21, state: "held", project: "other", lane: "a" }),
    ];
    // The asker's own wake for ask 20 waits for its answer, apart from the holder's.
    addWake(stateDir, wake({ askId: 20, project: "crew", lane: "a" }));
    const client = fakeClient({ held: () => ({ asks: held }), inbox: () => ({ letters: [] }) });
    const runs: Array<[Wake, Letter | undefined]> = [];
    let code = 1;
    const exec = async (batch: Wake[]) => (
      runs.push(...batch.map((w) => [w, w.letter] as [Wake, Letter | undefined])),
      code
    );
    const run = () =>
      runWaker({
        stateDir,
        clientFor: () => client,
        once: true,
        exec,
        backoffMs: 1,
        maxAttempts: 2,
      });

    await run();
    expect(runs.map(([w, l]) => [w.askId, w.held, w.command, w.cwd, l])).toEqual([
      [20, "crew/*", "wake-the-holder", cwd, undefined],
    ]);
    // It failed, so it waits to be tried again; the asker's wake still waits for the answer.
    expect(
      listWaiting(stateDir)
        .map((s) => s.key)
        .toSorted(),
    ).toEqual([wakeKey(SERVER, 20), `${wakeKey(SERVER, 20)}-held`]);
    await Bun.sleep(5);
    await run();
    expect(runs).toHaveLength(2);
    expect(listFinished(stateDir, "failed").map((s) => s.wake.askId)).toEqual([20]);
    // Once settled, the same held ask never wakes its holder again; a newly held one does.
    code = 0;
    held.push(makeAsk({ id: 22, state: "held", project: "crew", lane: "b" }));
    await run();
    expect(runs.map(([w]) => w.askId)).toEqual([20, 20, 22]);
    expect(listFinished(stateDir, "done").map((s) => s.wake.held)).toEqual(["crew/*"]);
    expect(JSON.stringify(client.calls)).not.toContain("wake-the-holder");
  });

  test("the waker reads each lane within its project, a wake written before projects too", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake({ askId: 8, project: "tool", lane: "main" }));
    // Written before projects: the lane names its project before the first slash.
    const path = addWake(stateDir, wake({ askId: 7 }));
    const old = JSON.parse(readFileSync(path, "utf8"));
    delete old.project;
    old.lane = "game/feature/x";
    writeFileSync(path, JSON.stringify(old));
    const letters = [
      makeLetter({ askId: 7, project: "game", lane: "feature/x" }),
      makeLetter({ id: 2, askId: 8, project: "tool", lane: "main" }),
    ];
    const client = fakeClient({
      inbox: (input: { project: string; lane: string }) => ({
        letters: letters.filter((l) => l.project === input.project && l.lane === input.lane),
      }),
    });
    const runs: string[] = [];
    const exec = async (batch: Wake[]) => (
      runs.push(...batch.map((w) => `${w.project}/${w.lane}/${w.askId}`)),
      0
    );
    await runWaker({ stateDir, clientFor: () => client, once: true, exec });
    expect(runs.toSorted()).toEqual(["game/feature/x/7", "tool/main/8"]);
    const asked = client.calls.filter((c) => c.method === "inbox").map((c) => c.args[0]);
    expect(asked).toContainEqual({ project: "game", lane: "feature/x" });
    expect(asked).toContainEqual({ project: "tool", lane: "main" });
    expect(splitLane("loose")).toEqual({ project: "default", lane: "loose" });
    expect(splitLane("/odd")).toEqual({ project: "default", lane: "/odd" });
  });

  test("without a live feed it long-polls the inbox and wakes when the letter arrives", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    let answered = false;
    const client = fakeClient({
      // A long-poll is held a little, as a server holds it.
      inbox: async (input: { wait?: number }) => {
        await Bun.sleep(input.wait ? 110 : 10);
        return { letters: answered ? [makeLetter()] : [] };
      },
    });
    const controller = new AbortController();
    const runs: number[] = [];
    const done = runWaker({
      stateDir,
      clientFor: () => client,
      openLive: noLive,
      signal: controller.signal,
      quietMs: 0,
      scanMs: 20,
      exec: async (batch) => (runs.push(...batch.map((w) => w.askId)), 0),
    });
    await Bun.sleep(60);
    expect(runs).toEqual([]);
    answered = true;
    await until(() => runs.length > 0);
    controller.abort();
    await done;
    expect(runs).toEqual([7]);
    const waits = client.calls.filter(
      (c) => c.method === "inbox" && "wait" in (c.args[0] as object),
    );
    expect(waits.length).toBeGreaterThan(0);
  });

  test("without a live feed it long-polls each wake's ask, so an old unread letter in the lane cannot make it spin", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    const stale = makeLetter({ id: 9, askId: 99 });
    let answered = false;
    const client = fakeClient({
      // As a server does: the answer comes at once when a letter matches, else the poll is held.
      inbox: async (input: { ask?: number; wait?: number }) => {
        const letters = [stale, ...(answered ? [makeLetter()] : [])].filter(
          (letter) => input.ask === undefined || letter.askId === input.ask,
        );
        if (letters.length === 0 && input.wait) await Bun.sleep(110);
        return { letters };
      },
    });
    const controller = new AbortController();
    const runs: number[] = [];
    const done = runWaker({
      stateDir,
      clientFor: () => client,
      openLive: noLive,
      signal: controller.signal,
      quietMs: 0,
      scanMs: 20,
      exec: async (batch) => (runs.push(...batch.map((w) => w.askId)), 0),
    });
    await Bun.sleep(400);
    const waits = () =>
      client.calls
        .filter((c) => c.method === "inbox" && "wait" in (c.args[0] as object))
        .map((c) => c.args[0]);
    expect(waits().length).toBeGreaterThan(0);
    expect(waits().length).toBeLessThan(6);
    for (const each of waits()) expect(each).toMatchObject({ ask: 7, wait: 25 });
    answered = true;
    await until(() => runs.length > 0);
    controller.abort();
    await done;
    expect(runs).toEqual([7]);
  });

  test("without a live feed and nothing left to follow, it waits for a new wake before connecting again", async () => {
    const stateDir = tempDir();
    // The answer comes at once, and its wake then waits the quiet out before its batch runs.
    addWake(stateDir, wake());
    const client = inboxWith([makeLetter()]);
    let opened = 0;
    const lines: string[] = [];
    const controller = new AbortController();
    const done = runWaker({
      stateDir,
      clientFor: () => client,
      openLive: () => (opened++, noLive()),
      log: { write: (text) => lines.push(text) },
      signal: controller.signal,
      scanMs: 20,
      exec: async () => 0,
    });
    await Bun.sleep(400);
    const inboxes = client.calls.filter((c) => c.method === "inbox").length;
    expect(opened).toBe(1);
    expect(lines.filter((l) => l.includes("would not open")).length).toBe(1);
    // A new wake gets a check of its own, and the live feed is tried again.
    addWake(stateDir, wake({ askId: 8 }));
    await until(() => opened > 1);
    controller.abort();
    await done;
    expect(opened).toBe(2);
    expect(inboxes).toBeLessThan(5);
  });

  test("with a live feed it reads the inbox only when told something changed", async () => {
    const stateDir = tempDir();
    const token = "live-token-31";
    let answered = false;
    const server = Bun.serve<undefined>({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request, self) {
        if (request.headers.get("authorization") !== `Bearer ${token}`) {
          return new Response("no", { status: 401 });
        }
        return self.upgrade(request) ? undefined : new Response("no", { status: 400 });
      },
      websocket: {
        open: (ws) => {
          ws.subscribe("live");
          ws.send(JSON.stringify({ seq: 1 }));
        },
        message() {},
      },
    });
    const url = `http://127.0.0.1:${server.port}`;
    expect(liveUrl(url)).toBe(`ws://127.0.0.1:${server.port}/api/live`);
    const client = fakeClient({
      inbox: () => ({ letters: answered ? [makeLetter()] : [] }),
      getAsk: () => ({ ask: makeAsk(), files: [], events: [] }),
    });
    const controller = new AbortController();
    const runs: number[] = [];
    const done = runWaker({
      stateDir,
      clientFor: () => client,
      tokenFor: () => token,
      signal: controller.signal,
      quietMs: 0,
      scanMs: 20,
      exec: async (batch) => (runs.push(...batch.map((w) => w.askId)), 0),
    });
    addWake(stateDir, wake({ server: url }));
    const inboxCalls = () => client.calls.filter((c) => c.method === "inbox");
    await until(() => server.subscriberCount("live") > 0 && inboxCalls().length > 0);
    await Bun.sleep(50);
    const settled = inboxCalls().length;
    // Quiet server: no more requests while nothing changes.
    await Bun.sleep(150);
    expect(inboxCalls().length).toBe(settled);
    expect(runs).toEqual([]);
    answered = true;
    server.publish("live", JSON.stringify({ seq: 2 }));
    await until(() => runs.length > 0);
    controller.abort();
    await done;
    server.stop(true);
    expect(runs).toEqual([7]);
    expect(inboxCalls().every((c) => !("wait" in (c.args[0] as object)))).toBe(true);
  });

  test("a live feed that goes silent without closing is replaced, and what it missed is read", async () => {
    const stateDir = tempDir();
    const server = Bun.serve<undefined>({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request, self) => (self.upgrade(request) ? undefined : new Response("no")),
      websocket: { open: (ws) => void ws.send(JSON.stringify({ seq: 1 })), message() {} },
    });
    // Between them, a relay that can stop forwarding one connection and leave it open.
    const relayed: { silent: boolean }[] = [];
    type Pair = { silent: boolean; up?: Socket; early: Buffer[] };
    const relay = Bun.listen<Pair>({
      port: 0,
      hostname: "127.0.0.1",
      socket: {
        async open(down) {
          const pair: Pair = { silent: false, early: [] };
          down.data = pair;
          relayed.push(pair);
          pair.up = await Bun.connect({
            port: server.port!,
            hostname: "127.0.0.1",
            socket: { data: (_, bytes) => void (pair.silent || down.write(bytes)) },
          });
          for (const bytes of pair.early) pair.up.write(bytes);
        },
        data({ data: pair }, bytes) {
          if (pair.silent) return;
          if (pair.up) pair.up.write(bytes);
          else pair.early.push(Buffer.from(bytes));
        },
        close: ({ data: pair }) => void pair.up?.end(),
      },
    });
    let answered = false;
    const client = fakeClient({
      inbox: () => ({ letters: answered ? [makeLetter()] : [] }),
      getAsk: () => ({ ask: makeAsk(), files: [], events: [] }),
    });
    const lines: string[] = [];
    const runs: number[] = [];
    const controller = new AbortController();
    addWake(stateDir, wake({ server: `http://127.0.0.1:${relay.port}` }));
    const done = runWaker({
      stateDir,
      clientFor: () => client,
      signal: controller.signal,
      log: { write: (text) => lines.push(text) },
      quietMs: 0,
      scanMs: 20,
      pingMs: 100,
      exec: async (batch) => (runs.push(...batch.map((w) => w.askId)), 0),
    });
    const silences = () => lines.filter((l) => l.includes("went silent")).length;
    // A quiet connection that answers its pings is kept.
    await Bun.sleep(600);
    expect([relayed.length, silences()]).toEqual([1, 0]);
    relayed[0]!.silent = true;
    answered = true;
    await until(() => runs.length > 0 && relayed.length > 1, 5000);
    expect(runs).toEqual([7]);
    expect([relayed.length, silences()]).toEqual([2, 1]);
    controller.abort();
    await done;
    relay.stop(true);
    server.stop(true);
  });

  test("a wake whose ask was withdrawn is moved to dropped, not deleted; without watch, none is", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    const client = fakeClient({
      inbox: () => ({ letters: [] }),
      getAsk: () => ({ ask: makeAsk({ state: "withdrawn" }), files: [], events: [] }),
    });
    const runs: number[] = [];
    await runWaker({
      stateDir,
      clientFor: () => client,
      once: true,
      exec: async (batch) => (runs.push(...batch.map((w) => w.askId)), 0),
    });
    expect(listWaiting(stateDir)).toHaveLength(0);
    const dropped = listFinished(stateDir, "dropped");
    expect(dropped.map((d) => d.wake.askId)).toEqual([7]);
    expect(dropped[0]?.wake.droppedReason).toContain("withdrawn");
    expect(runs).toEqual([]);

    // A token without the watch scope skips the ask check quietly.
    addWake(stateDir, wake());
    let said = "";
    const blind = fakeClient({
      inbox: () => ({ letters: [] }),
      getAsk: () => {
        throw new ShowbyError("forbidden", "This token may not do that.");
      },
    });
    await runWaker({
      stateDir,
      clientFor: () => blind,
      once: true,
      log: { write: (text) => void (said += text) },
    });
    expect(listWaiting(stateDir)).toHaveLength(1);
    expect(said).toBe("");
  });

  test("a wake whose ask was superseded follows the ask that replaced it, unless that has its own", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    const asks: Record<number, ReturnType<typeof makeAsk>> = {
      7: makeAsk({ id: 7, state: "superseded", replacedBy: 9 }),
      9: makeAsk({ id: 9, state: "superseded", replacedBy: 12 }),
      12: makeAsk({ id: 12 }),
    };
    let letters: Letter[] = [];
    const client = fakeClient({
      inbox: () => ({ letters }),
      getAsk: (input: { id: number }) => ({ ask: asks[input.id], files: [], events: [] }),
    });
    const runs: number[] = [];
    const options = {
      stateDir,
      clientFor: () => client,
      once: true,
      exec: async (batch: Wake[]) => (runs.push(...batch.map((w) => w.askId)), 0),
    };
    await runWaker(options);
    const waiting = listWaiting(stateDir);
    expect(waiting.map((w) => [w.key, w.wake.askId, w.wake.followed])).toEqual([
      [wakeKey(SERVER, 12), 12, [7]],
    ]);
    letters = [makeLetter({ askId: 12 })];
    await runWaker(options);
    expect(runs).toEqual([12]);

    // When the newer ask has a wake of its own, the old one is dropped instead.
    addWake(stateDir, wake());
    addWake(stateDir, wake({ askId: 12, command: "the newer one" }));
    letters = [];
    await runWaker(options);
    expect(listWaiting(stateDir).map((w) => w.wake.command)).toEqual(["the newer one"]);
    expect(listFinished(stateDir, "dropped").map((d) => d.wake.askId)).toEqual([7]);
  });

  for (const exit of [0, 1]) {
    test(`an earlier wake cannot reuse a replacement's unread answer after its command exited ${exit}`, async () => {
      const stateDir = tempDir();
      addWake(stateDir, wake({ command: "older" }));
      addWake(stateDir, wake({ askId: 8, command: "newer" }));
      let watch = false;
      const client = fakeClient({
        getAsk: ({ id }: { id: number }) => {
          if (!watch) throw new ShowbyError("forbidden", "No watch scope.");
          return {
            ask:
              id === 7
                ? makeAsk({ state: "superseded", replacedBy: 8 })
                : makeAsk({ id, state: "answered" }),
          };
        },
        inbox: () => ({ letters: [makeLetter({ askId: 8 })] }),
      });
      const runs: string[] = [];
      const options = {
        stateDir,
        once: true,
        clientFor: () => client,
        maxAttempts: 1,
        exec: async (batch: Wake[]) => (runs.push(...batch.map((w) => w.command)), exit),
      };
      await runWaker(options);
      watch = true;
      await runWaker(options);
      expect(runs).toEqual(["newer"]);
      expect(listFinished(stateDir, "dropped").map((s) => s.wake.askId)).toEqual([7]);
    });
  }

  test("following several replacements respects the newer wake in the middle", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake({ command: "older" }));
    addWake(stateDir, wake({ askId: 8, command: "newer" }));
    const client = fakeClient({
      getAsk: ({ id }: { id: number }) => ({
        ask: id === 9 ? makeAsk({ id }) : makeAsk({ id, state: "superseded", replacedBy: id + 1 }),
      }),
      inbox: () => ({ letters: [] }),
    });
    await runWaker({ stateDir, clientFor: () => client, once: true });
    expect(listWaiting(stateDir).map((s) => [s.wake.askId, s.wake.command])).toEqual([
      [9, "newer"],
    ]);
  });

  test("a replacement owns its answer while its command is still running", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    addWake(stateDir, wake({ askId: 8, command: "newer" }));
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<number>();
    const client = fakeClient({
      getAsk: async ({ id }: { id: number }) => {
        await started.promise;
        return {
          ask:
            id === 7
              ? makeAsk({ state: "superseded", replacedBy: 8 })
              : makeAsk({ id, state: "answered" }),
        };
      },
      inbox: () => ({ letters: [makeLetter({ askId: 8 })] }),
    });
    const controller = new AbortController();
    const done = runWaker({
      stateDir,
      clientFor: () => client,
      signal: controller.signal,
      quietMs: 0,
      openLive: quietLive,
      exec: () => {
        started.resolve();
        return finish.promise;
      },
    });
    await until(() => !listWaiting(stateDir).some((s) => s.wake.askId === 7));
    controller.abort();
    finish.resolve(0);
    await done;
    expect(listWaiting(stateDir)).toHaveLength(0);
    expect(listFinished(stateDir, "dropped").map((s) => s.wake.askId)).toEqual([7]);
  });

  test("cleanup keeps the retry saved while checking whether the letter was read", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    const saved = Promise.withResolvers<void>();
    let checked = false;
    const client = fakeClient({
      getAsk: () => ({ ask: makeAsk({ state: "answered" }) }),
      inbox: async ({ ask }: { ask?: number }) => {
        if (!ask) return { letters: [makeLetter()] };
        await saved.promise;
        checked = true;
        return { letters: [] };
      },
    });
    const controller = new AbortController();
    const done = runWaker({
      stateDir,
      clientFor: () => client,
      signal: controller.signal,
      quietMs: 0,
      openLive: quietLive,
      exec: async () => 1,
      log: {
        write: (text) => {
          if (text.includes("trying again")) saved.resolve();
        },
      },
    });
    await until(() => checked);
    controller.abort();
    await done;
    expect(checked).toBe(true);
    expect(listWaiting(stateDir)[0]?.wake).toMatchObject({ attempts: 1, letter: makeLetter() });
    expect(listFinished(stateDir, "dropped")).toHaveLength(0);
  });

  test("an answered ask's wake is dropped once its answer was read, and runs while it is unread", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    let letters: Letter[] = [makeLetter()];
    const client = fakeClient({
      inbox: () => ({ letters }),
      getAsk: () => ({ ask: makeAsk({ state: "answered" }), files: [], events: [] }),
    });
    const runs: number[] = [];
    const options = {
      stateDir,
      clientFor: () => client,
      once: true,
      exec: async (batch: Wake[]) => (runs.push(...batch.map((w) => w.askId)), 0),
    };
    await runWaker(options);
    expect(runs).toEqual([7]);

    // Read by `showby wait` before the waker saw it: nothing to wake for.
    addWake(stateDir, wake({ askId: 7 }));
    letters = [];
    await runWaker(options);
    expect(runs).toEqual([7]);
    expect(listWaiting(stateDir)).toHaveLength(0);
    expect(listFinished(stateDir, "dropped")[0]?.wake.droppedReason).toContain("already read");
  });

  describe("batches", () => {
    // A batch is the same command in the same folder.
    const cwd = tempDir();
    const ready = (askId: number, command: string, readyAgo: number): Wake =>
      wake({
        askId,
        command,
        cwd,
        letter: makeLetter({ id: askId, askId }),
        readyAt: ago(readyAgo),
      });

    test("a batch runs once its answers stop coming, or two minutes after its first", async () => {
      const stateDir = tempDir();
      // Still coming: the newest is 5 s old and the first not yet two minutes.
      addWake(stateDir, ready(1, "still-coming", 40_000));
      addWake(stateDir, ready(2, "still-coming", 5_000));
      // Quiet for 30 s.
      addWake(stateDir, ready(3, "quiet", 35_000));
      addWake(stateDir, ready(4, "quiet", 31_000));
      // Never quiet, but the first came two minutes ago.
      addWake(stateDir, ready(5, "busy", 125_000));
      addWake(stateDir, ready(6, "busy", 1_000));
      const runs: number[][] = [];
      const controller = new AbortController();
      const done = runWaker({
        stateDir,
        clientFor: () => inboxWith([]),
        openLive: quietLive,
        signal: controller.signal,
        scanMs: 10,
        exec: async (batch) => (runs.push(batch.map((w) => w.askId).toSorted()), 0),
      });
      await until(() => runs.length >= 2);
      await Bun.sleep(50);
      controller.abort();
      await done;
      expect(runs.toSorted((a, b) => a[0]! - b[0]!)).toEqual([
        [3, 4],
        [5, 6],
      ]);
      expect(
        listWaiting(stateDir)
          .map((s) => s.wake.askId)
          .toSorted(),
      ).toEqual([1, 2]);
    });

    test("answers that arrive together wake their command once, with every ask; others on their own", async () => {
      const stateDir = tempDir();
      const folder = tempDir();
      await Bun.write(
        join(folder, "env.ts"),
        `const e = process.env; console.log(JSON.stringify({ ask: e.SHOWBY_ASK, asks: e.SHOWBY_ASKS, project: e.SHOWBY_PROJECT, lane: e.SHOWBY_LANE, choice: e.SHOWBY_CHOICE, note: e.SHOWBY_NOTE, letter: JSON.parse(e.SHOWBY_LETTER || "null") }));`,
      );
      const command = `"${process.execPath}" env.ts >> env.jsonl`;
      addWake(stateDir, wake({ cwd: folder, command, askId: 1, lane: "a" }));
      addWake(stateDir, wake({ cwd: folder, command, askId: 2, lane: "b" }));
      addWake(stateDir, wake({ cwd: folder, command, askId: 3, lane: "b" }));
      addWake(stateDir, wake({ askId: 4, command: "exit 0" }));
      const letters = [
        makeLetter({ id: 1, askId: 1, lane: "a" }),
        makeLetter({
          id: 2,
          askId: 2,
          lane: "b",
          choiceLabel: undefined,
          verdict: { id: 2, askId: 2, at: "", answer: { kind: "text", text: "Bluer" } },
        } as Partial<Letter>),
        makeLetter({ id: 3, askId: 3, lane: "b", kind: "return", reason: "Too dark" }),
        makeLetter({ id: 4, askId: 4 }),
      ];
      const result = await runWaker({ stateDir, clientFor: () => inboxWith(letters), once: true });
      expect(result.ran).toBe(4);
      const lines = readFileSync(join(folder, "env.jsonl"), "utf8").trim().split("\n");
      expect(lines).toHaveLength(1);
      const seen = JSON.parse(lines[0]!);
      expect(seen).toMatchObject({
        ask: "1 2 3",
        asks: '1 in test/a: "B"\n2 in test/b: wrote "Bluer"\n3 in test/b: returned, saying "Too dark"',
        project: "test",
        lane: "a b",
        choice: "",
        note: "",
      });
      expect(seen.letter.map((l: Letter) => l.askId)).toEqual([1, 2, 3]);
      expect(listFinished(stateDir, "done")).toHaveLength(4);
    });

    test("a batch never holds two sessions' answers, even with the same command", async () => {
      const stateDir = tempDir();
      addWake(stateDir, wake({ askId: 1, cwd, session: "t3:a" }));
      addWake(stateDir, wake({ askId: 2, cwd, session: "t3:b" }));
      addWake(stateDir, wake({ askId: 3, cwd, session: "t3:a" }));
      const letters = [1, 2, 3].map((askId) => makeLetter({ id: askId, askId }));
      const runs: number[][] = [];
      await runWaker({
        stateDir,
        clientFor: () => inboxWith(letters),
        once: true,
        exec: async (batch) => (runs.push(batch.map((w) => w.askId).toSorted()), 0),
      });
      expect(runs.toSorted((a, b) => a[0]! - b[0]!)).toEqual([[1, 3], [2]]);
    });

    test("SHOWBY_ASKS keeps one line per ask when the words run over several lines", async () => {
      const stateDir = tempDir();
      const folder = tempDir();
      // Written by a script, so the variable is read the same way under sh and cmd.
      await Bun.write(
        join(folder, "asks.ts"),
        `await Bun.write("asks.txt", process.env.SHOWBY_ASKS ?? "");`,
      );
      const command = `"${process.execPath}" asks.ts`;
      addWake(stateDir, wake({ cwd: folder, command, askId: 1 }));
      addWake(stateDir, wake({ cwd: folder, command, askId: 2 }));
      const letters = [
        makeLetter({ id: 1, askId: 1 }),
        makeLetter({
          id: 2,
          askId: 2,
          choiceLabel: undefined,
          verdict: {
            id: 2,
            askId: 2,
            at: "",
            answer: { kind: "text", text: "First line\nsecond line\r\nthird line" },
          },
        } as Partial<Letter>),
      ];
      const result = await runWaker({ stateDir, clientFor: () => inboxWith(letters), once: true });
      expect(result.ran).toBe(2);
      expect(readFileSync(join(folder, "asks.txt"), "utf8")).toBe(
        '1 in test/lane: "B"\n2 in test/lane: wrote "First line\\nsecond line\\nthird line"',
      );
    });

    test("a failed batch is tried again together, and gives up on each once", async () => {
      const stateDir = tempDir();
      for (const askId of [1, 2]) addWake(stateDir, wake({ askId, cwd }));
      const letters = [1, 2].map((askId) => makeLetter({ id: askId, askId }));
      const runs: number[][] = [];
      const options = {
        stateDir,
        clientFor: () => inboxWith(letters),
        once: true,
        backoffMs: 1,
        maxAttempts: 2,
        exec: async (batch: Wake[]) => (runs.push(batch.map((w) => w.askId).toSorted()), 1),
      };
      await runWaker(options);
      expect(listWaiting(stateDir).map((s) => s.wake.attempts)).toEqual([1, 1]);
      // Its letters are kept, so the retry needs no inbox.
      await Bun.sleep(5);
      await runWaker({ ...options, clientFor: () => inboxWith([]) });
      await runWaker(options);
      expect(runs).toEqual([
        [1, 2],
        [1, 2],
      ]);
      expect(listFinished(stateDir, "failed")).toHaveLength(2);
      expect(listWaiting(stateDir)).toHaveLength(0);
    });

    test("asks held together wake their holder once", async () => {
      const stateDir = tempDir();
      setHoldWake(stateDir, {
        server: SERVER,
        pattern: "crew/*",
        command: "wake-the-holder",
        cwd: tempDir(),
        createdAt: new Date().toISOString(),
      });
      const asks = [30, 31].map((id) => makeAsk({ id, state: "held", project: "crew", lane: "a" }));
      const runs: Wake[][] = [];
      await runWaker({
        stateDir,
        clientFor: () => fakeClient({ held: () => ({ asks }), inbox: () => ({ letters: [] }) }),
        once: true,
        exec: async (batch) => (runs.push(batch), 0),
      });
      expect(runs.map((batch) => batch.map((w) => w.askId).toSorted())).toEqual([[30, 31]]);
    });
  });

  describe("a session's doorbell", () => {
    const BELL = "ring-the-thread";
    /** A Showby in memory: held asks, and letters until they are read. */
    function showby() {
      const asks = new Map<number, Ask>();
      let letters: Letter[] = [];
      const ask = (id: number, state: Ask["state"]) =>
        asks.set(id, makeAsk({ id, state, project: "p", lane: "l" }));
      return {
        hold: (id: number) => ask(id, "held"),
        release: (id: number) => ask(id, "open"),
        answer(id: number) {
          ask(id, "answered");
          letters.push(makeLetter({ id, askId: id, project: "p", lane: "l" }));
        },
        read: (id?: number) =>
          (letters = letters.filter((l) => id !== undefined && l.askId !== id)),
        client: fakeClient({
          held: () => ({ asks: [...asks.values()].filter((a) => a.state === "held") }),
          inbox: (input: { project: string; lane: string; ask?: number }) => ({
            letters: letters.filter(
              (l) =>
                l.project === input.project &&
                l.lane === input.lane &&
                (input.ask === undefined || l.askId === input.ask),
            ),
          }),
          getAsk: (input: { id: number }) => ({
            ask: asks.get(input.id) ?? makeAsk({ id: input.id, project: "p", lane: "l" }),
            files: [],
            events: [],
          }),
        }),
      };
    }
    /** A thread's own ask, made with its doorbell. */
    function asked(stateDir: string, askId: number, session: string) {
      rememberReader(stateDir, SERVER, { id: askId, project: "p", lane: "l" }, session);
      addWake(
        stateDir,
        wake({ askId, project: "p", lane: "l", command: BELL, session, doorbell: true }),
      );
    }
    function holds(stateDir: string, session: string) {
      setHoldWake(stateDir, {
        server: SERVER,
        pattern: "p/*",
        command: BELL,
        cwd: tempDir(),
        createdAt: new Date().toISOString(),
        session,
        doorbell: true,
      });
    }
    function waker(stateDir: string, client: ReturnType<typeof showby>["client"], code = () => 0) {
      const rings: Array<{ session?: string; asks: number[] }> = [];
      const run = () =>
        runWaker({
          stateDir,
          clientFor: () => client,
          once: true,
          backoffMs: 1,
          exec: async (batch) => (
            rings.push({ session: batch[0]?.session, asks: batch.map((w) => w.askId) }),
            code()
          ),
        });
      return { rings, run };
    }

    test("the screenshot: eight events while the thread reads nothing ring it once; read, the next rings again", async () => {
      const stateDir = tempDir();
      const s = showby();
      holds(stateDir, "t3:x");
      for (const id of [2133, 2146, 2162]) asked(stateDir, id, "t3:x");
      const w = waker(stateDir, s.client);
      const events: Array<() => void> = [
        () => s.hold(2133),
        () => s.answer(2133),
        () => s.hold(2146),
        () => s.answer(2146),
        () => s.hold(2155),
        () => s.hold(2158),
        () => s.answer(2162),
        () => s.hold(2163),
      ];
      for (const event of events) {
        event();
        await w.run();
      }
      expect(w.rings).toEqual([{ session: "t3:x", asks: [2133] }]);
      // Each later one is settled without a ring, and says so.
      const silent = listFinished(stateDir, "done").filter((d) => d.wake.silent);
      expect(silent.map((d) => d.wake.askId).toSorted()).toEqual([
        2133, 2146, 2146, 2155, 2158, 2162, 2163,
      ]);

      // Reading only the answers is not reading everything: the held asks wait.
      s.read();
      s.hold(2170);
      await w.run();
      expect(w.rings).toHaveLength(1);
      // showby answers listed the held asks too: now the next one rings.
      await Bun.sleep(2);
      setLooked(stateDir, SERVER, "t3:x", new Date().toISOString());
      s.hold(2171);
      await w.run();
      expect(w.rings).toEqual([
        { session: "t3:x", asks: [2133] },
        { session: "t3:x", asks: [2171] },
      ]);
    });

    test("a ring delivered but never read silences the thread only for 15 minutes", async () => {
      const stateDir = tempDir();
      const s = showby();
      for (const id of [1, 2, 3, 4]) asked(stateDir, id, "t3:x");
      const w = waker(stateDir, s.client);
      s.answer(1);
      await w.run();
      // The turn the ring started was interrupted: nothing is read. Within 15 minutes, silent.
      const back = (ms: number) => {
        const rung = rungFor(stateDir, SERVER, "t3:x");
        setRung(stateDir, SERVER, "t3:x", { ...rung, at: ago(ms) });
      };
      back(RING_AGAIN_MS - 60_000);
      s.answer(2);
      await w.run();
      expect(w.rings.map((r) => r.asks)).toEqual([[1]]);
      // Silence did not move the last ring's time; 16 minutes after it, something new rings.
      back(RING_AGAIN_MS + 60_000);
      s.answer(3);
      await w.run();
      expect(w.rings.map((r) => r.asks)).toEqual([[1], [3]]);
      // And that ring starts the 15 minutes again.
      s.answer(4);
      await w.run();
      expect(w.rings.map((r) => r.asks)).toEqual([[1], [3]]);
    });

    test("a held ask released or returned by other means is read, without showby answers", async () => {
      const stateDir = tempDir();
      const s = showby();
      holds(stateDir, "t3:x");
      const w = waker(stateDir, s.client);
      s.hold(1);
      await w.run();
      s.release(1);
      s.hold(2);
      await w.run();
      expect(w.rings.map((r) => r.asks)).toEqual([[1], [2]]);
    });

    test("an answer read with showby wait --ask counts as read, so the next answer rings", async () => {
      const stateDir = tempDir();
      const s = showby();
      for (const id of [1, 2, 3]) asked(stateDir, id, "t3:x");
      const w = waker(stateDir, s.client);
      s.answer(1);
      await w.run();
      s.answer(2);
      await w.run();
      expect(w.rings.map((r) => r.asks)).toEqual([[1]]);
      // The agent waited for each by id and read it; nothing is left unread.
      s.read(1);
      s.read(2);
      s.answer(3);
      await w.run();
      expect(w.rings.map((r) => r.asks)).toEqual([[1], [3]]);
    });

    test("two threads at once are each rung once, for their own", async () => {
      const stateDir = tempDir();
      const s = showby();
      for (const id of [1, 3]) asked(stateDir, id, "t3:a");
      for (const id of [2, 4]) asked(stateDir, id, "t3:b");
      const w = waker(stateDir, s.client);
      for (const id of [1, 2, 3, 4]) {
        s.answer(id);
        await w.run();
      }
      expect(w.rings).toEqual([
        { session: "t3:a", asks: [1] },
        { session: "t3:b", asks: [2] },
      ]);
    });

    test("a ring that failed did not ring: its retry rings, with what came meanwhile", async () => {
      const stateDir = tempDir();
      const s = showby();
      for (const id of [1, 2, 3]) asked(stateDir, id, "t3:x");
      let code = 1;
      const w = waker(stateDir, s.client, () => code);
      s.answer(1);
      await w.run();
      code = 0;
      s.answer(2);
      await Bun.sleep(5);
      await w.run();
      s.answer(3);
      await w.run();
      expect(w.rings.map((r) => r.asks)).toEqual([[1], [1, 2]]);
    });

    test("when Showby cannot say what was read, it rings", async () => {
      const stateDir = tempDir();
      const s = showby();
      for (const id of [1, 2]) asked(stateDir, id, "t3:x");
      s.answer(1);
      await waker(stateDir, s.client).run();
      s.answer(2);
      const broken = fakeClient({
        held: () => ({ asks: [] }),
        getAsk: (input: { id: number }) => ({
          ask: makeAsk({ id: input.id, state: "answered", project: "p", lane: "l" }),
          files: [],
          events: [],
        }),
        inbox: (input: { ask?: number }) => {
          if (input.ask === 1) throw new Error("offline");
          return { letters: [makeLetter({ id: 2, askId: 2, project: "p", lane: "l" })] };
        },
      });
      const w = waker(stateDir, broken);
      await w.run();
      expect(w.rings.map((r) => r.asks)).toEqual([[2]]);
    });

    test("a child's ask whose wake sends to its parent rings the parent once with the parent's own", async () => {
      const stateDir = tempDir();
      const s = showby();
      asked(stateDir, 1, "t3:parent");
      // Asked by the child, read by the parent: its own words, but the parent's doorbell.
      rememberReader(stateDir, SERVER, { id: 2, project: "p", lane: "l" }, "t3:parent");
      addWake(
        stateDir,
        wake({
          askId: 2,
          project: "p",
          lane: "l",
          command: "child-words",
          session: "t3:parent",
          doorbell: true,
        }),
      );
      const w = waker(stateDir, s.client);
      s.answer(1);
      await w.run();
      s.answer(2);
      await w.run();
      expect(w.rings).toEqual([{ session: "t3:parent", asks: [1] }]);
    });

    test("a wake of its own still runs for every batch, however much is unread", async () => {
      const stateDir = tempDir();
      const s = showby();
      for (const id of [1, 2]) {
        rememberReader(stateDir, SERVER, { id: id, project: "p", lane: "l" }, "t3:x");
        addWake(
          stateDir,
          wake({ askId: id, project: "p", lane: "l", command: "mine", session: "t3:x" }),
        );
      }
      const w = waker(stateDir, s.client);
      s.answer(1);
      await w.run();
      s.answer(2);
      await w.run();
      expect(w.rings.map((r) => r.asks)).toEqual([[1], [2]]);
    });
  });

  describe("an answer taken back", () => {
    const lane = { project: "p", lane: "l" };
    const answer = (id: number) => makeLetter({ id, askId: 7, ...lane });
    const back = (id: number) =>
      makeLetter({ id, askId: 7, ...lane, kind: "taken_back", verdict: undefined });
    /** A Showby whose letters and reopened ask the test sets. */
    function showby() {
      const at = {
        letters: [] as Letter[],
        reopened: false,
        open: false,
        standing: undefined as number[] | undefined,
      };
      const client = fakeClient({
        inbox: () => ({ letters: at.letters }),
        reopened: () => ({
          asks: at.reopened
            ? [{ id: 7, ...lane, open: at.open, unread: at.letters.map((l) => l.id) }]
            : [],
        }),
        handOver: (input: { ids: number[] }) => ({ standing: at.standing ?? input.ids }),
        getAsk: () => ({ ask: makeAsk({ id: 7, ...lane }) }),
      });
      return { at, client };
    }

    test("after it ran, wakes the same session at once, and then for the new answer", async () => {
      const stateDir = tempDir();
      const { at, client } = showby();
      const seen: Wake[] = [];
      const run = () =>
        runWaker({
          stateDir,
          clientFor: () => client,
          once: true,
          exec: async (batch) => (seen.push(...structuredClone(batch)), 0),
        });
      addWake(stateDir, wake({ ...lane, token: "agent-token", session: "t3:thread-a" }));
      rememberReader(stateDir, SERVER, { id: 7, ...lane }, "t3:thread-a", "agent-token");
      at.letters = [answer(1)];
      await run();
      expect(seen.map((w) => w.letter?.id)).toEqual([1]);
      // Read, then taken back: the ask is open, and its lane has a letter saying so.
      Object.assign(at, { letters: [back(2)], reopened: true, open: true });
      await run();
      expect(seen.map((w) => w.letter?.kind)).toEqual(["verdict", "taken_back"]);
      // Nothing more until the new answer, however often it looks.
      await run();
      await run();
      expect(seen).toHaveLength(2);
      expect(listWaiting(stateDir).map((s) => s.wake.after)).toEqual([2]);
      expect(listWaiting(stateDir)[0]?.wake.token).toBe("agent-token");
      Object.assign(at, { letters: [back(2), answer(3)], open: false });
      await run();
      expect(seen.map((w) => w.letter?.id)).toEqual([1, 2, 3]);
      await run();
      expect(seen).toHaveLength(3);
      expect(listWaiting(stateDir)).toEqual([]);
    });

    test("before it ran, is let go of, and the new answer runs the wake", async () => {
      const stateDir = tempDir();
      const { at, client } = showby();
      const seen: Array<number | undefined> = [];
      const run = () =>
        runWaker({
          stateDir,
          clientFor: () => client,
          once: true,
          exec: async (batch) => (seen.push(...batch.map((w) => w.letter?.id)), 0),
        });
      addWake(stateDir, wake({ ...lane, letter: answer(1), readyAt: new Date().toISOString() }));
      Object.assign(at, { reopened: true, open: true });
      await run();
      expect(seen).toEqual([]);
      expect(listWaiting(stateDir)[0]?.wake.letter).toBeUndefined();
      Object.assign(at, { letters: [answer(2)], open: false });
      await run();
      expect(seen).toEqual([2]);
    });

    test("in the moment before its command starts, is not given to it", async () => {
      const stateDir = tempDir();
      const { at, client } = showby();
      let ran = 0;
      addWake(stateDir, wake(lane));
      Object.assign(at, { letters: [answer(1)], standing: [] });
      await runWaker({ stateDir, clientFor: () => client, once: true, exec: async () => ran++ });
      expect(ran).toBe(0);
      expect(listWaiting(stateDir).map((s) => s.wake.after)).toEqual([1]);
    });

    test("tells a T3 Code thread in the message itself", async () => {
      const stateDir = tempDir();
      const t3 = fakeT3();
      t3.set("none");
      const { at, client } = showby();
      const session = "t3:thread-a";
      rememberReader(stateDir, SERVER, { id: 7, ...lane }, session);
      addWake(stateDir, wake({ ...lane, command: t3.bell, session, doorbell: true }));
      const run = () => runWaker({ stateDir, clientFor: () => client, once: true });
      at.letters = [answer(1)];
      await run();
      Object.assign(at, { letters: [back(2)], reopened: true, open: true });
      await run();
      expect(t3.sent().map((args) => args[3])).toEqual([
        "Showby has something for you. Run showby answers and do what it says.",
        "The person took back their answer to Showby ask 7. Stop acting on it now. Run showby answers and do what it says.",
      ]);
      // The new answer is not held back by the ring for the one taken back once that was read.
      Object.assign(at, { letters: [answer(3)], open: false });
      await run();
      expect(t3.sent()).toHaveLength(3);
      expect(t3.sent()[2]?.[3]).toStartWith("Showby has something for you.");
    });
  });

  describe("a T3 Code thread with a question open", () => {
    const session = "t3:thread-a";
    function answered(stateDir: string, command: string, askId: number) {
      rememberReader(stateDir, SERVER, { id: askId, project: "p", lane: "l" }, session);
      addWake(stateDir, wake({ askId, project: "p", lane: "l", command, session, doorbell: true }));
    }

    test("an answer waits while the question is open, and rings once when it is answered", async () => {
      const stateDir = tempDir();
      const t3 = fakeT3();
      t3.set("open");
      const out: string[] = [];
      const log = { write: (text: string) => void out.push(text) };
      const run = (client: ReturnType<typeof lettersFor>) =>
        runWaker({ stateDir, clientFor: () => client, once: true, log });
      answered(stateDir, t3.bell, 1);
      let result = await run(lettersFor(1));
      expect(t3.sent()).toEqual([]);
      expect(result).toMatchObject({ ran: 0, failed: 0 });
      const [waiting] = listWaiting(stateDir);
      expect(waiting?.wake).toMatchObject({ waitingFor: OPEN_QUESTION });
      expect(waiting?.wake.attempts).toBeUndefined();
      expect(Date.parse(waiting?.wake.nextAt as string)).toBeGreaterThan(Date.now() + 20_000);
      expect(rungFor(stateDir, SERVER, session).at).toBeUndefined();
      expect(out.join("")).toContain("waiting for the open question in T3 Code thread (thread-a)");

      // A second answer comes: still nothing is sent, and the waker says so once more, for both.
      answered(stateDir, t3.bell, 2);
      result = await run(lettersFor(1, 2));
      expect(t3.sent()).toEqual([]);
      expect(listWaiting(stateDir).map((s) => s.wake.waitingFor)).toEqual([
        OPEN_QUESTION,
        OPEN_QUESTION,
      ]);
      expect(out.join("").match(/waiting for the open question/g)).toHaveLength(2);
      expect(out.join("")).toContain("did not ring yet for asks 1 (p/l), 2 (p/l)");

      // The person answers the thread's question: one message, for both.
      t3.set("none");
      result = await run(lettersFor(1, 2));
      expect(result.ran).toBe(2);
      expect(t3.sent()).toEqual([
        [
          "thread",
          "send",
          "thread-a",
          "Showby has something for you. Run showby answers and do what it says.",
        ],
      ]);
      const finished = listFinished(stateDir, "done").map((d) => d.wake);
      expect(finished.map((w) => w.askId).toSorted()).toEqual([1, 2]);
      expect(finished.every((w) => w.waitingFor === undefined && w.nextAt === undefined)).toBe(
        true,
      );
      expect(rungFor(stateDir, SERVER, session).asks.map((a) => a.askId)).toEqual([1, 2]);
      // Each check asked T3 Code about this thread alone, changing nothing.
      expect(t3.shows()).toEqual(Array(3).fill("thread show thread-a --json --messages 0"));
    });

    test("a running waker asks again at its own pace and rings once the question is answered", async () => {
      const stateDir = tempDir();
      const t3 = fakeT3();
      t3.set("open");
      answered(stateDir, t3.bell, 1);
      const controller = new AbortController();
      const running = runWaker({
        stateDir,
        clientFor: () => lettersFor(1),
        openLive: quietLive,
        signal: controller.signal,
        scanMs: 10,
        quietMs: 0,
        questionMs: 200,
      });
      await until(() => t3.shows().length >= 2, 5000);
      expect(t3.sent()).toEqual([]);
      t3.set("none");
      await until(() => t3.sent().length > 0, 5000);
      controller.abort();
      await running;
      expect(t3.sent()).toHaveLength(1);
    });

    for (const state of ["fail", "nonsense"] as const)
      test(`when T3 Code cannot say (${state}), it rings at once`, async () => {
        const stateDir = tempDir();
        const t3 = fakeT3();
        t3.set(state);
        const out: string[] = [];
        answered(stateDir, t3.bell, 1);
        const result = await runWaker({
          stateDir,
          clientFor: () => lettersFor(1),
          once: true,
          log: { write: (text) => void out.push(text) },
        });
        expect(result.ran).toBe(1);
        expect(t3.sent()).toHaveLength(1);
        expect(out.join("")).toContain(
          "could not tell whether T3 Code thread (thread-a) has an open question, so it rings",
        );
      });

    test("a held ask's doorbell waits for the question too", async () => {
      const stateDir = tempDir();
      const t3 = fakeT3();
      t3.set("open");
      setHoldWake(stateDir, {
        server: SERVER,
        pattern: "p/*",
        command: t3.bell,
        cwd: tempDir(),
        createdAt: new Date().toISOString(),
        session,
        doorbell: true,
      });
      const client = fakeClient({
        held: () => ({ asks: [makeAsk({ id: 3, state: "held", project: "p", lane: "l" })] }),
      });
      await runWaker({ stateDir, clientFor: () => client, once: true });
      expect(t3.sent()).toEqual([]);
      expect(listWaiting(stateDir)[0]?.wake).toMatchObject({
        held: "p/*",
        waitingFor: OPEN_QUESTION,
      });
      t3.set("none");
      await runWaker({ stateDir, clientFor: () => client, once: true });
      expect(t3.sent()).toHaveLength(1);
    });

    test("a wake that is not a doorbell runs without asking T3 Code anything", async () => {
      const stateDir = tempDir();
      const t3 = fakeT3();
      t3.set("open");
      const ran: string[] = [];
      addWake(stateDir, wake({ command: "wake-the-agent", session }));
      const result = await runWaker({
        stateDir,
        clientFor: () => inboxWith([makeLetter()]),
        once: true,
        exec: async (batch) => (ran.push(batch[0]!.command), 0),
      });
      expect(result.ran).toBe(1);
      expect(ran).toEqual(["wake-the-agent"]);
      expect(t3.shows()).toEqual([]);
    });
  });
});
