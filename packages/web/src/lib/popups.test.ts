// The person's own rule, broken twice by well-meant fixes (29 November and 31
// December 2026): the screen showing Showby never pops up, and their phone still
// hears when that tab is only left open. If this file or "a tab left open does not
// silence the phone" (packages/server/test/push.test.ts) fails, the change is wrong,
// not the test. Read the rule in AGENTS.md before touching either.
import { expect, test } from "bun:test";
import { join } from "node:path";

type Client = { focused: boolean; visibilityState: "visible" | "hidden" };

/** The real worker, bundled as the build does it, with a browser of our own around it. */
async function worker(windows: Client[]) {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "../sw/sw.ts")],
    define: {
      SHOWBY_PRECACHE: "[]",
      SHOWBY_INDEX_SHA256: '""',
      SHOWBY_BUILD: '"test"',
    },
  });
  const heard = new Map<string, (event: unknown) => void>();
  const shown: string[] = [];
  const self = {
    addEventListener: (type: string, run: (event: unknown) => void) => heard.set(type, run),
    clients: { matchAll: async () => windows },
    navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/142.0.0.0" },
    registration: {
      showNotification: async (title: string) => void shown.push(title),
      getNotifications: async () => [],
    },
  };
  // oxlint-disable-next-line typescript/no-implied-eval
  new Function("self", await built.outputs[0]!.text())(self);
  return async (quiet: boolean) => {
    let done: Promise<unknown> = Promise.resolve();
    const payload = { title: "An ask is waiting", tag: "queue", quiet, count: 1, waiting: 1 };
    heard.get("push")!({
      data: { json: () => payload },
      waitUntil: (work: Promise<unknown>) => (done = work),
    });
    await done;
    return shown.splice(0);
  };
}

test("the screen showing Showby never pops up; a hidden tab or no tab does", async () => {
  // On a second monitor the page is visible without the focus, for as long as it stands there.
  for (const focused of [true, false]) {
    const push = await worker([{ focused, visibilityState: "visible" }]);
    expect(await push(false)).toEqual([]);
    expect(await push(true)).toEqual([]);
  }
  const hidden = await worker([{ focused: false, visibilityState: "hidden" }]);
  expect(await hidden(false)).toEqual(["An ask is waiting"]);
  expect(await (await worker([]))(false)).toEqual(["An ask is waiting"]);
});
