import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Letter, ShowbyError } from "@showby/protocol";
import { liveUrl, runWaker, type LiveSocket } from "../src/waker/run.ts";
import {
  addWake,
  listFinished,
  listWaiting,
  splitLane,
  takeLock,
  wakeKey,
  type Wake,
} from "../src/waker/store.ts";
import { fakeClient, makeAsk, makeLetter, tempDir } from "./helpers.ts";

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

function inboxWith(letters: Letter[]) {
  return fakeClient({
    inbox: (input: { ask?: number }) => ({
      letters: letters.filter((l) => input.ask === undefined || l.askId === input.ask),
    }),
  });
}

describe("waker", () => {
  test("B3: a stored wake survives a restart and runs once", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    const runs: number[] = [];
    const exec = async (w: Wake) => (runs.push(w.askId), 0);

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
  });

  test("two wakers never run the same wake twice", async () => {
    const stateDir = tempDir();
    for (const askId of [1, 2, 3]) addWake(stateDir, wake({ askId }));
    const letters = [1, 2, 3].map((askId) => makeLetter({ id: askId, askId }));
    const runs: number[] = [];
    const exec = async (w: Wake) => {
      runs.push(w.askId);
      await Bun.sleep(30);
      return 0;
    };
    await Promise.all(
      [0, 1, 2, 3].map(() =>
        runWaker({ stateDir, clientFor: () => inboxWith(letters), once: true, exec }),
      ),
    );
    expect(runs.toSorted()).toEqual([1, 2, 3]);
  });

  test("B5: the waker's requests never carry the command", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    const client = inboxWith([makeLetter()]);
    await runWaker({ stateDir, clientFor: () => client, once: true, exec: async () => 0 });
    expect(JSON.stringify(client.calls)).not.toContain("marker-5521");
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
    await runWaker(options);
    expect(runs).toBe(1);
    // Not due yet: a run right away does nothing.
    await runWaker(options);
    expect(runs).toBe(1);
    await Bun.sleep(30);
    await runWaker(options);
    await Bun.sleep(50);
    await runWaker(options);
    expect(runs).toBe(3);
    expect(listFinished(stateDir, "failed")).toHaveLength(1);
    expect(listWaiting(stateDir)).toHaveLength(0);
    expect(said).toContain("gave up");
  });

  test("the command runs in the platform shell, in its folder, with SHOWBY_* set", async () => {
    const stateDir = tempDir();
    const cwd = tempDir();
    addWake(stateDir, wake({ cwd, command: "echo woken > woken.txt" }));
    const result = await runWaker({
      stateDir,
      clientFor: () => inboxWith([makeLetter()]),
      once: true,
    });
    expect(result.ran).toBe(1);
    expect(readFileSync(join(cwd, "woken.txt"), "utf8").trim()).toBe("woken");
  });

  test("the command sees the ask, project, lane, server and letter", async () => {
    const stateDir = tempDir();
    const cwd = tempDir();
    const script = join(cwd, "env.ts");
    await Bun.write(
      script,
      `await Bun.write("env.json", JSON.stringify({ ask: process.env.SHOWBY_ASK, project: process.env.SHOWBY_PROJECT, lane: process.env.SHOWBY_LANE, url: process.env.SHOWBY_URL, letter: JSON.parse(process.env.SHOWBY_LETTER ?? "null") }));`,
    );
    addWake(stateDir, wake({ cwd, command: `"${process.execPath}" env.ts` }));
    await runWaker({ stateDir, clientFor: () => inboxWith([makeLetter()]), once: true });
    const seen = JSON.parse(readFileSync(join(cwd, "env.json"), "utf8"));
    expect(seen).toMatchObject({ ask: "7", project: "test", lane: "lane", url: SERVER });
    expect(seen.letter.choiceLabel).toBe("B");
  });

  test("J1: the waker reads the inbox of each lane within its project", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake({ askId: 7, project: "game", lane: "main" }));
    addWake(stateDir, wake({ askId: 8, project: "tool", lane: "main" }));
    const letters = [
      makeLetter({ askId: 7, project: "game", lane: "main" }),
      makeLetter({ id: 2, askId: 8, project: "tool", lane: "main" }),
    ];
    const client = fakeClient({
      inbox: (input: { project: string; lane: string }) => ({
        letters: letters.filter((l) => l.project === input.project && l.lane === input.lane),
      }),
    });
    const runs: string[] = [];
    const exec = async (w: Wake) => (runs.push(`${w.project}/${w.lane}/${w.askId}`), 0);
    await runWaker({ stateDir, clientFor: () => client, once: true, exec });
    expect(runs.toSorted()).toEqual(["game/main/7", "tool/main/8"]);
    const asked = client.calls.filter((c) => c.method === "inbox").map((c) => c.args[0]);
    expect(asked).toContainEqual({ project: "game", lane: "main" });
    expect(asked).toContainEqual({ project: "tool", lane: "main" });
  });

  test("J1: a wake written before projects is read by splitting its lane", async () => {
    const stateDir = tempDir();
    const path = addWake(stateDir, wake({ askId: 7 }));
    const old = JSON.parse(readFileSync(path, "utf8"));
    delete old.project;
    old.lane = "game/feature/x";
    writeFileSync(path, JSON.stringify(old));
    expect(listWaiting(stateDir)[0]?.wake).toMatchObject({ project: "game", lane: "feature/x" });

    const client = fakeClient({
      inbox: (input: { project: string; lane: string }) => ({
        letters:
          input.project === "game" && input.lane === "feature/x"
            ? [makeLetter({ project: "game", lane: "feature/x" })]
            : [],
      }),
    });
    const runs: Wake[] = [];
    await runWaker({
      stateDir,
      clientFor: () => client,
      once: true,
      exec: async (w) => (runs.push(w), 0),
    });
    expect(runs.map((w) => [w.project, w.lane])).toEqual([["game", "feature/x"]]);
    expect(splitLane("loose")).toEqual({ project: "default", lane: "loose" });
    expect(splitLane("/odd")).toEqual({ project: "default", lane: "/odd" });
  });

  test("the waker lock is exclusive and released", () => {
    const stateDir = tempDir();
    const release = takeLock(stateDir);
    expect(release).toBeDefined();
    expect(takeLock(stateDir)).toBeUndefined();
    release?.();
    expect(existsSync(join(stateDir, "waker.lock"))).toBe(false);
  });

  test("B1: without a live feed it long-polls the inbox and wakes when the letter arrives", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    let answered = false;
    const client = fakeClient({
      inbox: async () => {
        await Bun.sleep(10);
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
      scanMs: 20,
      exec: async (w) => (runs.push(w.askId), 0),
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

  test("B1: with a live feed it reads the inbox only when told something changed", async () => {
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
      scanMs: 20,
      exec: async (w) => (runs.push(w.askId), 0),
    });
    addWake(stateDir, wake({ server: url }));
    await until(() => server.subscriberCount("live") > 0);
    await Bun.sleep(200);
    const inboxCalls = () => client.calls.filter((c) => c.method === "inbox");
    const settled = inboxCalls().length;
    expect(settled).toBeGreaterThan(0);
    // Quiet server: no more requests while nothing changes.
    await Bun.sleep(300);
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

  test("B3: a wake whose ask was withdrawn is moved to dropped, not deleted", async () => {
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
      exec: async (w) => (runs.push(w.askId), 0),
    });
    expect(listWaiting(stateDir)).toHaveLength(0);
    const dropped = listFinished(stateDir, "dropped");
    expect(dropped.map((d) => d.wake.askId)).toEqual([7]);
    expect(dropped[0]?.wake.droppedReason).toContain("withdrawn");
    expect(runs).toEqual([]);
  });

  test("B3: a wake whose ask was superseded follows the ask that replaced it", async () => {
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
      exec: async (w: Wake) => (runs.push(w.askId), 0),
    };
    await runWaker(options);
    const waiting = listWaiting(stateDir);
    expect(waiting.map((w) => [w.key, w.wake.askId, w.wake.followed])).toEqual([
      [wakeKey(SERVER, 12), 12, [7]],
    ]);
    letters = [makeLetter({ askId: 12 })];
    await runWaker(options);
    expect(runs).toEqual([12]);
  });

  test("B3: a superseded ask's wake is dropped when the new ask has a wake of its own", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    addWake(stateDir, wake({ askId: 9, command: "the newer one" }));
    const client = fakeClient({
      inbox: () => ({ letters: [] }),
      getAsk: (input: { id: number }) => ({
        ask:
          input.id === 7
            ? makeAsk({ id: 7, state: "superseded", replacedBy: 9 })
            : makeAsk({ id: 9 }),
        files: [],
        events: [],
      }),
    });
    await runWaker({ stateDir, clientFor: () => client, once: true, exec: async () => 0 });
    expect(listWaiting(stateDir).map((w) => w.wake.command)).toEqual(["the newer one"]);
    expect(listFinished(stateDir, "dropped").map((d) => d.wake.askId)).toEqual([7]);
  });

  test("B3: an answered ask's wake is dropped once its answer was read, and runs while it is unread", async () => {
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
      exec: async (w: Wake) => (runs.push(w.askId), 0),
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

  test("a token without the watch scope skips the ask check quietly", async () => {
    const stateDir = tempDir();
    addWake(stateDir, wake());
    let said = "";
    const client = fakeClient({
      inbox: () => ({ letters: [] }),
      getAsk: () => {
        throw new ShowbyError("forbidden", "This token may not do that.");
      },
    });
    await runWaker({
      stateDir,
      clientFor: () => client,
      once: true,
      log: { write: (text) => void (said += text) },
    });
    expect(listWaiting(stateDir)).toHaveLength(1);
    expect(said).toBe("");
  });
});
