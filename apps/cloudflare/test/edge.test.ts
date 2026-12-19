import { expect, test } from "bun:test";
import { BLOB_HEADER } from "@showby/protocol";
import { type EdgeCache, type EdgeDeps, edgeFile, edgeServes } from "../src/edge.ts";

/** Keeps whole responses by URL and answers a Range from one with a length, as Cloudflare's does. */
function fakeCache(): EdgeCache & { keys: () => string[] } {
  const kept = new Map<string, { status: number; headers: Headers; bytes: Uint8Array }>();
  return {
    keys: () => [...kept.keys()],
    async put(request, response) {
      kept.set(request.url, {
        status: response.status,
        headers: new Headers(response.headers),
        bytes: new Uint8Array(await response.arrayBuffer()),
      });
    },
    async match(request) {
      const entry = kept.get(request.url);
      if (!entry) return undefined;
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("range") ?? "");
      if (!range || !entry.headers.has("content-length")) {
        return new Response(entry.bytes, { status: entry.status, headers: entry.headers });
      }
      const [from, to] = [Number(range[1]), Number(range[2])];
      const headers = new Headers(entry.headers);
      headers.set("content-length", String(to - from + 1));
      headers.set("content-range", `bytes ${from}-${to}/${entry.bytes.length}`);
      return new Response(entry.bytes.slice(from, to + 1), { status: 206, headers });
    },
  };
}

const CLIP = new TextEncoder().encode("0123456789abcdef");
const SHA = "ab".repeat(32);

function setup(type = "video/mp4", extra: Record<string, string> = {}) {
  const cache = fakeCache();
  const work: Promise<unknown>[] = [];
  const calls = { origin: 0, read: 0 };
  const deps: EdgeDeps = {
    cache,
    origin: async (request) => {
      calls.origin++;
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("range") ?? "");
      const headers = new Headers({
        "content-type": type,
        "cache-control": "private, max-age=31536000, immutable",
        "accept-ranges": "bytes",
        "content-disposition": 'inline; filename="take.mp4"',
        [BLOB_HEADER]: SHA,
        ...extra,
      });
      if (!range) {
        headers.set("content-length", String(CLIP.length));
        return new Response(CLIP, { headers });
      }
      const [from, to] = [Number(range[1]), Number(range[2])];
      headers.set("content-range", `bytes ${from}-${to}/${CLIP.length}`);
      return new Response(CLIP.slice(from, to + 1), { status: 206, headers });
    },
    read: async () => {
      calls.read++;
      return { body: new Response(CLIP).body!, size: CLIP.length };
    },
    sha256: async (text) => `h(${text.length})`,
    waitUntil: (each) => void work.push(each),
  };
  const get = (headers: Record<string, string>, path = "/api/files/1480/0") =>
    edgeFile(new Request(`https://queue.example${path}`, { headers }), deps);
  return { cache, calls, work, get };
}

const phone = { cookie: "showby_session=sbs_abc", range: "bytes=4-7" };

test("the first read goes to the object; later ones, ranged, come from this data center", async () => {
  const { calls, work, get, cache } = setup();
  const first = await get(phone);
  expect(first.status).toBe(206);
  expect(await first.text()).toBe("4567");
  expect(first.headers.has(BLOB_HEADER)).toBe(false);
  expect(first.headers.get("server-timing")).toContain("miss");
  await Promise.all(work);
  expect(cache.keys().some((key) => key.endsWith(`/__edge/blob/${SHA}`))).toBe(true);

  const again = await get({ ...phone, range: "bytes=10-15" });
  expect(again.status).toBe(206);
  expect(await again.text()).toBe("abcdef");
  expect(again.headers.get("content-range")).toBe("bytes 10-15/16");
  expect(again.headers.get("content-type")).toBe("video/mp4");
  expect(again.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  expect(again.headers.get("content-disposition")).toBe('inline; filename="take.mp4"');
  expect(again.headers.get("server-timing")).toContain("hit");
  expect(again.headers.has(BLOB_HEADER)).toBe(false);
  expect(calls).toEqual({ origin: 1, read: 1 });

  const whole = await get({ cookie: phone.cookie });
  expect(whole.status).toBe(200);
  expect(await whole.text()).toBe("0123456789abcdef");
  expect(calls.origin).toBe(1);
});

test("another credential, or none, asks the object; it alone decides who reads", async () => {
  const { calls, work, get } = setup();
  await get(phone);
  await Promise.all(work);
  await get({ cookie: "showby_session=sbs_someone_else", range: "bytes=0-3" });
  await get({ range: "bytes=0-3" });
  await get({ authorization: "Bearer agent", range: "bytes=0-3" });
  expect(calls.origin).toBe(4);
});

test("a bearer token is the credential alone, and an Authorization the server ignores lends no grant", async () => {
  const { calls, work, get } = setup();
  await get({ authorization: "Bearer agent", cookie: "showby_guest_7=sbg_friend" });
  await Promise.all(work);
  await get({ authorization: "Bearer agent", range: "bytes=0-3" });
  expect(calls.origin).toBe(1);
  // The server reads the session cookie beside a Basic header, so the grant is the cookie's.
  await get({ authorization: "Basic eA==", ...phone });
  await Promise.all(work);
  await get({ authorization: "Basic eA==", range: "bytes=0-3" });
  expect(calls.origin).toBe(3);
});

test("a friend's guest cookie is a credential of its own, and beside a session it is another one", async () => {
  const { calls, work, get } = setup();
  const friend = { cookie: "showby_guest=sbg_friend", range: "bytes=0-3" };
  await get(friend);
  await Promise.all(work);
  await get(friend);
  expect(calls.origin).toBe(1);
  // The person testing their own link: neither cookie lends the other its grant.
  await get({ cookie: "showby_session=sbs_abc; showby_guest=sbg_friend", range: "bytes=0-3" });
  await get(phone);
  expect(calls.origin).toBe(3);
  // A cookie per link is a credential like the bare one: kept for itself, lent to no one.
  const other = { cookie: "showby_guest_7=sbg_other", range: "bytes=0-3" };
  await get(other);
  await Promise.all(work);
  await get(other);
  await get({ cookie: "showby_guest_7=sbg_other; showby_guest_8=sbg_more", range: "bytes=0-3" });
  expect(calls.origin).toBe(5);
});

test("a page, a refusal, a reply that sets a cookie, or a type that is not inert is never kept", async () => {
  for (const [type, extra] of [
    ["text/html", {}],
    ["video/mp4", { "set-cookie": "showby_session=new" }],
  ] as const) {
    const { work, get, cache } = setup(type, extra);
    await get(phone);
    await Promise.all(work);
    expect(cache.keys()).toEqual([]);
  }
  const { cache, work, get } = setup();
  await get({ ...phone, "sec-fetch-dest": "document" });
  await Promise.all(work);
  expect(cache.keys()).toEqual([]);
});

test("only GETs of a take's file, poster or attachment come here", () => {
  const at = (path: string, method = "GET") =>
    edgeServes(new Request(`https://queue.example${path}`, { method }));
  expect(at("/api/files/12/0")).toBe(true);
  expect(at("/api/files/12/0/poster")).toBe(true);
  expect(at("/api/answers/3/1")).toBe(true);
  expect(at("/api/files/12/0", "HEAD")).toBe(false);
  expect(at("/api/queue")).toBe(false);
  expect(at("/api/files/12/0/other")).toBe(false);
});
