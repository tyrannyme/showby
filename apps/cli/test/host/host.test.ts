import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startLocalHost, type LocalHost } from "../../src/host/index.ts";

let dir: string;
let host: LocalHost;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "showby-host-"));
  host = await startLocalHost({
    port: 0,
    hostname: "127.0.0.1",
    remote: false,
    dataDir: dir,
    version: "0.0.0-test",
  });
});

afterAll(async () => {
  await host?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const post = (op: string, body: unknown = {}) =>
  fetch(`${host.url}/api/${op}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Send raw bytes to the host and return everything it answers. */
async function raw(request: string): Promise<string> {
  const { port } = new URL(host.url);
  let answer = "";
  await new Promise<void>((resolve, reject) => {
    void Bun.connect({
      hostname: "127.0.0.1",
      port: Number(port),
      socket: {
        open(socket) {
          socket.write(request);
        },
        data(_socket, chunk) {
          answer += new TextDecoder().decode(chunk);
        },
        close: () => resolve(),
        error: (_socket, error) => reject(error),
      },
    }).catch(reject);
    setTimeout(resolve, 3000);
  });
  return answer;
}

describe("local host", () => {
  for (const [name, request] of [
    ["an unclosed IPv6 Host", "GET /api/me HTTP/1.1\r\nHost: [::1\r\nConnection: close\r\n\r\n"],
    ["a Host with @ in it", "GET / HTTP/1.1\r\nHost: a@b:1\r\nConnection: close\r\n\r\n"],
    ["HTTP/1.0 with no Host", "GET /api/me HTTP/1.0\r\n\r\n"],
  ]) {
    test(`a request with ${name} gets a plain answer that shows no source`, async () => {
      const answer = await raw(request!);
      expect(answer).toMatch(/^HTTP\/1\.[01] [2-5]\d\d/);
      expect(answer).not.toContain(process.cwd());
      expect(answer).not.toMatch(/\.ts\b|node_modules|at .*:\d+:\d+|\/src\//);
    });
  }

  test.skipIf(process.platform === "win32")("the record is readable by the owner only", () => {
    expect(statSync(join(dir, "showby.db")).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o077).toBe(0);
  });

  test("W5: answers /api/me as the person in open mode", async () => {
    const response = await post("me");
    expect(response.status).toBe(200);
    const me = (await response.json()) as { scopes: string[] };
    expect(me.scopes).toContain("admin");
  });

  test("W5: refuses to start open on a non-loopback hostname", async () => {
    const other = mkdtempSync(join(tmpdir(), "showby-host-"));
    try {
      await expect(
        startLocalHost({
          port: 0,
          hostname: "0.0.0.0",
          remote: false,
          dataDir: other,
          version: "x",
        }),
      ).rejects.toThrow(/--remote/);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("refuses a second host on the same data directory", async () => {
    await expect(
      startLocalHost({ port: 0, hostname: "127.0.0.1", remote: false, dataDir: dir, version: "x" }),
    ).rejects.toThrow(/already serving/);
  });

  test("serves the page or the not-built note for page routes", async () => {
    const response = await fetch(`${host.url}/held`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  test("the live socket sends the current seq on connect and after a change", async () => {
    const ws = new WebSocket(`${host.url.replace("http", "ws")}/api/live`);
    const messages: { seq: number }[] = [];
    const next = () =>
      new Promise<{ seq: number }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no message")), 5000);
        ws.addEventListener(
          "message",
          (event) => {
            clearTimeout(timer);
            const message = JSON.parse(String(event.data)) as { seq: number };
            messages.push(message);
            resolve(message);
          },
          { once: true },
        );
      });
    const first = await next();
    expect(typeof first.seq).toBe("number");
    const changed = next();
    expect((await post("putSettings", { windowSeconds: 600 })).status).toBe(200);
    expect((await changed).seq).toBeGreaterThan(first.seq);
    ws.close();
  });

  test("the live socket refuses a request whose Host is not loopback", async () => {
    const url = new URL(host.url);
    const response = await fetch(`${host.url}/api/live`, {
      headers: { host: `evil.example:${url.port}`, upgrade: "websocket", connection: "Upgrade" },
    });
    expect(response.status).toBe(401);
  });

  test("A6: twenty asks at once get unique ids and the lane limit holds", async () => {
    const bytes = new TextEncoder().encode("a picture");
    const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    expect(
      (await fetch(`${host.url}/api/blobs/${sha}`, { method: "PUT", body: bytes })).status,
    ).toBe(200);
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        post("ask", {
          lane: `a6/lane-${i % 2}`,
          question: `Is take ${i} right?`,
          thing: `thing-${i}`,
          files: [{ name: "take.png", blob: sha, mime: "image/png" }],
        }),
      ),
    );
    const bodies = (await Promise.all(responses.map((r) => r.json()))) as {
      ask?: { id: number; lane: string };
      error?: { code: string };
    }[];
    const made = bodies.filter((b) => b.ask).map((b) => b.ask!);
    const refused = bodies.filter((b) => b.error);
    expect(new Set(made.map((a) => a.id)).size).toBe(made.length);
    expect(made.length).toBe(8);
    for (const lane of ["a6/lane-0", "a6/lane-1"]) {
      expect(made.filter((a) => a.lane === lane).length).toBe(4);
    }
    expect(refused.every((b) => b.error!.code === "lane_full")).toBe(true);
  });
});
