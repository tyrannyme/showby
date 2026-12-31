import { expect, test } from "bun:test";
import { FILES_HEADER } from "@showby/protocol";
import { serveFile } from "@showby/server";
import { edge, type EdgeCache, type EdgeDeps, edgeServes, isPageFile } from "../src/edge.ts";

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

const named = (files: unknown) => encodeURIComponent(JSON.stringify(files));

function setup(mime = "video/mp4", extra: Record<string, string> = {}) {
  const cache = fakeCache();
  const work: Promise<unknown>[] = [];
  const calls = { origin: 0, read: 0 };
  const file = { blob: SHA, mime, name: "take é.mp4", size: CLIP.length };
  const body = (range?: { offset: number; length?: number }) =>
    new Response(range ? CLIP.slice(range.offset, range.offset + range.length!) : CLIP).body!;
  const deps: EdgeDeps = {
    cache,
    // The object: a take's file, the queue that lists two, or an upload it accepted.
    origin: async (request) => {
      calls.origin++;
      const { pathname } = new URL(request.url);
      if (pathname === "/api/queue") {
        const files = [0, 1].map((index) => [`/api/files/1480/${index}`, file]);
        return Response.json(
          { window: [] },
          { headers: { [FILES_HEADER]: named(files), ...extra } },
        );
      }
      if (pathname.startsWith("/api/blobs/")) {
        return Response.json({ sha256: SHA, size: CLIP.length });
      }
      const response = await serveFile(request, file, {
        get: async (_, range) => ({ body: body(range), size: CLIP.length }),
      });
      response.headers.set(FILES_HEADER, named([[pathname, file]]));
      for (const [name, value] of Object.entries(extra)) response.headers.set(name, value);
      return response;
    },
    read: async (_, range) => {
      calls.read++;
      return { body: body(range), size: CLIP.length };
    },
    sha256: async (text) => new Bun.CryptoHasher("sha256").update(text).digest("hex"),
    waitUntil: (each) => void work.push(each),
  };
  const send = (path: string, init?: RequestInit) =>
    edge(new Request(`https://queue.example${path}`, init), deps);
  const get = (headers: Record<string, string>, path = "/api/files/1480/0") =>
    send(path, { headers });
  return { cache, calls, work, get, send };
}

const phone = { cookie: "showby_session=sbs_abc", range: "bytes=4-7" };

test("the first read goes to the object; later ones, ranged, come from this data center", async () => {
  const { calls, work, get, cache } = setup();
  const first = await get(phone);
  expect(first.status).toBe(206);
  expect(await first.text()).toBe("4567");
  expect(first.headers.has(FILES_HEADER)).toBe(false);
  expect(first.headers.get("server-timing")).toContain("miss");
  await Promise.all(work);
  expect(cache.keys().some((key) => key.endsWith(`/__edge/blob/${SHA}`))).toBe(true);

  const again = await get({ ...phone, range: "bytes=10-15" });
  expect(again.status).toBe(206);
  expect(await again.text()).toBe("abcdef");
  expect(again.headers.get("content-range")).toBe("bytes 10-15/16");
  expect(again.headers.get("content-type")).toBe("video/mp4");
  expect(again.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  expect(again.headers.get("content-disposition")).toBe(first.headers.get("content-disposition"));
  expect(again.headers.get("content-disposition")).toStartWith("inline;");
  expect(again.headers.get("server-timing")).toContain("hit");
  expect(again.headers.has(FILES_HEADER)).toBe(false);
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

test("the queue's reply lets that credential, and no other, read its files from here at once", async () => {
  const { calls, work, get, send } = setup("image/png");
  const queue = await send("/api/queue", { method: "POST", headers: { cookie: phone.cookie } });
  expect(queue.headers.has(FILES_HEADER)).toBe(false);
  expect(await queue.json()).toEqual({ window: [] });
  await Promise.all(work);
  expect(calls).toEqual({ origin: 1, read: 0 });

  const first = await get({ cookie: phone.cookie }, "/api/files/1480/1");
  expect(first.headers.get("server-timing")).toContain("near");
  expect(await first.text()).toBe("0123456789abcdef");
  expect(calls.origin).toBe(1);
  await Promise.all(work);
  const again = await get({ cookie: phone.cookie }, "/api/files/1480/1");
  expect(again.headers.get("server-timing")).toContain("hit");

  await get({ cookie: "showby_session=sbs_someone_else" }, "/api/files/1480/1");
  await get({}, "/api/files/1480/1");
  await get({ cookie: phone.cookie }, "/api/files/1481/0");
  expect(calls.origin).toBe(4);
});

test("a page file is sent from here under the same sandbox, and as a download when opened itself", async () => {
  const { calls, work, get } = setup("text/html");
  const ask = (dest: string) => get({ cookie: phone.cookie, "sec-fetch-dest": dest });
  const origin = await ask("iframe");
  const framed = await origin.text();
  await Promise.all(work);
  const here = await ask("iframe");
  expect(await here.text()).toBe(framed);
  expect(here.headers.get("cache-control")).toContain("no-transform");
  expect(here.headers.get("content-security-policy")).toBe(
    "sandbox allow-scripts allow-pointer-lock allow-forms",
  );
  expect(here.headers.get("content-length")).toBe(String(framed.length));
  expect(await (await ask("empty")).text()).toBe("0123456789abcdef");
  expect((await ask("document")).headers.get("content-disposition")).toStartWith("attachment;");
  expect(calls.origin).toBe(1);
});

test("an upload is kept here for the first look, but lets nobody read it", async () => {
  const { calls, cache, work, get, send } = setup();
  const init = { method: "PUT", body: CLIP, headers: { authorization: "Bearer agent" } };
  await send(`/api/blobs/${SHA}?part`, init);
  await Promise.all(work);
  expect(cache.keys()).toEqual([]);
  await send(`/api/blobs/${SHA}`, init);
  await Promise.all(work);
  expect(cache.keys()).toEqual([`https://queue.example/__edge/blob/${SHA}`]);
  await get({ authorization: "Bearer agent" });
  expect(calls.origin).toBe(3);
});

test("a refusal, or a reply that sets a cookie, grants nothing", async () => {
  const { cache, work, get, send } = setup("video/mp4", { "set-cookie": "showby_session=new" });
  await get(phone);
  await send("/api/queue", { method: "POST", headers: phone });
  // Past the file's end.
  await setup().get({ ...phone, range: "bytes=99-" });
  await Promise.all(work);
  expect(cache.keys()).toEqual([]);
});

test("the page's own files never travel to the object; the API and a plugin's files do", () => {
  const at = (path: string, method = "GET") =>
    isPageFile(new Request(`https://queue.example${path}`, { method }));
  for (const path of ["/", "/record/12", "/assets/index-abcd1234.js", "/sw.js", "/apiary"]) {
    expect(at(path)).toBe(true);
  }
  for (const path of ["/api/queue", "/api", "/plugins/markdown/index.js"]) {
    expect(at(path)).toBe(false);
  }
  expect(at("/", "POST")).toBe(false);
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

test("an open page asks the object once, and its files come from this data center", async () => {
  const cache = fakeCache();
  const work: Promise<unknown>[] = [];
  const asked: string[] = [];
  const file = { blob: SHA, mime: "video/webm", name: "a.webm", size: CLIP.length };
  const view = {
    url: "/api/pages/claim.mac/index.html",
    runs: false,
    entry: "index.html",
    files: { "art/a.webm": file },
  };
  let allowed = true;
  const deps: EdgeDeps = {
    cache,
    origin: async (request) => {
      const { pathname } = new URL(request.url);
      asked.push(pathname);
      if (!allowed) return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
      return Response.json(view, { headers: { "cache-control": "no-store" } });
    },
    read: async (_, range) => ({
      body: new Response(range ? CLIP.slice(range.offset, range.offset + range.length!) : CLIP)
        .body!,
      size: CLIP.length,
    }),
    sha256: async (text) => new Bun.CryptoHasher("sha256").update(text).digest("hex"),
    waitUntil: (each) => void work.push(each),
  };
  const get = (path: string, headers: Record<string, string> = {}) =>
    edge(new Request(`https://queue.example${path}`, { headers }), deps);

  const opened = await get("/api/files/1480/0/page", { cookie: phone.cookie });
  expect(await opened.json()).toEqual(view);
  expect(opened.headers.get("cache-control")).toBe("no-store");
  const part = await get("/api/pages/claim.mac/art/a.webm", { range: "bytes=4-7" });
  expect([part.status, await part.text()]).toEqual([206, "4567"]);
  expect(part.headers.get("access-control-allow-origin")).toBe("*");
  expect(part.headers.get("content-security-policy")).toBe("sandbox");
  expect((await get("/api/pages/claim.mac/other")).status).toBe(404);
  expect(asked).toEqual(["/api/files/1480/0/page"]);
  // Another ticket is the object's to judge, and a refusal is passed on.
  allowed = false;
  expect((await get("/api/pages/forged.mac/art/a.webm")).status).toBe(401);
  expect(asked.at(-1)).toBe("/api/pages/forged.mac");
  await Promise.all(work);
});
