// How the client chooses between one upload and an upload in parts.
import { describe, expect, test } from "bun:test";
import { createClient } from "../src/client.ts";

/** A server that has nothing yet and accepts everything, recording each request. */
function fakeServer() {
  const seen: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    seen.push(`${method} ${url.pathname}${url.search}`);
    if (method === "HEAD") return new Response(null, { status: 404 });
    if (method === "PUT") {
      const size = init?.body ? (await new Response(init.body).arrayBuffer()).byteLength : 0;
      return Response.json({ sha256: url.pathname.split("/")[3], size });
    }
    return Response.json({ sha256: url.pathname.split("/")[3], size: 1000 });
  }) as typeof globalThis.fetch;
  return { seen, client: createClient({ baseUrl: "http://127.0.0.1:4747", fetch }) };
}

const SHA = "a".repeat(64);
const bytes = new Uint8Array(1000).map((_, i) => i & 0xff);

describe("putBlob", () => {
  test("a body no larger than one part goes up in one request", async () => {
    const { seen, client } = fakeServer();
    const progress: unknown[] = [];
    await client.putBlob(SHA, bytes, {
      partSize: 1000,
      onProgress: (step) => progress.push(step),
    });
    expect(seen).toEqual([`PUT /api/blobs/${SHA}`]);
    expect(progress).toEqual([{ sent: 1000, total: 1000 }]);
  });

  test("a stream goes up in one request, whatever its length", async () => {
    const { seen, client } = fakeServer();
    await client.putBlob(SHA, new Blob([bytes]).stream(), { partSize: 10 });
    expect(seen).toEqual([`PUT /api/blobs/${SHA}`]);
  });

  test("a larger body goes up in parts under their own SHA-256, then is joined", async () => {
    for (const body of [bytes, bytes.buffer, new Blob([bytes])]) {
      const { seen, client } = fakeServer();
      const progress: unknown[] = [];
      await client.putBlob(SHA, body, {
        partSize: 400,
        onProgress: (step) => progress.push(step),
      });
      const puts = seen.filter((line) => line.startsWith("PUT"));
      expect(puts).toHaveLength(3);
      for (const put of puts) expect(put).toMatch(/^PUT \/api\/blobs\/[0-9a-f]{64}\?part$/);
      expect(seen.filter((line) => line.startsWith("HEAD"))).toHaveLength(3);
      expect(seen.at(-1)).toBe(`POST /api/blobs/${SHA}/join`);
      expect(progress).toEqual([
        { sent: 400, total: 1000 },
        { sent: 800, total: 1000 },
        { sent: 1000, total: 1000 },
      ]);
    }
  });

  test("the default part size keeps a small file in one request", async () => {
    const { seen, client } = fakeServer();
    await client.putBlob(SHA, bytes);
    expect(seen).toEqual([`PUT /api/blobs/${SHA}`]);
  });
});
