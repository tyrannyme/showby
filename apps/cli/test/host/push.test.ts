// The local host tells the notifier when the person is looking: a browser's
// live socket that says the person is at the page holds notifications back;
// the waker's socket does not. The rules themselves are tested in the server.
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
  // Shortened, as a test build of the page would: a beat is believed for 0.3 s.
  process.env.SHOWBY_TEST_BEAT_SECONDS = "0.12";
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
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  const p256dh = Buffer.from(raw).toString("base64url");
  const auth = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
  await post("subscribePush", { endpoint: "https://push.example.net/1", keys: { p256dh, auth } });
  await post("putSettings", { notify: { enabled: true, minGapMinutes: 0, held: true } });
});

afterAll(async () => {
  await host?.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function post(op: string, body: unknown = {}): Promise<any> {
  const response = await fetch(`${host.url}/api/${op}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response.json();
}

let lanes = 0;
async function ask() {
  const lane = `lane-${++lanes}`;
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

async function until(done: () => boolean | Promise<boolean>, ms = 2000): Promise<void> {
  for (const end = Date.now() + ms; !(await done()); await Bun.sleep(10)) {
    if (Date.now() > end) throw new Error("timed out waiting");
  }
}

const here = (ws: WebSocket) => ws.send(JSON.stringify({ type: "here", idle: 0 }));
const looking = async () => (await post("listPushDevices")).looking as unknown[];
const lastLog = async () => (await post("pushLog")).entries[0];

test("a page in use holds the notification back, names its device, and lets it go when its beats stop", async () => {
  const page = await openSocket({
    origin: host.url,
    "user-agent":
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36",
  });
  expect(await looking()).toEqual([]);
  here(page);
  await until(async () => (await looking()).length > 0);
  expect(await looking()).toEqual([{ label: "Chrome on Linux", scopes: ["answer", "review"] }]);
  await ask();
  await until(async () => (await lastLog())?.outcome === "looking");
  expect(await lastLog()).toMatchObject({ outcome: "looking", viewer: "Chrome on Linux" });
  expect(sent).toEqual([]);
  // No more beats: the presence lapses, nobody used the page since, and the host's timer sends it.
  await until(() => sent.length > 0);
  expect(sent).toEqual(["https://push.example.net/1"]);
  page.close();
});

test("the waker's socket never holds a notification back, even if it beats", async () => {
  const { window } = await post("queue");
  for (const each of window) await post("answer", { id: each.id, verdict: { kind: "none" } });
  sent.length = 0;
  const waker = await openSocket({});
  here(waker);
  await Bun.sleep(20);
  await ask();
  await until(() => sent.length > 0);
  expect(sent).toEqual(["https://push.example.net/1"]);
  expect(await looking()).toEqual([]);
  // Sent at once: nothing was held back for it.
  const { entries } = await post("pushLog");
  expect(entries.map((each: { outcome: string }) => each.outcome)).toEqual([
    "sent",
    "sent",
    "looking",
  ]);
  waker.close();
});
