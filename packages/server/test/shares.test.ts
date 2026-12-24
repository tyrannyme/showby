// A friend's link over HTTP: the guest cookie, and everything it must not reach.
import { describe, expect, test } from "bun:test";
import { createCore } from "@showby/core";
import {
  createClient,
  GUEST_COOKIE,
  SESSION_COOKIE,
  type ShowbyClient,
  ShowbyError,
} from "@showby/protocol";
import { createApp } from "../src/app.ts";
import { appFetch, memoryBlobs, PERSON_TOKEN, sha256Hex } from "./fake.ts";
import { memorySql } from "./sqlite.ts";

const PAGE = "https://showby.example";
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
  0, 0, 0, 1, 8, 6, 0, 0, 0,
]);

function rig(open = false) {
  const sql = memorySql();
  const clock = { at: Date.parse("2026-12-01T09:00:00.000Z") };
  const now = () => new Date(clock.at);
  const core = createCore({ sql, now });
  core.migrate();
  const app = createApp({
    core,
    blobs: memoryBlobs().blobs,
    host: "cloudflare",
    version: "test",
    open,
    personToken: open ? undefined : PERSON_TOKEN,
    now,
  });
  const base = open ? "http://127.0.0.1:4747" : PAGE;
  const person = createClient({
    baseUrl: base,
    token: open ? undefined : PERSON_TOKEN,
    fetch: appFetch(app),
  });
  return { app, core, person, clock, base };
}

/** A browser that keeps every cookie it is given, and sends each only where its Path says. */
function browser(app: { fetch(request: Request): Promise<Response> }, base = PAGE) {
  const jar = new Map<string, { value: string; path: string }>();
  const sets: string[] = [];
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input as string, init);
    request.headers.set("Origin", base);
    const path = new URL(request.url).pathname;
    const cookies = [...jar]
      .filter(([, cookie]) => path.startsWith(cookie.path))
      .map(([name, cookie]) => `${name}=${cookie.value}`);
    if (cookies.length > 0) request.headers.set("Cookie", cookies.join("; "));
    const response = await app.fetch(request);
    const set = response.headers.get("set-cookie");
    if (set) {
      sets.push(set);
      const [pair = "", ...attributes] = set.split(";").map((part) => part.trim());
      const at = pair.indexOf("=");
      const where = attributes.find((a) => a.startsWith("Path="))?.slice(5) ?? "/";
      jar.set(pair.slice(0, at), { value: pair.slice(at + 1), path: where });
    }
    return response;
  }) as typeof fetch;
  return { client: createClient({ baseUrl: base, fetch: send }), send, jar, sets };
}

async function askWithPicture(person: ShowbyClient, thing: string, lane = "main") {
  const sha = await sha256Hex(PNG);
  await person.putBlob(sha, PNG);
  const made = await person.ask({
    lane,
    thing,
    question: `Which ${thing}?`,
    files: [{ name: "dot.png", blob: sha }],
    choices: [{ label: "Keep" }, { label: "Redo", description: "Start over" }],
    again: true,
  });
  return made.ask;
}

async function refused(work: Promise<unknown>): Promise<ShowbyError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ShowbyError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

const secretOf = (url: string) => url.slice(url.indexOf("#") + 1);

describe("a shared link over HTTP", () => {
  test("the person shares; the friend's page spends the link on a guest cookie sent only to /api", async () => {
    const r = rig();
    const ask = await askWithPicture(r.person, "logo");
    const made = await r.person.shareAsk({ id: ask.id, label: "Sam" });
    expect(made.url).toStartWith(`${PAGE}/shared#`);
    const friend = browser(r.app);
    const view = await friend.client.openShare(secretOf(made.url));
    expect(view).toMatchObject({ askId: ask.id, label: "Sam", question: "Which logo?" });
    expect(view.choices[1]).toEqual({ label: "Redo", description: "Start over" });
    const cookie = friend.sets[0]!;
    expect(cookie).toStartWith(`${GUEST_COOKIE}_${made.share.id}=sbg_`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Path=/api;");
    expect(cookie).toContain("Secure");

    expect((await friend.client.sharedAsk()).askId).toBe(ask.id);
    const given = await friend.client.giveOpinion({ choice: 0, text: "Clean" });
    expect(given.opinion).toMatchObject({ label: "Sam", choice: 0, text: "Clean" });
    const seen = await r.person.getAsk({ id: ask.id });
    expect(seen.ask.opinions?.[0]).toMatchObject({ label: "Sam", choice: 0, text: "Clean" });
    expect((await r.person.inbox({ lane: "main" })).letters).toHaveLength(0);
  });

  test("a guest reads its ask's files and posters only, and is refused everything else as if signed out", async () => {
    const r = rig();
    const ask = await askWithPicture(r.person, "logo");
    const other = await askWithPicture(r.person, "icon");
    const made = await r.person.shareAsk({ id: ask.id, label: "Sam" });
    const friend = browser(r.app);
    await friend.client.openShare(secretOf(made.url));

    const file = await friend.send(`${PAGE}/api/files/${ask.id}/0`);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-security-policy")).toBe("sandbox");
    expect((await friend.send(`${PAGE}/api/files/${other.id}/0`)).status).toBe(401);
    // No poster, but the guest is let in to be told so.
    expect((await friend.send(`${PAGE}/api/files/${ask.id}/0/poster`)).status).toBe(404);
    expect((await friend.send(`${PAGE}/api/files/${other.id}/0/poster`)).status).toBe(401);
    // Beside a bearer token the guest cookie is not read: the edge keys the file on the token alone.
    const withToken = { headers: { Authorization: "Bearer sbt_not_a_token" } };
    expect((await friend.send(`${PAGE}/api/files/${ask.id}/0`, withToken)).status).toBe(401);

    for (const call of [
      () => friend.client.me(),
      () => friend.client.queue(),
      () => friend.client.getAsk({ id: ask.id }),
      () => friend.client.listAsks(),
      () => friend.client.events(),
      () => friend.client.listProjects(),
      () => friend.client.getSettings(),
      () => friend.client.answer({ id: ask.id, verdict: { kind: "choice", choice: 0 } }),
      () => friend.client.shareAsk({ id: ask.id, label: "Kim" }),
      () => friend.client.startPairing(),
      () => friend.client.createToken({ name: "x", scopes: ["ask"] }),
      () =>
        friend.client.subscribePush({
          endpoint: "https://push.example.net/x",
          keys: { p256dh: "a", auth: "b" },
        }),
      () => friend.client.putBlob("0".repeat(64), new Uint8Array([1])),
    ]) {
      expect((await refused(call())).code).toBe("unauthorized");
    }
    expect((await friend.send(`${PAGE}/api/projects/default/icon`)).status).toBe(401);
    expect((await friend.send(`${PAGE}/api/backdrop/dark`)).status).toBe(401);

    // The live socket does not take it, so a guest hears nothing and is never "looking".
    const cookie = [...friend.jar].map(([name, c]) => `${name}=${c.value}`).join("; ");
    const socket = r.app.liveActor(
      new Request(`${PAGE}/api/live`, { headers: { Cookie: cookie, Origin: PAGE } }),
    );
    expect(socket).toBeInstanceOf(Response);
    expect((socket as Response).status).toBe(401);
  });

  test("two links in one browser: each tab's calls land on its own ask, in either order and after a reload", async () => {
    const r = rig();
    const first = await askWithPicture(r.person, "logo");
    const second = await askWithPicture(r.person, "icon");
    const third = await askWithPicture(r.person, "mark");
    const a = await r.person.shareAsk({ id: first.id, label: "Sam" });
    const b = await r.person.shareAsk({ id: second.id, label: "Sam" });
    const friend = browser(r.app);
    const tabA = (await friend.client.openShare(secretOf(a.url))).share;
    const tabB = (await friend.client.openShare(secretOf(b.url))).share;
    await friend.client.giveOpinion({ share: tabA, text: "For the logo" });
    await friend.client.giveOpinion({ share: tabB, text: "For the icon" });
    await friend.client.giveOpinion({ share: tabA, text: "For the logo, changed" });
    // A reload of each tab asks by the link in its address.
    expect((await friend.client.sharedAsk({ share: tabA })).askId).toBe(first.id);
    expect((await friend.client.sharedAsk({ share: tabB })).askId).toBe(second.id);
    const textOf = async (id: number) =>
      (await r.person.getAsk({ id })).ask.opinions?.map((each) => each.text);
    expect(await textOf(first.id)).toEqual(["For the logo, changed"]);
    expect(await textOf(second.id)).toEqual(["For the icon"]);
    // Both asks' files, and no other; a call naming no link, or one it does not hold, is refused.
    expect((await friend.send(`${PAGE}/api/files/${first.id}/0`)).status).toBe(200);
    expect((await friend.send(`${PAGE}/api/files/${second.id}/0`)).status).toBe(200);
    expect((await friend.send(`${PAGE}/api/files/${third.id}/0`)).status).toBe(401);
    expect((await refused(friend.client.sharedAsk())).code).toBe("unauthorized");
    const other = await r.person.shareAsk({ id: third.id, label: "Kim" });
    for (const call of [
      () => friend.client.giveOpinion({ share: other.share.id, text: "x" }),
      () => friend.client.takeBackOpinion({ share: other.share.id }),
    ]) {
      expect((await refused(call())).code).toBe("unauthorized");
    }
    expect(await textOf(third.id)).toBeUndefined();
    // Ending one link leaves the other tab working, and says why in the ended one.
    await r.person.revokeShare({ id: tabA });
    expect((await refused(friend.client.sharedAsk({ share: tabA }))).message).toContain("turned");
    expect((await friend.client.takeBackOpinion({ share: tabB })).opinion).toBeUndefined();
  });

  test("a browser holding many links' cookies still uses its newest link, its calls and its files", async () => {
    const r = rig();
    const friend = browser(r.app);
    let share = 0;
    let ask = 0;
    for (let i = 0; i < 25; i++) {
      ask = (await askWithPicture(r.person, `thing ${i}`, `lane-${i}`)).id;
      const made = await r.person.shareAsk({ id: ask, label: "Sam" });
      share = (await friend.client.openShare(secretOf(made.url))).share;
    }
    expect(friend.jar.size).toBe(25);
    expect((await friend.client.sharedAsk({ share })).askId).toBe(ask);
    expect((await friend.client.giveOpinion({ share, text: "Newest" })).opinion?.text).toBe(
      "Newest",
    );
    expect((await friend.send(`${PAGE}/api/files/${ask}/0`)).status).toBe(200);
  });

  test("a made-up guest cookie is refused before the body is read", async () => {
    const r = rig();
    for (const cookie of [
      `${GUEST_COOKIE}_9=junk`,
      `${GUEST_COOKIE}_9=sbg_junk; ${GUEST_COOKIE}=x`,
    ]) {
      const response = await r.app.fetch(
        new Request(`${PAGE}/api/sharedAsk`, {
          method: "POST",
          headers: { Origin: PAGE, Cookie: cookie, "Content-Type": "application/json" },
          body: "{not json",
        }),
      );
      expect(response.status).toBe(401);
    }
  });

  test("a link still opens after the person answers: the files, the question and a view", async () => {
    const r = rig();
    const ask = await askWithPicture(r.person, "logo");
    const made = await r.person.shareAsk({ id: ask.id, label: "Sam" });
    await r.person.answer({ id: ask.id, verdict: { kind: "choice", choice: 0 } });
    const friend = browser(r.app);
    const view = await friend.client.openShare(secretOf(made.url));
    expect(view).toMatchObject({ question: "Which logo?", since: "answered" });
    expect((await friend.send(`${PAGE}/api/files/${ask.id}/0`)).status).toBe(200);
    await friend.client.giveOpinion({ share: view.share, choice: 1, text: "Late" });
    const after = (await r.person.getAsk({ id: ask.id })).ask;
    expect(after.opinions?.[0]?.text).toBe("Late");
    expect(after.verdict?.answer).toEqual({ kind: "choice", choice: 0 });
  });

  test("a link opened before the upgrade keeps its bare cookie working", async () => {
    const r = rig();
    const ask = await askWithPicture(r.person, "logo");
    const made = await r.person.shareAsk({ id: ask.id, label: "Sam" });
    const opened = r.core.openShare(secretOf(made.url));
    if ("error" in opened) throw opened.error;
    const friend = browser(r.app);
    friend.jar.set(GUEST_COOKIE, { value: opened.secret, path: "/api" });
    expect((await friend.client.sharedAsk()).askId).toBe(ask.id);
    expect(
      (await friend.client.giveOpinion({ share: made.share.id, text: "Still" })).opinion,
    ).toMatchObject({ text: "Still" });
    expect((await friend.send(`${PAGE}/api/files/${ask.id}/0`)).status).toBe(200);
    // Beside a newer link's cookie, its end is still told in its own words.
    const next = await askWithPicture(r.person, "icon");
    await friend.client.openShare(
      secretOf((await r.person.shareAsk({ id: next.id, label: "Sam" })).url),
    );
    await r.person.revokeShare({ id: made.share.id });
    expect((await refused(friend.client.sharedAsk({ share: made.share.id }))).message).toContain(
      "turned it off",
    );
  });

  test("a revoked link stops at once, and the friend is told plainly with none of the ask", async () => {
    const r = rig();
    const ask = await askWithPicture(r.person, "logo");
    const made = await r.person.shareAsk({ id: ask.id, label: "Sam" });
    const friend = browser(r.app);
    await friend.client.openShare(secretOf(made.url));
    await r.person.revokeShare({ id: made.share.id });
    const error = await refused(friend.client.sharedAsk());
    expect(error.code).toBe("unauthorized");
    expect(error.message).toBe("The person who sent this link turned it off.");
    expect((await friend.send(`${PAGE}/api/files/${ask.id}/0`)).status).toBe(401);
    expect((await refused(browser(r.app).client.openShare(secretOf(made.url)))).code).toBe(
      "unauthorized",
    );
  });

  test("the person testing their own link keeps their session; the guest cookie sits beside it", async () => {
    const r = rig();
    const ask = await askWithPicture(r.person, "logo");
    const made = await r.person.shareAsk({ id: ask.id, label: "Me" });
    const own = browser(r.app);
    await own.client.signIn(PERSON_TOKEN);
    const session = own.jar.get(SESSION_COOKIE)!.value;
    await own.client.openShare(secretOf(made.url));
    expect(own.jar.get(SESSION_COOKIE)!.value).toBe(session);
    expect((await own.client.queue()).snoozed).toBe(0);
    expect((await own.client.sharedAsk()).label).toBe("Me");
  });

  test("open mode refuses to share, saying why and what works", async () => {
    const r = rig(true);
    const ask = await askWithPicture(r.person, "logo");
    const error = await refused(r.person.shareAsk({ id: ask.id, label: "Sam" }));
    expect(error.code).toBe("invalid");
    expect(error.message).toContain("open mode");
    expect(error.hint).toContain("--remote");
    expect((await refused(r.person.openShare("x".repeat(32)))).message).toContain("open mode");
  });
});
