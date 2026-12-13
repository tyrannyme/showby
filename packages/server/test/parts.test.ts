// Large takes go up in parts, each an ordinary blob, then are joined.
import { describe, expect, test } from "bun:test";
import { type Blobs, createSha256 } from "@showby/core";
import { createClient, SESSION_COOKIE } from "@showby/protocol";
import {
  AGENT_TOKEN,
  appFetch,
  memoryBlobs,
  ORIGIN,
  PERSON_TOKEN,
  setup,
  sha256Hex,
} from "./fake.ts";

const PNG_HEAD = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
  0, 0, 0, 1, 8, 6, 0, 0, 0,
];

/** A PNG header and then `size` bytes in all, so the probe has something to find. */
function take(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 7 + 3) & 0xff;
  bytes.set(PNG_HEAD);
  return bytes;
}

/** The core's hasher behind promises, as Cloudflare's native one is. */
function asyncSha256() {
  const hasher = createSha256();
  return {
    update: async (chunk: Uint8Array) => hasher.update(chunk),
    digest: async () => hasher.digest(),
  };
}

/** A fetch through the app that records each request as "METHOD path". */
function recording(app: ReturnType<typeof setup>["app"]) {
  const seen: string[] = [];
  const through = appFetch(app);
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    return through(input, init);
  }) as typeof globalThis.fetch;
  return { seen, fetch };
}

function join(app: ReturnType<typeof setup>["app"], sha: string, parts: unknown) {
  return app.fetch(
    new Request(`${ORIGIN}/api/blobs/${sha}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parts }),
    }),
  );
}

function putPart(app: ReturnType<typeof setup>["app"], sha: string, bytes: Uint8Array) {
  return app.fetch(new Request(`${ORIGIN}/api/blobs/${sha}?part`, { method: "PUT", body: bytes }));
}

/** Storage that deletes, where the first read of `slow` (or a look at it) says so and waits for `release`. */
function gated(what: "get" | "head") {
  const { blobs: memory, stored } = memoryBlobs();
  const opened = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let waited = false;
  const slow = { sha: "" };
  const blobs: Blobs = {
    ...memory,
    async delete(sha) {
      stored.delete(sha);
    },
    async [what](sha: string, range?: { offset: number; length: number }) {
      if (sha === slow.sha && !waited) {
        waited = true;
        entered.resolve();
        await opened.promise;
      }
      return what === "get" ? memory.get(sha, range) : memory.head(sha);
    },
  };
  return { blobs, stored, slow, release: opened.resolve, waiting: entered.promise };
}

async function errorOf(response: Response) {
  const body = (await response.json()) as { error: { code: string; message: string } };
  return body.error;
}

describe("uploading in parts", () => {
  test("a file joined from parts is byte-identical, gets a single PUT's record, resumes without resending stored parts, and answers at once when already registered", async () => {
    {
      // a file joined from parts is byte-identical and gets the record a single PUT gets
      const bytes = take(1000);
      const sha = await sha256Hex(bytes);

      const single = setup();
      const whole = await createClient({ baseUrl: ORIGIN, fetch: appFetch(single.app) }).putBlob(
        sha,
        bytes,
      );

      const parted = setup();
      const { seen, fetch } = recording(parted.app);
      const record = await createClient({ baseUrl: ORIGIN, fetch }).putBlob(
        sha,
        new Blob([bytes]),
        {
          partSize: 300,
        },
      );

      expect(record).toEqual(whole);
      expect(record).toMatchObject({ sha256: sha, size: 1000, mime: "image/png" });
      expect(parted.stored.get(sha)).toEqual(bytes);
      expect(seen.filter((line) => line.startsWith("PUT"))).toHaveLength(4);
      expect(seen.at(-1)).toBe(`POST /api/blobs/${sha}/join`);
      // Parts are stored but not registered: only the take is in the record.
      expect([...parted.state.blobs.keys()]).toEqual([sha]);
      expect(parted.stored.size).toBe(5);
    }
    {
      // an interrupted upload resumes without sending finished parts again
      const bytes = take(1000);
      const sha = await sha256Hex(bytes);
      const { app, state } = setup();
      const { seen, fetch } = recording(app);
      let puts = 0;
      const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
        if (init?.method === "PUT" && ++puts === 3) throw new Error("the line dropped");
        return fetch(input, init);
      }) as typeof globalThis.fetch;

      const client = createClient({ baseUrl: ORIGIN, fetch: flaky });
      await expect(client.putBlob(sha, bytes, { partSize: 300 })).rejects.toMatchObject({
        code: "unreachable",
      });
      expect(state.blobs.has(sha)).toBe(false);

      seen.length = 0;
      expect((await client.putBlob(sha, bytes, { partSize: 300 })).size).toBe(1000);
      // Parts one and two were already there; only three and four go up.
      expect(seen.filter((line) => line.startsWith("PUT"))).toHaveLength(2);
      expect(seen.filter((line) => line.startsWith("HEAD"))).toHaveLength(4);
    }
    {
      // a join for a blob already registered answers at once
      const { app, state } = setup();
      const sha = "d".repeat(64);
      state.blobs.set(sha, { sha256: sha, size: 5, mime: "video/mp4" });
      const response = await join(app, sha, ["e".repeat(64)]);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ sha256: sha, size: 5, mime: "video/mp4" });
    }
    {
      // HEAD with ?part looks in storage, and a stored part is not sent again
      const { app, state } = setup();
      const a = take(100);
      const sha = await sha256Hex(a);
      const head = (path: string) => app.fetch(new Request(ORIGIN + path, { method: "HEAD" }));
      expect((await head(`/api/blobs/${sha}?part`)).status).toBe(404);
      expect(await (await putPart(app, sha, a)).json()).toEqual({ sha256: sha, size: 100 });
      expect((await head(`/api/blobs/${sha}?part`)).status).toBe(200);
      expect((await head(`/api/blobs/${sha}`)).status).toBe(404);
      expect(state.blobs.size).toBe(0);
      const again = await putPart(app, sha, new Uint8Array([1, 2, 3]));
      expect(await again.json()).toEqual({ sha256: sha, size: 100 });
    }
  });

  test("bytes that do not match their name, for a part or the join, are refused and leave nothing", async () => {
    {
      // a join whose bytes do not match the final name leaves nothing
      const { app, state, stored } = setup();
      const a = take(100);
      const shaA = await sha256Hex(a);
      await putPart(app, shaA, a);
      const wrong = await sha256Hex(new TextEncoder().encode("something else"));

      const response = await join(app, wrong, [shaA, shaA]);
      expect(response.status).toBe(400);
      expect((await errorOf(response)).code).toBe("invalid");
      expect(stored.has(wrong)).toBe(false);
      expect(state.blobs.size).toBe(0);
    }
    {
      // a part with the wrong bytes is refused like any blob
      const { app, stored } = setup();
      const sha = await sha256Hex(take(100));
      const response = await putPart(app, sha, take(99));
      expect(response.status).toBe(400);
      expect(stored.size).toBe(0);
    }
    {
      // an async hasher, as on Cloudflare, checks the bytes the same way
      const { app, stored } = setup({ sha256: asyncSha256 });
      const bytes = take(100);
      const sha = await sha256Hex(bytes);
      expect((await putPart(app, sha, take(99))).status).toBe(400);
      expect(stored.size).toBe(0);
      expect((await putPart(app, sha, bytes)).status).toBe(200);
      expect(stored.get(sha)).toEqual(bytes);
    }
  });

  test("a join needs a list of parts that are all there, even while it reads them", async () => {
    {
      // a join naming a part never uploaded is refused
      const { app, stored } = setup();
      const a = take(100);
      const shaA = await sha256Hex(a);
      await putPart(app, shaA, a);
      const final = await sha256Hex(new Uint8Array([...a, ...a]));

      const response = await join(app, final, [shaA, "c".repeat(64)]);
      expect(response.status).toBe(409);
      const body = await errorOf(response);
      expect(body.code).toBe("missing_blob");
      expect(body.message).toContain("c".repeat(64));
      expect(stored.has(final)).toBe(false);
    }
    {
      // a part that vanishes during the join is refused and leaves nothing
      const { blobs: memory, stored } = memoryBlobs();
      const blobs: Blobs = {
        ...memory,
        get: async (sha, range) => (sha === gone ? null : memory.get(sha, range)),
      };
      const { app, state } = setup({ blobs });
      const a = take(100);
      const b = take(50);
      const shaA = await sha256Hex(a);
      const gone = await sha256Hex(b);
      await putPart(app, shaA, a);
      await putPart(app, gone, b);
      const final = await sha256Hex(new Uint8Array([...a, ...b]));

      const response = await join(app, final, [shaA, gone]);
      expect(response.status).toBe(409);
      expect((await errorOf(response)).code).toBe("missing_blob");
      expect(stored.has(final)).toBe(false);
      expect(state.blobs.size).toBe(0);
    }
    {
      // a join needs a list of SHA-256 names and upload access
      const { app } = setup();
      expect((await join(app, "d".repeat(64), [])).status).toBe(400);
      expect((await join(app, "d".repeat(64), ["nope"])).status).toBe(400);
      expect((await join(app, "NOTAHASH", ["e".repeat(64)])).status).toBe(400);
      const remote = setup({ open: false, personToken: "person-secret-0123456789abcdef" });
      expect((await join(remote.app, "d".repeat(64), ["e".repeat(64)])).status).toBe(401);
      const bytes = take(100);
      const part = await sha256Hex(bytes);
      remote.stored.set(part, bytes);
      for (const [i, scope] of (["ask", "answer", "admin", "watch"] as const).entries()) {
        remote.state.tokens.set(scope, { scopes: [scope] });
        const parts = Array.from({ length: i + 2 }, () => part);
        const sha = await sha256Hex(new Uint8Array(parts.flatMap(() => [...bytes])));
        const response = await remote.app.fetch(
          new Request(`${ORIGIN}/api/blobs/${sha}/join`, {
            method: "POST",
            headers: { Authorization: `Bearer ${scope}` },
            body: JSON.stringify({ parts }),
          }),
        );
        expect(response.status).toBe(scope === "watch" ? 403 : 200);
        expect(remote.state.blobs.has(sha)).toBe(scope !== "watch");
      }
    }
  });

  test("when storage can delete, parts are removed after the join, but registered blobs stay", async () => {
    const { blobs: memory, stored } = memoryBlobs();
    const deleted: string[] = [];
    const blobs: Blobs = {
      ...memory,
      async delete(sha) {
        deleted.push(sha);
        stored.delete(sha);
      },
    };
    const { app, state } = setup({ blobs });
    const a = take(100);
    const b = take(60);
    const shaA = await sha256Hex(a);
    const shaB = await sha256Hex(b);
    await putPart(app, shaA, a);
    await putPart(app, shaB, b);
    // B is also a take someone uploaded on its own.
    state.blobs.set(shaB, { sha256: shaB, size: 60 });
    const whole = new Uint8Array([...a, ...b, ...a]);
    const final = await sha256Hex(whole);

    const response = await join(app, final, [shaA, shaB, shaA]);
    expect(response.status).toBe(200);
    expect(deleted).toEqual([shaA]);
    expect(stored.get(final)).toEqual(whole);
    expect(stored.has(shaB)).toBe(true);
  });

  test("joining again keeps a part being probed as a standalone upload", async () => {
    const { blobs, stored, slow, release, waiting } = gated("get");
    const { app, state } = setup({ blobs });
    const a = take(100);
    const b = take(60);
    const shaA = await sha256Hex(a);
    const shaB = await sha256Hex(b);
    const whole = new Uint8Array([...a, ...b]);
    const final = await sha256Hex(whole);
    const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
    await client.putBlob(final, whole);
    await putPart(app, shaB, b);

    slow.sha = shaA;
    const uploading = client.putBlob(shaA, a);
    await waiting;
    expect((await join(app, final, [shaA, shaB])).status).toBe(200);
    release();
    await uploading;
    expect(state.blobs.has(shaA)).toBe(true);
    expect(stored.get(shaA)).toEqual(a);
    expect(stored.has(shaB)).toBe(false);
  });

  test("two joins of the same file at once both answer with its record, and joining one already registered removes its parts", async () => {
    for (const what of ["get", "head"] as const) {
      // the second join finds a part gone (while streaming, or before) because the first finished
      const { blobs, stored, slow, release, waiting } = gated(what);
      const { app, state } = setup({ blobs });
      const a = take(100);
      const b = take(60);
      const shaA = await sha256Hex(a);
      const shaB = await sha256Hex(b);
      await putPart(app, shaA, a);
      await putPart(app, shaB, b);
      slow.sha = shaB;
      const final = await sha256Hex(new Uint8Array([...a, ...b]));

      const second = join(app, final, [shaA, shaB]);
      await waiting;
      const first = await join(app, final, [shaA, shaB]);
      expect(first.status).toBe(200);
      release();
      const late = await second;
      expect(late.status).toBe(200);
      expect(await late.json()).toEqual(await first.json());
      expect([...state.blobs.keys()]).toEqual([final]);
      expect([...stored.keys()]).toEqual([final]);
    }
    {
      // parts sent again for a file already registered are removed, but a registered one stays
      const { blobs: memory, stored } = memoryBlobs();
      const blobs: Blobs = {
        ...memory,
        async delete(sha) {
          stored.delete(sha);
        },
      };
      const { app, state } = setup({ blobs });
      const a = take(100);
      const b = take(60);
      const shaA = await sha256Hex(a);
      const shaB = await sha256Hex(b);
      await putPart(app, shaA, a);
      await putPart(app, shaB, b);
      state.blobs.set(shaB, { sha256: shaB, size: 60 });
      const final = await sha256Hex(new Uint8Array([...a, ...b]));
      state.blobs.set(final, { sha256: final, size: 160 });

      const response = await join(app, final, [shaA, shaB]);
      expect(response.status).toBe(200);
      expect(stored.has(shaA)).toBe(false);
      expect(stored.has(shaB)).toBe(true);
    }
  });

  for (const refusedFirst of [true, false]) {
    test(`concurrent part uploads keep the successful writer's bytes when the refused writer finishes ${refusedFirst ? "first" : "last"}`, async () => {
      const { blobs, stored } = gated("get");
      const { app, state } = setup({ blobs, open: false, personToken: PERSON_TOKEN });
      const bytes = take(100);
      const sha = await sha256Hex(bytes);
      const entered = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const put = (token: string, body: RequestInit["body"]) =>
        app.fetch(
          new Request(`${ORIGIN}/api/blobs/${sha}?part`, {
            method: "PUT",
            headers: { Authorization: `Bearer ${token}` },
            body,
            duplex: "half",
          } as RequestInit),
        );
      const slow = put(
        refusedFirst ? PERSON_TOKEN : AGENT_TOKEN,
        new ReadableStream(
          {
            async pull(controller) {
              entered.resolve();
              await finish.promise;
              controller.enqueue(bytes);
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
      );
      await entered.promise;
      const fast = put(refusedFirst ? AGENT_TOKEN : PERSON_TOKEN, bytes);
      state.tokens.delete(AGENT_TOKEN);
      const first = await fast;
      finish.resolve();
      const last = await slow;
      expect(first.status).toBe(refusedFirst ? 401 : 200);
      expect(last.status).toBe(refusedFirst ? 200 : 401);
      expect(stored.get(sha)).toEqual(bytes);
      expect(state.blobs.has(sha)).toBe(false);
    });
  }

  test("a caller revoked while sending a join cannot use a registered blob to delete parts", async () => {
    const { blobs, stored } = gated("get");
    const { app, state } = setup({ blobs, open: false, personToken: PERSON_TOKEN });
    const sha = "a".repeat(64);
    const part = "b".repeat(64);
    state.blobs.set(sha, { sha256: sha, size: 100 });
    stored.set(part, take(50));
    const body = new ReadableStream(
      {
        pull(controller) {
          state.tokens.delete(AGENT_TOKEN);
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ parts: [part] })));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const response = await app.fetch(
      new Request(`${ORIGIN}/api/blobs/${sha}/join`, {
        method: "POST",
        headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
        body,
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(401);
    expect(stored.has(part)).toBe(true);
  });

  test("ending an upgraded cookie session during upload refuses the bytes", async () => {
    const { blobs, stored } = gated("get");
    const { app, core, state } = setup({ blobs, open: false, personToken: PERSON_TOKEN });
    const bytes = take(100);
    const sha = await sha256Hex(bytes);
    const body = new ReadableStream(
      {
        pull(controller) {
          const [session] = core.listSessions({ scopes: ["admin"] }, undefined).sessions;
          core.endSession(session!.id);
          controller.enqueue(bytes);
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const response = await app.fetch(
      new Request(`${ORIGIN}/api/blobs/${sha}`, {
        method: "PUT",
        headers: { Cookie: `${SESSION_COOKIE}=${PERSON_TOKEN}` },
        body,
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(401);
    expect(stored.has(sha)).toBe(false);
    expect(state.blobs.has(sha)).toBe(false);
  });

  test("an upload whose caller is refused once the body has arrived is 401 and leaves nothing stored", async () => {
    for (const query of ["?part", ""]) {
      const { blobs: memory, stored } = memoryBlobs();
      const blobs: Blobs = {
        ...memory,
        async delete(sha) {
          stored.delete(sha);
        },
      };
      const { app, state } = setup({ blobs, open: false, personToken: PERSON_TOKEN });
      const bytes = take(100);
      const sha = await sha256Hex(bytes);
      // The token is revoked while the body is still on its way.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, 50));
        },
        pull(controller) {
          state.tokens.delete(AGENT_TOKEN);
          controller.enqueue(bytes.slice(50));
          controller.close();
        },
      });
      const response = await app.fetch(
        new Request(`${ORIGIN}/api/blobs/${sha}${query}`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
          body,
          duplex: "half",
        } as RequestInit),
      );
      expect(response.status).toBe(401);
      expect(stored.size).toBe(0);
      expect(state.blobs.size).toBe(0);
    }
  });
});
