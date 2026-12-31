import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { early } from "./early.ts";

const names = ["window", "location", "document", "navigator", "fetch", "Image"] as const;
const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
afterEach(() => {
  names.forEach((name, index) => {
    if (before[index]) Object.defineProperty(globalThis, name, before[index]);
    else Reflect.deleteProperty(globalThis, name);
  });
});

/** Runs index.html's own script at an address, against a server that answers with these. */
async function open(at: string, answers: Record<string, () => Response>) {
  const url = new URL(at, "https://queue.example");
  const asked: string[] = [];
  const pictures: string[] = [];
  const values = {
    window: {},
    location: url,
    document: { hidden: false },
    navigator: {},
    fetch: async (path: string) => {
      asked.push(path);
      return answers[path]?.() ?? new Response(null, { status: 401 });
    },
    Image: class {
      onload?: () => void;
      set src(path: string) {
        pictures.push(path);
        this.onload?.();
      }
    },
  };
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const html = readFileSync(join(import.meta.dir, "../../index.html"), "utf8");
  // oxlint-disable-next-line typescript/no-implied-eval -- the page's own script, as a browser runs it
  new Function(/<script>([\s\S]*?)<\/script>/.exec(html)![1]!)();
  await Bun.sleep(5);
  return { asked, pictures };
}

const file = (kind: string, size = 10) => ({ kind, size });
const queue = (...asks: unknown[]) => ({
  "/api/me": () => Response.json({ scopes: ["answer"] }),
  "/api/queue": () => Response.json({ window: asks }),
});

test("the page asks who and what before its script, and starts on the front ask's files", async () => {
  const first = await open("/", {
    ...queue({ id: 7, files: [file("picture"), file("clip"), file("picture")] }),
  });
  expect(first.asked).toEqual(["/api/me", "/api/queue"]);
  expect(first.pictures).toEqual(["/api/files/7/0", "/api/files/7/2"]);
  expect(await (await early("/api/queue"))!.json()).toHaveProperty("window");
  // Taken once: the next read is a new one.
  expect(await early("/api/queue")).toBeUndefined();

  const named = await open("/?ask=9", {
    ...queue({ id: 7, files: [] }, { id: 9, files: [file("page")] }),
  });
  expect(named.asked).toEqual(["/api/me", "/api/queue", "/api/files/9/0/page"]);
  const big = await open("/", queue({ id: 7, files: [file("clip", 900 * 1024 ** 2)] }));
  expect(big.asked).toEqual(["/api/me", "/api/queue"]);
  const elsewhere = await open("/record", queue({ id: 7, files: [file("picture")] }));
  expect(elsewhere.pictures).toEqual([]);
});

test("a watching device starts its theme reads and a second picture follows the first", async () => {
  const visit = await open("/", {
    ...queue({ id: 1, files: [file("picture")] }, { id: 2, files: [file("picture")] }),
    "/api/me": () => Response.json({ scopes: ["watch", "answer"] }),
  });
  expect(visit.asked).toEqual(["/api/me", "/api/queue", "/api/getSettings", "/api/listThemes"]);
  expect(visit.pictures).toEqual(["/api/files/1/0", "/api/files/2/0"]);
});

test("a sign-in link or a friend's page asks nothing early, and a refusal is not kept", async () => {
  expect((await open("/pair", {})).asked).toEqual([]);
  expect((await open("/shared", {})).asked).toEqual([]);
  await open("/", {});
  expect(await early("/api/me")).toBeUndefined();
});
