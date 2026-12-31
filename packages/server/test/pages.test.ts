// Opening a page over HTTP: the ticket, what is under it, and everything it must not reach.
import { describe, expect, test } from "bun:test";
import { createCore } from "@showby/core";
import { createClient, type PageView } from "@showby/protocol";
import { createApp } from "../src/app.ts";
import { appFetch, memoryBlobs, PERSON_TOKEN, sha256Hex } from "./fake.ts";
import { memorySql } from "./sqlite.ts";

const PAGE = "https://showby.example";

async function rig() {
  const clock = { at: Date.parse("2026-12-01T09:00:00.000Z") };
  const now = () => new Date(clock.at);
  const core = createCore({ sql: memorySql(), now });
  core.migrate();
  const { blobs, stored } = memoryBlobs();
  const app = createApp({
    core,
    blobs,
    host: "cloudflare",
    version: "test",
    open: false,
    personToken: PERSON_TOKEN,
    now,
  });
  const person = createClient({ baseUrl: PAGE, token: PERSON_TOKEN, fetch: appFetch(app) });
  const put = async (text: string) => {
    const bytes = new TextEncoder().encode(text);
    const sha = await sha256Hex(bytes);
    await person.putBlob(sha, bytes);
    return sha;
  };
  const ask = async (html: string, files: Record<string, string> = {}, entry = "index.html") => {
    const parts = await Promise.all(
      Object.entries(files).map(async ([path, text]) => ({ path, blob: await put(text) })),
    );
    const blob = await put(html);
    const file = {
      name: "site.html",
      blob,
      ...(parts.length ? { parts: { entry, files: parts } } : {}),
    };
    const made = await person.ask({ lane: "main", question: "Good?", files: [file], again: true });
    return made.ask;
  };
  /** As a page's frame asks: no cookie, no token, from an origin of its own. */
  const frame = (path: string, headers: Record<string, string> = {}) =>
    app.fetch(new Request(PAGE + path, { headers: { origin: "null", ...headers } }));
  const guestOf = async (id: number) => {
    const link = await person.shareAsk({ id, label: "Sam" });
    const opened = await app.fetch(
      new Request(`${PAGE}/api/guest`, {
        method: "POST",
        headers: { origin: PAGE },
        body: JSON.stringify({ secret: new URL(link.url).hash.slice(1) }),
      }),
    );
    return { link, cookie: opened.headers.get("set-cookie")!.split(";")[0]! };
  };
  return { app, core, person, clock, ask, frame, stored, guestOf };
}

const beside = (view: PageView, path: string) => new URL(path, PAGE + view.url).pathname;

describe("a page of several files", () => {
  test("opens under a ticket, and each file is fetched from beside it, ranged and typed", async () => {
    const { ask, person, frame } = await rig();
    const made = await ask(`<!doctype html><script type="module" src="../js/a.js"></script>`, {
      "js/a.js": "import './b.js'",
      "art/my cat.webm": "0123456789",
      "data.json": "{}",
      "more/index.html": "<h1>more</h1>",
    }, "pages/home.html"); // prettier-ignore
    expect(made.files[0]!.parts).toEqual({
      count: 4,
      size: made.files[0]!.size + 15 + 10 + 2 + 13,
    });
    const view = await person.openPage(made.id, 0);
    expect(view.url).toEndWith("/pages/home.html");

    const page = await frame(view.url, { "sec-fetch-dest": "iframe" });
    expect(page.headers.get("content-security-policy")).toBe(
      "sandbox allow-scripts allow-pointer-lock allow-forms",
    );
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("cache-control")).toContain("private");
    expect(page.headers.get("cache-control")).toContain("no-transform");
    expect(await page.text()).toContain('src="../js/a.js"');

    const script = await frame(beside(view, "../js/a.js"));
    expect(script.headers.get("content-type")).toBe("text/javascript");
    expect(script.headers.get("access-control-allow-origin")).toBe("*");
    expect(script.headers.get("content-security-policy")).toBe("sandbox");
    expect((await frame(beside(view, "../data.json"))).headers.get("content-type")).toBe(
      "application/json",
    );
    const part = await frame(beside(view, "../art/my%20cat.webm"), { range: "bytes=2-4" });
    expect([part.status, await part.text()]).toEqual([206, "234"]);
    // Another page of the same folder runs under the same sandbox.
    const more = await frame(beside(view, "../more/"));
    expect(more.headers.get("content-security-policy")).toContain("allow-scripts");
    // Opened as a page of its own, it is a download.
    const opened = await frame(view.url, { "sec-fetch-dest": "document" });
    expect(opened.headers.get("content-disposition")).toStartWith("attachment");

    const none = await frame(beside(view, "../secret.txt"));
    expect(none.status).toBe(404);
    expect((await frame(beside(view, "../__proto__"))).status).toBe(404);
  });

  test("its files are checked, and changing one makes it another page", async () => {
    const { ask, person } = await rig();
    const files = { "a.css": "b{}" };
    const first = await ask("<b>", files);
    const file = async (parts: unknown, name = "site.html") =>
      person.ask({ lane: "main", question: "?", files: [{ name, blob: first.files[0]!.blob, parts }] } as never); // prettier-ignore
    const blob = (await person.openPage(first.id, 0)).files["a.css"]!.blob;
    for (const path of ["../a.css", "/a.css", "a//b", "showby~/1", ""])
      await expect(file({ entry: "index.html", files: [{ path, blob }] })).rejects.toThrow();
    const twice = { entry: "a.css", files: [{ path: "a.css", blob }] };
    await expect(file(twice)).rejects.toThrow('brings two files at "a.css"');
    const lost = { entry: "index.html", files: [{ path: "a.css", blob: "0".repeat(64) }] };
    await expect(file(lost)).rejects.toThrow("never uploaded");
    const same = { entry: "index.html", files: [{ path: "a.css", blob }] };
    await expect(file(same, "a.png")).rejects.toThrow("only a page brings files");
    await expect(file(same)).rejects.toThrow("already in ask");
    const moved = { entry: "index.html", files: [{ path: "b.css", blob }] };
    expect((await file(moved)).ask.files[0]!.parts?.count).toBe(1);
  });

  test("downloads whole, as a zip any tool opens", async () => {
    const { ask, app } = await rig();
    const made = await ask("<b>hi</b>", { "art/é.txt": "cat", "a.css": "" });
    const get = (headers: Record<string, string>) =>
      app.fetch(new Request(`${PAGE}/api/files/${made.id}/0/zip`, { headers }));
    expect((await get({})).status).toBe(401);
    const zip = await get({ authorization: `Bearer ${PERSON_TOKEN}` });
    expect(zip.headers.get("content-disposition")).toContain("site.zip");
    const bytes = new Uint8Array(await zip.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    let at = view.getUint32(end + 16, true);
    const found: Record<string, string> = {};
    for (let i = 0; i < view.getUint16(end + 10, true); i++) {
      const name = view.getUint16(at + 28, true);
      const local = view.getUint32(at + 42, true);
      const data = local + 30 + name;
      const body = bytes.slice(data, data + view.getUint32(at + 24, true));
      expect(view.getUint32(at + 16, true)).toBe(Bun.hash.crc32(body));
      found[new TextDecoder().decode(bytes.slice(at + 46, at + 46 + name))] =
        new TextDecoder().decode(body);
      at += 46 + name;
    }
    expect(at).toBe(end);
    expect(found).toEqual({ "index.html": "<b>hi</b>", "art/é.txt": "cat", "a.css": "" });
  });
});

describe("who may open a page", () => {
  test("only a reader gets a ticket, and it is good for that one page", async () => {
    const { ask, app, person, frame, guestOf } = await rig();
    const [mine, other] = [await ask("<b>mine</b>"), await ask("<b>other</b>")];
    const open = (id: number, headers: Record<string, string> = {}) =>
      app.fetch(new Request(`${PAGE}/api/files/${id}/0/page`, { headers }));
    expect((await open(mine.id)).status).toBe(401);
    const { cookie } = await guestOf(mine.id);
    expect((await open(other.id, { cookie })).status).toBe(401);
    const opened = await open(mine.id, { cookie });
    expect(opened.headers.get("cache-control")).toBe("no-store");
    const view = (await opened.json()) as PageView;
    expect(await (await frame(view.url)).text()).toContain("<b>mine</b>");

    const [claim, mac] = view.url.split("/")[3]!.split(".") as [string, string];
    const words = JSON.parse(atob(claim.replaceAll("-", "+").replaceAll("_", "/"))) as unknown[];
    words[1] = other.id;
    const forged = btoa(JSON.stringify(words)).replace(/=+$/, "");
    for (const ticket of [`${forged}.${mac}`, claim, `${claim}.`, `${claim}.${mac}x`, "x.y"])
      expect((await frame(`/api/pages/${ticket}/index.html`)).status).toBe(401);
    // A ticket is no sign-in: it opens nothing else.
    const ticket = `${claim}.${mac}`;
    expect((await open(mine.id, { authorization: `Bearer ${ticket}` })).status).toBe(401);
    expect(person).toBeDefined();
  });

  test("a ticket ends with the link or the session it was made for, and by itself in a day", async () => {
    const { ask, app, person, core, clock, frame, guestOf } = await rig();
    const made = await ask("<b>");
    const open = async (cookie: string) => {
      const headers = { cookie };
      const opened = await app.fetch(
        new Request(`${PAGE}/api/files/${made.id}/0/page`, { headers }),
      );
      return ((await opened.json()) as PageView).url;
    };
    const { cookie, link } = await guestOf(made.id);
    const friends = await open(cookie);
    expect((await frame(friends)).status).toBe(200);
    await person.revokeShare({ id: link.share.id });
    expect((await frame(friends)).status).toBe(401);

    const session = core.createSession({
      scopes: ["answer"],
      project: null,
      lane: null,
      via: "token",
      label: "Phone",
      parent: "person",
    } as never);
    const phones = await open(`showby_session=${session.secret}`);
    expect((await frame(phones)).status).toBe(200);
    core.endSession(session.actor.sessionId!);
    expect((await frame(phones)).status).toBe(401);

    const mine = (await person.openPage(made.id, 0)).url;
    clock.at += 11 * 3600_000;
    expect((await frame(mine)).status).toBe(200);
    clock.at += 13 * 3600_000;
    expect((await frame(mine)).status).toBe(401);
  });
});

test("a page sent before is made ready once, the first time it is opened", async () => {
  const { ask, person, core, stored, frame } = await rig();
  const picture = Buffer.alloc(30_000, 7);
  const made = await ask(`<img src="data:image/png;base64,${picture.toString("base64")}">`);
  // As one sent to an older Showby.
  core.saveLaidPage(made.files[0]!.blob, JSON.stringify({ version: 0 }));
  const view = await person.openPage(made.id, 0);
  const kept = stored.size;
  const taken = await frame(beside(view, "showby~/1"));
  expect(taken.headers.get("content-type")).toBe("image/png");
  expect((await taken.arrayBuffer()).byteLength).toBe(30_000);
  expect((await person.openPage(made.id, 0)).url).toBe(view.url);
  expect(stored.size).toBe(kept);
  // The file itself is as it was sent.
  expect((await (await person.readFile(made.id, 0)).arrayBuffer()).byteLength).toBe(
    made.files[0]!.size,
  );
});
