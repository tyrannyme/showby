import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Letter } from "@showby/protocol";
import { runWaker } from "../src/waker/run.ts";
import { addWake, listFinished, listWaiting, takeLock, type Wake } from "../src/waker/store.ts";
import { fakeClient, makeLetter, tempDir } from "./helpers.ts";

const SERVER = "http://127.0.0.1:4747";

function wake(overrides: Partial<Wake> = {}): Wake {
  return {
    server: SERVER,
    lane: "test/lane",
    askId: 7,
    command: "wake-the-agent --marker-5521",
    cwd: tempDir(),
    createdAt: new Date().toISOString(),
    ...overrides,
  };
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

  test("the command sees the ask, lane, server and letter", async () => {
    const stateDir = tempDir();
    const cwd = tempDir();
    const script = join(cwd, "env.ts");
    await Bun.write(
      script,
      `await Bun.write("env.json", JSON.stringify({ ask: process.env.SHOWBY_ASK, lane: process.env.SHOWBY_LANE, url: process.env.SHOWBY_URL, letter: JSON.parse(process.env.SHOWBY_LETTER ?? "null") }));`,
    );
    addWake(stateDir, wake({ cwd, command: `"${process.execPath}" env.ts` }));
    await runWaker({ stateDir, clientFor: () => inboxWith([makeLetter()]), once: true });
    const seen = JSON.parse(readFileSync(join(cwd, "env.json"), "utf8"));
    expect(seen).toMatchObject({ ask: "7", lane: "test/lane", url: SERVER });
    expect(seen.letter.choiceLabel).toBe("B");
  });

  test("the waker lock is exclusive and released", () => {
    const stateDir = tempDir();
    const release = takeLock(stateDir);
    expect(release).toBeDefined();
    expect(takeLock(stateDir)).toBeUndefined();
    release?.();
    expect(existsSync(join(stateDir, "waker.lock"))).toBe(false);
  });

  test("runs until stopped and wakes when the letter arrives", async () => {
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
      signal: controller.signal,
      scanMs: 20,
      exec: async (w) => (runs.push(w.askId), 0),
    });
    await Bun.sleep(60);
    expect(runs).toEqual([]);
    answered = true;
    for (let i = 0; i < 50 && runs.length === 0; i++) await Bun.sleep(20);
    controller.abort();
    await done;
    expect(runs).toEqual([7]);
  });
});
