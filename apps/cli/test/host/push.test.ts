// The local host tells the notifier when the person is looking: a browser's
// live socket holds notifications back; the waker's socket does not.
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

test("N2: a browser's live socket holds the queue's notification back; the waker's does not", async () => {
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const p256dh = base64url(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)));
  const auth = base64url(crypto.getRandomValues(new Uint8Array(16)));
  await post("subscribePush", { endpoint: "https://push.example.net/1", keys: { p256dh, auth } });
  await post("putSettings", { notify: { enabled: true, minGapMinutes: 0 } });

  const page = await openSocket({ origin: host.url });
  await ask("one");
  await settle();
  expect(sent).toEqual([]);

  page.close();
  await settle();
  const waker = await openSocket({});
  await ask("two");
  await settle();
  expect(sent).toEqual(["https://push.example.net/1"]);
  waker.close();
});
