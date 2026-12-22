// The app over the real core: upload, ask, answer, read the letter, ack.
import { expect, test } from "bun:test";
import { createCore } from "@showby/core";
import { createClient, FILES_HEADER, type Scope } from "@showby/protocol";
import { createApp } from "../src/app.ts";
import { type News, newsFor } from "../src/contract.ts";
import { appFetch, memoryBlobs, ORIGIN, PERSON_TOKEN, sha256Hex } from "./fake.ts";
import { memorySql } from "./sqlite.ts";

test("an agent asks with a file, whole or in parts, the person answers, and the agent reads across a part boundary and acks", async () => {
  {
    // an agent asks with a file, the person answers, the agent reads and acks
    const core = createCore({ sql: memorySql(), now: () => new Date() });
    core.migrate();
    const { blobs } = memoryBlobs();
    const app = createApp({
      core,
      blobs,
      host: "cloudflare",
      version: "test",
      open: false,
      personToken: PERSON_TOKEN,
    });
    const person = createClient({ baseUrl: ORIGIN, token: PERSON_TOKEN, fetch: appFetch(app) });

    const { secret } = await person.createToken({
      name: "agent",
      scopes: ["ask"],
      project: "repo",
    });
    const agent = createClient({ baseUrl: ORIGIN, token: secret, fetch: appFetch(app) });

    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0,
      1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
    ]);
    const sha = await sha256Hex(png);
    expect(await agent.hasBlob(sha)).toBe(false);
    expect((await agent.putBlob(sha, png)).mime).toBe("image/png");
    expect(await agent.hasBlob(sha)).toBe(true);

    const { ask } = await agent.ask({
      project: "repo",
      lane: "main",
      question: "Is the dot centred?",
      thing: "dot",
      files: [{ name: "dot.png", blob: sha }],
    });
    expect(ask.state).toBe("open");

    const file = await app.fetch(
      new Request(ORIGIN + new URL(person.fileUrl(ask.id, 0)).pathname, {
        headers: { Authorization: `Bearer ${PERSON_TOKEN}`, Range: "bytes=0-7" },
      }),
    );
    expect(file.status).toBe(206);
    expect(file.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(png.slice(0, 8));

    const waiting = agent.inbox({ project: "repo", lane: "main", wait: 10 });
    expect((await person.queue()).window.map((entry) => entry.id)).toEqual([ask.id]);
    await person.answer({ id: ask.id, verdict: { kind: "text", text: "Yes" } });

    const { letters } = await waiting;
    expect(letters).toHaveLength(1);
    expect(letters[0]).toMatchObject({ askId: ask.id, kind: "verdict" });
    expect((await agent.inbox({ project: "repo", lane: "main" })).letters).toHaveLength(1);
    expect(await agent.ack({ ids: [letters[0]!.id] })).toEqual({ acked: 1 });
    expect((await agent.inbox({ project: "repo", lane: "main" })).letters).toEqual([]);
  }
  {
    // a take uploaded in parts can be asked about and read across a part boundary
    const core = createCore({ sql: memorySql(), now: () => new Date() });
    core.migrate();
    const { blobs } = memoryBlobs();
    const app = createApp({ core, blobs, host: "local", version: "test", open: true });
    const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });

    const bytes = new Uint8Array(10_000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 13) & 0xff;
    const sha = await sha256Hex(bytes);
    const progress: number[] = [];
    const record = await client.putBlob(sha, new Blob([bytes]), {
      partSize: 4096,
      onProgress: ({ sent }) => progress.push(sent),
    });
    expect(record).toMatchObject({ sha256: sha, size: 10_000 });
    expect(progress).toEqual([4096, 8192, 10_000]);
    expect(await client.hasBlob(sha)).toBe(true);

    const { ask } = await client.ask({
      project: "repo",
      lane: "main",
      question: "Does the long take hold up?",
      thing: "long",
      files: [{ name: "long.bin", blob: sha }],
    });
    const file = await app.fetch(
      new Request(ORIGIN + new URL(client.fileUrl(ask.id, 0)).pathname, {
        headers: { Range: "bytes=4000-4199" },
      }),
    );
    expect(file.status).toBe(206);
    expect(file.headers.get("content-range")).toBe("bytes 4000-4199/10000");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes.slice(4000, 4200));
  }
});

test("a clip's poster goes up beside it and is served as an inert picture; a file without one has none", async () => {
  const core = createCore({ sql: memorySql(), now: () => new Date() });
  core.migrate();
  const { blobs } = memoryBlobs();
  const app = createApp({
    core,
    blobs,
    host: "cloudflare",
    version: "test",
    open: false,
    personToken: PERSON_TOKEN,
  });
  const person = createClient({ baseUrl: ORIGIN, token: PERSON_TOKEN, fetch: appFetch(app) });
  const clip = new TextEncoder().encode("not really a clip");
  const still = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0]);
  const [clipSha, stillSha] = await Promise.all([sha256Hex(clip), sha256Hex(still)]);
  await person.putBlob(clipSha, clip);
  expect((await person.putBlob(stillSha, still)).mime).toBe("image/jpeg");

  const { ask } = await person.ask({
    lane: "main",
    question: "Which take?",
    thing: "takes",
    files: [
      { name: "a.mp4", blob: clipSha, mime: "video/mp4", poster: stillSha },
      { name: "b.mp4", blob: clipSha, mime: "video/mp4" },
    ],
  });
  expect(ask.files.map((file) => file.poster)).toEqual([stillSha, undefined]);

  const get = (url: string, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request(ORIGIN + new URL(url).pathname, {
        headers: { Authorization: `Bearer ${PERSON_TOKEN}`, ...headers },
      }),
    );
  const poster = await get(person.posterUrl(ask.id, 0), { "Sec-Fetch-Dest": "image" });
  expect(poster.status).toBe(200);
  expect(poster.headers.get("content-type")).toBe("image/jpeg");
  expect(poster.headers.get("x-content-type-options")).toBe("nosniff");
  expect(poster.headers.get("content-security-policy")).toBe("sandbox");
  expect(poster.headers.get("content-disposition")).toStartWith("inline;");
  expect(new Uint8Array(await poster.arrayBuffer())).toEqual(still);
  const opened = await get(person.posterUrl(ask.id, 0), { "Sec-Fetch-Dest": "document" });
  expect(opened.headers.get("content-disposition")).toStartWith("attachment;");
  expect((await get(person.posterUrl(ask.id, 1))).status).toBe(404);
});

test("the person attaches a file to an answer, and the agent that asked reads it while another project's agent cannot", async () => {
  const core = createCore({ sql: memorySql(), now: () => new Date() });
  core.migrate();
  const { blobs } = memoryBlobs();
  const app = createApp({
    core,
    blobs,
    host: "cloudflare",
    version: "test",
    open: false,
    personToken: PERSON_TOKEN,
  });
  const person = createClient({ baseUrl: ORIGIN, token: PERSON_TOKEN, fetch: appFetch(app) });
  const agentFor = async (project: string) => {
    const { secret } = await person.createToken({ name: project, scopes: ["ask"], project });
    return createClient({ baseUrl: ORIGIN, token: secret, fetch: appFetch(app) });
  };
  const agent = await agentFor("repo");
  const stranger = await agentFor("other");

  const { ask } = await agent.ask({
    project: "repo",
    lane: "main",
    question: "Keep the title as it is?",
    choices: [{ label: "Yes" }, { label: "No" }],
    files: [],
  });
  const words = new TextEncoder().encode("Showby, in caps");
  const sha = await sha256Hex(words);
  await person.putBlob(sha, words);
  await person.answer({
    id: ask.id,
    verdict: { kind: "none", files: [{ name: "title.txt", blob: sha, mime: "text/plain" }] },
  });

  const [letter] = (await agent.inbox({ project: "repo", lane: "main" })).letters;
  const answer = letter!.verdict!.answer;
  expect(answer).toMatchObject({
    kind: "none",
    files: [{ name: "title.txt", size: words.length }],
  });
  const read = await agent.readAnswerFile(letter!.verdict!.id, 0);
  expect(read.headers.get("content-type")).toStartWith("text/plain");
  expect(await read.text()).toBe("Showby, in caps");
  const refused = await stranger.readAnswerFile(letter!.verdict!.id, 0).catch((error) => error);
  expect(refused.code).toBe("not_found");
});

test("a map note's picture and a clip's still are served as a take's are, to whoever may read the map", async () => {
  const core = createCore({ sql: memorySql(), now: () => new Date() });
  core.migrate();
  const { blobs } = memoryBlobs();
  const app = createApp({
    core,
    blobs,
    host: "cloudflare",
    version: "test",
    open: false,
    personToken: PERSON_TOKEN,
  });
  const person = createClient({ baseUrl: ORIGIN, token: PERSON_TOKEN, fetch: appFetch(app) });
  const tokenFor = async (project: string) =>
    (await person.createToken({ name: project, scopes: ["ask"], project })).secret;
  const [game, other] = [await tokenFor("game"), await tokenFor("other")];
  const agent = createClient({ baseUrl: ORIGIN, token: game, fetch: appFetch(app) });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const pngSha = await sha256Hex(png);
  await agent.putBlob(pngSha, png);
  const { map } = await agent.editMap({
    project: "game",
    map: "boss",
    lane: "art",
    edits: [{ op: "add", file: { name: "arena.png", blob: pngSha } }],
  });
  const get = (url: string, token: string, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request(ORIGIN + new URL(url).pathname, {
        headers: { Authorization: `Bearer ${token}`, ...headers },
      }),
    );
  const url = person.mapFileUrl(map.id, 1);
  const seen = await get(url, game, { Range: "bytes=0-3", "Sec-Fetch-Dest": "image" });
  expect(seen.status).toBe(206);
  expect(seen.headers.get("content-type")).toBe("image/png");
  expect(seen.headers.get("content-security-policy")).toBe("sandbox");
  expect(seen.headers.get("x-content-type-options")).toBe("nosniff");
  expect(seen.headers.get("content-disposition")).toStartWith("inline;");
  const opened = await get(url, PERSON_TOKEN, { "Sec-Fetch-Dest": "document" });
  expect(opened.headers.get("content-disposition")).toStartWith("attachment;");
  // Another project's agent, and a picture with no still, find nothing.
  expect((await get(url, other)).status).toBe(404);
  expect((await get(person.mapFileUrl(map.id, 1, true), PERSON_TOKEN)).status).toBe(404);
  // An agent with ask and watch, as showby map files reads them, gets the bytes as they are.
  const { secret } = await person.createToken({ name: "w", scopes: ["ask", "watch"] });
  const watcher = createClient({ baseUrl: ORIGIN, token: secret, fetch: appFetch(app) });
  const bytes = await (await watcher.readMapFile(map.id, 1)).arrayBuffer();
  expect(new Uint8Array(bytes)).toEqual(png);
  expect((await agent.readMapFile(map.id, 9).catch((error) => error)).code).toBe("not_found");
});

test("on Cloudflare a reply names the files its caller may read, and the live news carries the events", async () => {
  const core = createCore({ sql: memorySql(), now: () => new Date() });
  core.migrate();
  const { blobs } = memoryBlobs();
  const setup = { core, blobs, version: "test", open: false, personToken: PERSON_TOKEN };
  const app = createApp({ ...setup, host: "cloudflare" });
  const news: News[] = [];
  app.onChange((each) => news.push(each));
  const person = createClient({ baseUrl: ORIGIN, token: PERSON_TOKEN, fetch: appFetch(app) });
  const token = (name: string, scopes: Scope[]) => person.createToken({ name, scopes });
  const agent = await token("agent", ["ask"]);
  const reviewer = await token("reviewer", ["review"]);
  const bytes = new TextEncoder().encode("<h1>Hello</h1>");
  const blob = await sha256Hex(bytes);
  await person.putBlob(blob, bytes);
  const files = [{ name: "héllo.html", mime: "text/html", blob }];
  const { ask } = await createClient({
    baseUrl: ORIGIN,
    token: agent.secret,
    fetch: appFetch(app),
  }).ask({ project: "repo", lane: "main", question: "Is this page right?", files });

  const named = async (path: string, secret: string, on = app, method = "POST") => {
    const response = await on.fetch(
      new Request(ORIGIN + path, { method, headers: { Authorization: `Bearer ${secret}` } }),
    );
    const header = response.headers.get(FILES_HEADER);
    return header && JSON.parse(decodeURIComponent(header));
  };
  const file = { blob, mime: "text/html", name: "héllo.html", size: bytes.length };
  const path = `/api/files/${ask.id}/0`;
  expect(await named("/api/queue", PERSON_TOKEN)).toEqual([[path, file]]);
  expect(await named(path, reviewer.secret, app, "GET")).toEqual([[path, file]]);
  // An agent may not read them, and a local Showby has nobody to tell.
  expect(await named("/api/queue", agent.secret)).toBeNull();
  expect(await named(path, agent.secret, app, "GET")).toBeNull();
  expect(
    await named("/api/queue", PERSON_TOKEN, createApp({ ...setup, host: "local" })),
  ).toBeNull();

  const last = news.at(-1)!;
  expect(last.events!.map((event) => event.type)).toContain("ask.created");
  expect(last.events!.every((event) => event.seq > last.after! && event.seq <= last.seq)).toBe(
    true,
  );
  expect(JSON.parse(newsFor(last, false))).toEqual({ seq: last.seq });
  expect(JSON.parse(newsFor(last, true))).toHaveProperty("events");
});
