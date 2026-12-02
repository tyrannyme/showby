// The local host tells the notifier when the person is looking: a browser's
// live socket that says the person is at the page holds notifications back;
// an open page with nobody at it, and the waker's socket, do not.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { startLocalHost, type LocalHost } from "../../src/host/index.ts";

let dir: string;
let host: LocalHost;
const sent: string[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "showby-push-"));
  // Shortened, as a test build of the page would: a beat is believed for 0.5 s.
  process.env.SHOWBY_TEST_BEAT_SECONDS = "0.2";
  process.env.SHOWBY_TEST_IDLE_SECONDS = "3";
  host = await startLocalHost({
    port: 0,
    hostname: "127.0.0.1",
    remote: false,
    dataDir: dir,
    version: "0.0.0-test",
    pushFetch: async (request) => {
      sent.push(request.url);
      return new Response(null, { status: 201 });
    },
  });
  delete process.env.SHOWBY_TEST_BEAT_SECONDS;
  delete process.env.SHOWBY_TEST_IDLE_SECONDS;
  await subscribe();
});

afterAll(async () => {
  await host?.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function post(op: string, body: unknown = {}) {
  const response = await fetch(`${host.url}/api/${op}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response.json();
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

async function ask(lane: string) {
  const bytes = new TextEncoder().encode(lane);
  const sha = createHash("sha256").update(bytes).digest("hex");
  await fetch(`${host.url}/api/blobs/${sha}`, { method: "PUT", body: bytes });
  await post("ask", {
    lane,
    question: "Right?",
    thing: lane,
    files: [{ name: "a.txt", blob: sha }],
  });
}

async function openSocket(headers: Record<string, string>): Promise<WebSocket> {
  const ws = new WebSocket(`${host.url.replace("http", "ws")}/api/live`, { headers });
  await new Promise((resolve, reject) => {
    ws.addEventListener("message", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  return ws;
}

/** Give the background notifier time to finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

const CHROME_ON_LINUX =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

async function subscribe() {
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const p256dh = base64url(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)));
  const auth = base64url(crypto.getRandomValues(new Uint8Array(16)));
  await post("subscribePush", { endpoint: "https://push.example.net/1", keys: { p256dh, auth } });
  await post("putSettings", { notify: { enabled: true, minGapMinutes: 0, held: true } });
}

/** Answer everything, so the next ask is new in the window, and forget what was sent. */
async function fresh() {
  for (;;) {
    const { window } = (await post("queue")) as { window: { id: number }[] };
    if (window.length === 0) break;
    for (const each of window) await post("answer", { id: each.id, verdict: { kind: "none" } });
  }
  await settle();
  sent.length = 0;
}

const page = () => openSocket({ origin: host.url, "user-agent": CHROME_ON_LINUX });
const beat = (ws: WebSocket, type: "here" | "away", idle = 0) =>
  ws.send(JSON.stringify({ type, idle }));

async function lastLog(): Promise<{ outcome: string; viewer?: string }> {
  const { entries } = (await post("pushLog")) as {
    entries: { outcome: string; viewer?: string }[];
  };
  return entries[0]!;
}

let lane = 0;
const next = () => ask(`lane-${++lane}`);

test("N2: a page in use holds the queue's notification back, and the log names its device", async () => {
  await fresh();
  const ws = await page();
  beat(ws, "here");
  await settle();
  await next();
  await settle();
  expect(sent).toEqual([]);
  expect(await lastLog()).toMatchObject({ outcome: "looking", viewer: "Chrome on Linux" });
  // The person keeps using it, then closes it: what they saw is not sent.
  await Bun.sleep(5);
  beat(ws, "here");
  await settle();
  ws.close();
  await Bun.sleep(700);
  expect(sent).toEqual([]);
});

test("N2: an open page that sends no beats is not looking", async () => {
  await fresh();
  const ws = await page();
  await next();
  await settle();
  expect(sent).toEqual(["https://push.example.net/1"]);
  ws.close();
});

test("N2: a page whose last input is past the idle limit is not looking", async () => {
  await fresh();
  const ws = await page();
  beat(ws, "here", 3_500);
  await settle();
  await next();
  await settle();
  expect(sent).toEqual(["https://push.example.net/1"]);
  ws.close();
});

test('N2: "away" (the window lost focus or the page was hidden) ends presence at once', async () => {
  await fresh();
  const ws = await page();
  beat(ws, "here");
  beat(ws, "away");
  await settle();
  await next();
  await settle();
  expect(sent).toEqual(["https://push.example.net/1"]);
  ws.close();
});

test("N2: an ask held back for a page whose beats stop is sent when the presence lapses", async () => {
  await fresh();
  const ws = await page();
  beat(ws, "here");
  await settle();
  await next();
  await settle();
  expect(sent).toEqual([]);
  // No more beats: 0.5 s after the last one, nobody is there, and nobody used the page since.
  await Bun.sleep(700);
  expect(sent).toEqual(["https://push.example.net/1"]);
  ws.close();
});

test("N2: the waker's socket never holds a notification back, even if it beats", async () => {
  await fresh();
  const waker = await openSocket({});
  beat(waker, "here");
  await settle();
  await next();
  await settle();
  expect(sent).toEqual(["https://push.example.net/1"]);
  waker.close();
});

test("N2: the device list says which devices are in use", async () => {
  await fresh();
  const ws = await page();
  expect(((await post("listPushDevices")) as { looking: unknown[] }).looking).toEqual([]);
  beat(ws, "here");
  await settle();
  expect(((await post("listPushDevices")) as { looking: unknown[] }).looking).toEqual([
    { label: "Chrome on Linux", scopes: ["answer", "review"] },
  ]);
  ws.close();
});
