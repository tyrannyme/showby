// Signing in devices over the real core: pasted tokens, sessions, links and
// short codes, and passkeys, with the checks a stranger would try.
import { describe, expect, test } from "bun:test";
import { createCore } from "@showby/core";
import {
  createClient,
  type Me,
  type ShowbyClient,
  SESSION_COOKIE,
  ShowbyError,
} from "@showby/protocol";
import { MAX_JSON_BYTES, createApp } from "../src/app.ts";
import type { AppDeps } from "../src/contract.ts";
import { fromBase64url, toBase64url } from "../src/webauthn.ts";
import { type Algorithm, softAuthenticator } from "./authenticator.ts";
import { appFetch, memoryBlobs, PERSON_TOKEN, sha256Hex } from "./fake.ts";
import { memorySql } from "./sqlite.ts";

const PAGE = "https://showby.example";
const PHONE =
  "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";

type Sql = ReturnType<typeof memorySql>;

function rig(overrides: Partial<AppDeps> = {}, shared?: { sql: Sql; clock: { at: number } }) {
  const sql = shared?.sql ?? memorySql();
  const clock = shared?.clock ?? { at: Date.parse("2026-11-28T09:00:00.000Z") };
  const now = () => new Date(clock.at);
  const core = createCore({ sql, now });
  core.migrate();
  const app = createApp({
    core,
    blobs: memoryBlobs().blobs,
    host: "cloudflare",
    version: "test",
    open: false,
    personToken: PERSON_TOKEN,
    now,
    ...overrides,
  });
  /** The terminal: a bearer token, as the command line sends it. */
  const person = createClient({ baseUrl: PAGE, token: PERSON_TOKEN, fetch: appFetch(app) });
  return {
    app,
    core,
    sql,
    clock,
    person,
    advance(seconds: number) {
      clock.at += seconds * 1000;
    },
    browser: (options: { cookie?: string; origin?: string; agent?: string } = {}) =>
      browser(app, options),
    count: (table: string) => sql.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n,
  };
}

/** A browser on the page: it keeps its cookie and sends Origin, as a real one does. */
function browser(
  app: { fetch(request: Request): Promise<Response> },
  options: { cookie?: string; origin?: string; agent?: string } = {},
) {
  let cookie = options.cookie ?? null;
  const origin = options.origin ?? PAGE;
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input as string, init);
    request.headers.set("Origin", origin);
    if (options.agent) request.headers.set("User-Agent", options.agent);
    if (cookie) request.headers.set("Cookie", `${SESSION_COOKIE}=${cookie}`);
    const response = await app.fetch(request);
    const set = response.headers.get("set-cookie");
    if (set) {
      const value = decodeURIComponent(set.split(";")[0]!.slice(SESSION_COOKIE.length + 1));
      cookie = value || null;
    }
    return response;
  }) as typeof fetch;
  const client = createClient({ baseUrl: origin, fetch: send });
  return { client, cookie: () => cookie, send };
}

async function refused(promise: Promise<unknown>): Promise<ShowbyError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof ShowbyError)) throw new Error(`expected a refusal, got ${String(error)}`);
  return error;
}

function secretOf(url: string): string {
  return url.slice(url.indexOf("#") + 1);
}

describe("pasting a token", () => {
  test("a pasted token, a token made with createToken, or an old token cookie signs a browser in with a session whose secret is in the cookie; a bearer token never becomes one", async () => {
    {
      // pasting a token makes a session, and the cookie holds its secret, never the token
      const r = rig();
      const phone = r.browser({ agent: PHONE });
      const me = await phone.client.signIn(PERSON_TOKEN);
      expect(me.scopes).toEqual(["ask", "review", "answer", "watch", "admin"]);
      expect(me.session?.label).toBe("Chrome on Android");
      expect(phone.cookie()).toStartWith("sbs_");
      expect(phone.cookie()).not.toContain(PERSON_TOKEN);
      expect((await phone.client.me()).session?.id).toBe(me.session!.id);
      const { sessions } = await r.person.listSessions();
      expect(sessions).toMatchObject([{ label: "Chrome on Android", via: "token" }]);
    }
    {
      // a bearer token keeps working and never becomes a session
      const r = rig();
      const me = await r.person.me();
      expect(me.session).toBeUndefined();
      await r.person.queue();
      expect((await r.person.listSessions()).sessions).toEqual([]);
    }
    {
      // a token made with createToken signs in with its own scopes and lane
      const r = rig();
      const { secret } = await r.person.createToken({
        name: "agent",
        scopes: ["ask"],
        lane: "repo/*",
      });
      const page = r.browser();
      const me = await page.client.signIn(secret, "Laptop");
      expect(me).toMatchObject({ scopes: ["ask"], lane: "repo/*", session: { label: "Laptop" } });
    }
    {
      // an old cookie that holds a token works once, and is replaced by a session
      const r = rig();
      const old = r.browser({ cookie: PERSON_TOKEN });
      const me = await old.client.me();
      expect(me.scopes).toContain("admin");
      expect(me.session).toBeDefined();
      expect(old.cookie()).toStartWith("sbs_");
      expect((await old.client.me()).session?.id).toBe(me.session!.id);
      expect((await r.person.listSessions()).sessions).toHaveLength(1);
    }
    {
      // the same old token cookie within a minute gets the same session, not another
      const r = rig();
      const { secret } = await r.person.createToken({ name: "old", scopes: ["review"] });
      const cookies = new Set<string>();
      for (let i = 0; i < 5; i++) {
        const old = r.browser({ cookie: secret });
        await old.client.me();
        cookies.add(old.cookie()!);
      }
      expect(cookies.size).toBe(1);
      expect(r.count("sessions")).toBe(1);
      r.advance(61);
      const later = r.browser({ cookie: secret });
      await later.client.me();
      expect(r.count("sessions")).toBe(2);
    }
    {
      // an old token cookie that cannot be exchanged at a limit is signed out, not a conflict
      const r = rig();
      const { secret } = await r.person.createToken({ name: "old", scopes: ["review"] });
      for (let i = 0; i < 20; i++) await r.browser().client.signIn(secret);
      const response = await r.app.fetch(
        new Request(`${PAGE}/api/me`, {
          method: "POST",
          headers: { Origin: PAGE, Cookie: `${SESSION_COOKIE}=${secret}` },
        }),
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    }
  });

  test("a session ends when it is unused for 90 days, signed out, or its token or person token is replaced", async () => {
    {
      // a session unused for 90 days no longer works; one in use keeps going
      const r = rig();
      const used = r.browser();
      const idle = r.browser();
      await used.client.signIn(PERSON_TOKEN);
      await idle.client.signIn(PERSON_TOKEN);
      for (let day = 0; day < 4; day++) {
        r.advance(30 * 24 * 60 * 60);
        await used.client.me();
      }
      expect((await used.client.me()).scopes).toContain("answer");
      expect((await refused(idle.client.me())).code).toBe("unauthorized");
    }
    {
      // signing out ends the session, not just the cookie
      const r = rig();
      const page = r.browser();
      await page.client.signIn(PERSON_TOKEN);
      const secret = page.cookie()!;
      await page.client.signOut();
      expect(page.cookie()).toBeNull();
      const replay = r.browser({ cookie: secret });
      expect((await refused(replay.client.me())).code).toBe("unauthorized");
    }
    {
      // revoking a token ends the sessions made from it, and what they paired
      const r = rig();
      const { token, secret } = await r.person.createToken({ name: "tablet", scopes: ["answer"] });
      const tablet = r.browser();
      await tablet.client.signIn(secret);
      const { url } = await tablet.client.startPairing();
      const second = r.browser();
      await second.client.pair({ secret: secretOf(url) });
      const { url: unused } = await tablet.client.startPairing();
      await r.person.revokeToken({ id: token.id });
      expect((await refused(tablet.client.me())).code).toBe("unauthorized");
      expect((await refused(second.client.me())).code).toBe("unauthorized");
      expect((await refused(r.browser().client.pair({ secret: secretOf(unused) }))).code).toBe(
        "unauthorized",
      );
    }
    {
      // a new person token ends everything made from the old one, tokens included
      const shared = { sql: memorySql(), clock: { at: Date.parse("2026-11-28T09:00:00.000Z") } };
      const before = rig({}, shared);
      const page = before.browser();
      await page.client.signIn(PERSON_TOKEN);
      const { secret } = await before.person.createToken({ name: "agent", scopes: ["answer"] });
      const agentPage = before.browser();
      await agentPage.client.signIn(secret);
      const after = rig({ personToken: "another-person-secret-0123456789" }, shared);
      const stale = browser(after.app, { cookie: page.cookie()! });
      expect((await refused(stale.client.me())).code).toBe("unauthorized");
      // A token the old person token made is part of what it made.
      const agent = browser(after.app, { cookie: agentPage.cookie()! });
      expect((await refused(agent.client.me())).code).toBe("unauthorized");
      const token = createClient({ baseUrl: PAGE, token: secret, fetch: appFetch(after.app) });
      expect((await refused(token.me())).code).toBe("unauthorized");
    }
  });
});

describe("signed-in devices", () => {
  test("devices are listed by name; an admin signs any out, any other device sees, renames and ends only its own, and an ask-only one renames nothing", async () => {
    {
      // each device is listed by name and can be signed out from another
      const r = rig();
      const laptop = r.browser({
        agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) Firefox/140.0",
      });
      const phone = r.browser({ agent: PHONE });
      await laptop.client.signIn(PERSON_TOKEN);
      await phone.client.signIn(PERSON_TOKEN);
      const { sessions } = await laptop.client.listSessions();
      expect(sessions.map((each) => [each.label, each.current ?? false])).toEqual([
        ["Firefox on Mac", true],
        ["Chrome on Android", false],
      ]);
      expect(await laptop.client.revokeSession({ id: sessions[1]!.id })).toMatchObject({
        revoked: true,
        ended: 0,
      });
      expect((await refused(phone.client.me())).code).toBe("unauthorized");
      expect((await laptop.client.listSessions()).sessions).toHaveLength(1);
    }
    {
      // a device without admin may see and end only its own session, and rename itself
      const r = rig();
      const { secret } = await r.person.createToken({ name: "reviewer", scopes: ["review"] });
      const mine = r.browser();
      const other = r.browser();
      const me = await mine.client.signIn(secret);
      const theirs = await other.client.signIn(PERSON_TOKEN);
      expect((await refused(mine.client.listSessions())).code).toBe("forbidden");
      expect((await refused(mine.client.revokeSession({ id: theirs.session!.id }))).code).toBe(
        "forbidden",
      );
      expect(
        (await refused(mine.client.renameSession({ id: theirs.session!.id, label: "x" }))).code,
      ).toBe("forbidden");
      expect((await mine.client.renameSession({ label: "Reading glasses" })).label).toBe(
        "Reading glasses",
      );
      expect((await mine.client.me()).session).toEqual({
        id: me.session!.id,
        label: "Reading glasses",
      });
      expect(await mine.client.revokeSession({ id: me.session!.id })).toMatchObject({
        revoked: true,
        ended: 0,
      });
      expect((await refused(mine.client.me())).code).toBe("unauthorized");
    }
    {
      // an ask-only session may not rename itself
      const r = rig();
      const { secret } = await r.person.createToken({ name: "agent", scopes: ["ask"] });
      const page = r.browser();
      await page.client.signIn(secret);
      expect((await refused(page.client.renameSession({ label: "Mine" }))).code).toBe("forbidden");
    }
  });
});

describe("sign-in links and short codes", () => {
  test("a link or a code from the terminal or a signed-in page signs a new device in, and the event records it without a secret", async () => {
    {
      // the terminal makes a link and a code; a new device opens the link and is signed in
      const r = rig();
      const pairing = await r.person.startPairing({ label: "Phone" });
      expect(pairing.url).toMatch(/^https:\/\/showby\.example\/pair#[A-Za-z0-9_-]{32}$/);
      expect(pairing.code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
      expect(Date.parse(pairing.expiresAt) - r.clock.at).toBe(10 * 60 * 1000);
      const phone = r.browser({ agent: PHONE });
      const me = await phone.client.pair({ secret: secretOf(pairing.url) });
      // Admin is left out unless asked for.
      expect(me.scopes).toEqual(["review", "answer", "watch"]);
      expect(me.session?.label).toBe("Phone");
      expect(phone.cookie()).toStartWith("sbs_");
      expect((await r.person.listSessions()).sessions[0]).toMatchObject({ via: "pairing" });
    }
    {
      // a device signed in on the page makes a code, and another types it
      const r = rig();
      const laptop = r.browser();
      await laptop.client.signIn(PERSON_TOKEN);
      const { code, url } = await laptop.client.startPairing({ scopes: ["answer"] });
      expect(url).toStartWith(`${PAGE}/pair#`);
      const phone = r.browser({ agent: PHONE });
      const typed = code.toLowerCase().replace("-", " ");
      const me = await phone.client.pair({ code: typed, label: "My phone" });
      expect(me).toMatchObject({ scopes: ["answer"], session: { label: "My phone" } });
    }
    {
      // the event records the pairing, with its label and scopes and no secret
      const r = rig();
      const pairing = await r.person.startPairing();
      await r.browser().client.pair({ code: pairing.code });
      const { events } = await r.person.events();
      const paired = events.find((event) => event.type === "device.paired");
      expect(paired?.data).toMatchObject({
        label: "A browser",
        scopes: ["review", "answer", "watch"],
      });
      const text = JSON.stringify(events);
      expect(text).not.toContain(secretOf(pairing.url));
      expect(text).not.toContain(pairing.code.replace("-", ""));
      expect(text).not.toContain(pairing.code);
    }
  });

  test("a pairing works once, by link or code, for 10 minutes, and a new one from the same caller replaces it", async () => {
    {
      // a link works once, and using it spends the code too
      const r = rig();
      const pairing = await r.person.startPairing();
      await r.browser().client.pair({ secret: secretOf(pairing.url) });
      const again = await refused(r.browser().client.pair({ secret: secretOf(pairing.url) }));
      const code = await refused(r.browser().client.pair({ code: pairing.code }));
      expect(again.code).toBe("unauthorized");
      expect(code.message).toBe(again.message);
    }
    {
      // a code works once, and using it spends the link too
      const r = rig();
      const pairing = await r.person.startPairing();
      await r.browser().client.pair({ code: pairing.code });
      expect((await refused(r.browser().client.pair({ code: pairing.code }))).code).toBe(
        "unauthorized",
      );
      expect((await refused(r.browser().client.pair({ secret: secretOf(pairing.url) }))).code).toBe(
        "unauthorized",
      );
    }
    {
      // a link and a code last 10 minutes
      const r = rig();
      const pairing = await r.person.startPairing();
      r.advance(10 * 60 + 1);
      expect((await refused(r.browser().client.pair({ code: pairing.code }))).code).toBe(
        "unauthorized",
      );
      expect((await refused(r.browser().client.pair({ secret: secretOf(pairing.url) }))).code).toBe(
        "unauthorized",
      );
      const fresh = await r.person.startPairing();
      r.advance(9 * 60);
      expect((await r.browser().client.pair({ code: fresh.code })).scopes).toContain("answer");
    }
    {
      // a new pairing from the same caller replaces its unused one
      const r = rig();
      const first = await r.person.startPairing();
      const second = await r.person.startPairing();
      expect((await refused(r.browser().client.pair({ secret: secretOf(first.url) }))).code).toBe(
        "unauthorized",
      );
      expect((await r.browser().client.pair({ secret: secretOf(second.url) })).scopes).toContain(
        "watch",
      );
      expect(r.count("pairings")).toBe(0);
    }
  });

  test("wrong codes are answered alike, and 8 of them in ten minutes void every outstanding code but no link", async () => {
    {
      // a wrong, an expired, a spent and a voided code are answered alike
      const r = rig();
      const answers: string[] = [];
      const answer = async (code: string) => {
        const response = await r.browser().send(`${PAGE}/api/pair`, {
          method: "POST",
          body: JSON.stringify({ code }),
        });
        answers.push(`${response.status} ${await response.text()}`);
      };
      await answer("ZZZZ-ZZZZ");
      const spent = await r.person.startPairing();
      await r.browser().client.pair({ code: spent.code });
      await answer(spent.code);
      const expired = await r.person.startPairing({ label: "a" });
      r.advance(11 * 60);
      await answer(expired.code);
      expect(new Set(answers).size).toBe(1);
      expect(answers[0]).toStartWith("401 ");
      expect(answers[0]).toContain("did not work");
    }
    {
      // after 8 wrong codes from anyone, every outstanding code is void, but links still work
      const r = rig();
      const laptop = r.browser();
      await laptop.client.signIn(PERSON_TOKEN);
      const first = await r.person.startPairing();
      const second = await laptop.client.startPairing();
      for (let i = 0; i < 8; i++) {
        await refused(r.browser().client.pair({ code: `WRNG-${"23456789"[i]}AAA` }));
      }
      expect((await refused(r.browser().client.pair({ code: first.code }))).code).toBe(
        "unauthorized",
      );
      expect((await refused(r.browser().client.pair({ code: second.code }))).code).toBe(
        "unauthorized",
      );
      expect((await r.browser().client.pair({ secret: secretOf(first.url) })).scopes).toContain(
        "answer",
      );
      // The count starts again, so a new code works.
      const third = await r.person.startPairing();
      expect((await r.browser().client.pair({ code: third.code })).scopes).toContain("answer");
      // Only the two voided codes tried since count now.
      expect(r.count("pairing_failures")).toBe(2);
    }
    {
      // 7 wrong codes leave a code working, and old failures stop counting
      const r = rig();
      await r.person.startPairing();
      for (let i = 0; i < 7; i++) await refused(r.browser().client.pair({ code: "AAAA-AAAA" }));
      r.advance(9 * 60);
      const later = await r.person.startPairing();
      r.advance(2 * 60);
      // The first seven are now over ten minutes old.
      await refused(r.browser().client.pair({ code: "AAAA-AAAA" }));
      expect((await r.browser().client.pair({ code: later.code })).scopes).toContain("answer");
    }
  });

  test("a pairing grants only the scopes, lane and project its maker holds", async () => {
    {
      // a pairing grants only scopes the caller holds, and passes a lane on
      const r = rig();
      const { secret } = await r.person.createToken({
        name: "agent",
        scopes: ["ask", "answer"],
        lane: "repo/*",
      });
      const agent = createClient({ baseUrl: PAGE, token: secret, fetch: appFetch(r.app) });
      expect((await refused(agent.startPairing({ scopes: ["admin"] }))).code).toBe("forbidden");
      const pairing = await agent.startPairing({ scopes: ["ask", "answer"] });
      const me = await r.browser().client.pair({ secret: secretOf(pairing.url) });
      expect(me).toMatchObject({ scopes: ["ask", "answer"], lane: "repo/*" });
      const askOnly = await r.person.createToken({ name: "a", scopes: ["ask"] });
      const narrow = createClient({ baseUrl: PAGE, token: askOnly.secret, fetch: appFetch(r.app) });
      expect((await refused(narrow.startPairing())).code).toBe("forbidden");
    }
    {
      // a paired device cannot pair another with more than it holds
      const r = rig();
      const pairing = await r.person.startPairing({ scopes: ["answer"] });
      const phone = r.browser();
      await phone.client.pair({ secret: secretOf(pairing.url) });
      expect((await refused(phone.client.startPairing({ scopes: ["admin"] }))).code).toBe(
        "forbidden",
      );
      const next = await phone.client.startPairing();
      expect((await r.browser().client.pair({ code: next.code })).scopes).toEqual(["answer"]);
    }
    {
      // a pairing passes the project limit on, from a session or a bearer token
      const r = rig();
      const { secret } = await r.person.createToken({
        name: "game reviewer",
        scopes: ["ask", "answer"],
        project: "game*",
      });
      const terminal = createClient({ baseUrl: PAGE, token: secret, fetch: appFetch(r.app) });
      const fromToken = await terminal.startPairing({ scopes: ["ask", "answer"] });
      const first = r.browser();
      expect(await first.client.pair({ secret: secretOf(fromToken.url) })).toMatchObject({
        project: "game*",
      });
      const fromSession = await first.client.startPairing({ scopes: ["ask"] });
      const second = r.browser();
      const me = await second.client.pair({ code: fromSession.code });
      expect(me).toMatchObject({ scopes: ["ask"], project: "game*" });
      expect((await refused(second.client.inbox({ project: "other", lane: "main" }))).code).toBe(
        "forbidden",
      );
      const { events } = await r.person.events();
      expect(events.filter((event) => event.type === "device.paired")).toHaveLength(2);
    }
  });

  test("links and passkeys name SHOWBY_ORIGIN when set, else the Host reached, never X-Forwarded-Host", async () => {
    {
      // the link names the Host the terminal reached, and never trusts X-Forwarded-Host
      const r = rig();
      const response = await r.app.fetch(
        new Request("http://127.0.0.1:4747/api/startPairing", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${PERSON_TOKEN}`,
            "X-Forwarded-Proto": "https",
            "X-Forwarded-Host": "evil.example",
          },
        }),
      );
      expect(((await response.json()) as { url: string }).url).toStartWith(
        "https://127.0.0.1:4747/pair#",
      );
      const direct = createClient({
        baseUrl: "http://127.0.0.1:4747",
        token: PERSON_TOKEN,
        fetch: appFetch(r.app),
      });
      expect((await direct.startPairing()).url).toStartWith("http://127.0.0.1:4747/pair#");
    }
    {
      // with SHOWBY_ORIGIN set, links name it whatever the request's headers say
      const r = rig({ publicOrigin: "https://showby.example/" });
      const direct = createClient({
        baseUrl: "http://127.0.0.1:4747",
        token: PERSON_TOKEN,
        fetch: appFetch(r.app),
      });
      expect((await direct.startPairing()).url).toStartWith("https://showby.example/pair#");
      const options = await r.app.fetch(
        new Request("http://127.0.0.1:4747/api/passkey/options", {
          method: "POST",
          headers: { Host: "evil.example" },
        }),
      );
      expect(((await options.json()) as { rpId: string }).rpId).toBe("showby.example");
    }
  });
});

async function signedInPerson(r: ReturnType<typeof rig>) {
  const page = r.browser();
  await page.client.signIn(PERSON_TOKEN);
  return page;
}

async function register(page: { client: ShowbyClient }, algorithm: Algorithm) {
  const key = await softAuthenticator(algorithm);
  const options = await page.client.passkeyRegisterOptions();
  const passkey = await page.client.passkeyRegister({
    ...(await key.register(options, PAGE)),
    label: `key ${algorithm}`,
  });
  return { key, passkey };
}

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
  0, 0, 0, 1, 8, 6, 0, 0, 0,
]);

/** An open ask and an answered one (with its letter) in project "other". */
async function otherProject(r: ReturnType<typeof rig>) {
  const sha = await sha256Hex(PNG);
  await r.person.putBlob(sha, PNG);
  const files = [{ name: "dot.png", blob: sha }];
  const answered = await r.person.ask({ project: "other", lane: "main", question: "A?", files });
  await r.person.answer({ id: answered.ask.id, verdict: { kind: "text", text: "Yes" } });
  const open = await r.person.ask({
    project: "other",
    lane: "side",
    question: "B?",
    files,
    again: true,
  });
  const { letters } = await r.person.inbox({ project: "other", lane: "main" });
  return { sha, open: open.ask.id, answered: answered.ask.id, letter: letters[0]!.id };
}

describe("passkeys", () => {
  for (const [name, algorithm] of [
    ["ES256", -7],
    ["RS256", -257],
    ["Ed25519", -8],
  ] as const) {
    test(`a ${name} passkey is added, then signs a new browser in with no secret typed`, async () => {
      const r = rig();
      const page = await signedInPerson(r);
      const { key, passkey } = await register(page, algorithm);
      expect(passkey).toMatchObject({
        label: `key ${algorithm}`,
        scopes: ["ask", "review", "answer", "watch", "admin"],
      });
      const fresh = r.browser({ agent: PHONE });
      const options = await fresh.client.passkeyOptions();
      expect(options).toMatchObject({
        rpId: "showby.example",
        userVerification: "required",
        allowCredentials: [],
      });
      const me = await fresh.client.passkeySignIn(await key.sign(options, PAGE));
      expect(me.scopes).toContain("admin");
      expect(me.session?.label).toBe("Chrome on Android");
      expect(fresh.cookie()).toStartWith("sbs_");
      // A second sign-in, with a higher counter, works too.
      const again = r.browser();
      await again.client.passkeySignIn(await key.sign(await again.client.passkeyOptions(), PAGE));
      const { sessions } = await r.person.listSessions();
      expect(sessions.filter((each) => each.via === "passkey")).toHaveLength(2);
      expect((await r.person.listPasskeys()).passkeys[0]!.lastUsedAt).toBeDefined();
    });
  }

  test("adding a passkey needs a person-level caller, asks for a discoverable verified credential, and grants only its maker's scopes and project", async () => {
    {
      // the creation options ask for a discoverable, verified credential and exclude the ones stored
      const r = rig();
      const page = await signedInPerson(r);
      const { key } = await register(page, -7);
      const options = await page.client.passkeyRegisterOptions();
      expect(options).toMatchObject({
        rp: { id: "showby.example", name: "Showby" },
        attestation: "none",
        authenticatorSelection: {
          residentKey: "required",
          requireResidentKey: true,
          userVerification: "required",
        },
        excludeCredentials: [
          { type: "public-key", id: key.credentialId, transports: ["internal"] },
        ],
      });
      expect(options.pubKeyCredParams.map((each) => each.alg)).toEqual([-8, -7, -257]);
      expect(options.user.id).toBe((await page.client.passkeyRegisterOptions()).user.id);
    }
    {
      // adding a passkey needs a person-level caller, and grants only its scopes
      const r = rig();
      const agent = await r.person.createToken({ name: "agent", scopes: ["ask", "watch"] });
      const agentPage = r.browser();
      await agentPage.client.signIn(agent.secret);
      expect((await refused(agentPage.client.passkeyRegisterOptions())).code).toBe("forbidden");
      const reviewer = await r.person.createToken({ name: "reviewer", scopes: ["review"] });
      const page = r.browser();
      await page.client.signIn(reviewer.secret);
      const { key, passkey } = await register(page, -7);
      expect(passkey.scopes).toEqual(["review"]);
      const fresh = r.browser();
      const me = await fresh.client.passkeySignIn(
        await key.sign(await fresh.client.passkeyOptions(), PAGE),
      );
      expect(me.scopes).toEqual(["review"]);
      // Revoking the token the passkey came from removes it.
      await r.person.revokeToken({ id: reviewer.token.id });
      expect((await r.person.listPasskeys()).passkeys).toEqual([]);
      expect((await refused(fresh.client.me())).code).toBe("unauthorized");
    }
    {
      // a passkey added by a project-limited session grants no more
      const r = rig();
      await otherProject(r);
      const { secret } = await r.person.createToken({
        name: "game person",
        scopes: ["ask", "review"],
        project: "game",
      });
      const page = r.browser();
      await page.client.signIn(secret);
      const { key, passkey } = await register(page, -7);
      expect(passkey).toMatchObject({ scopes: ["ask", "review"], project: "game" });
      expect((await r.person.listPasskeys()).passkeys[0]!.project).toBe("game");
      const fresh = r.browser();
      const me = await fresh.client.passkeySignIn(
        await key.sign(await fresh.client.passkeyOptions(), PAGE),
      );
      expect(me).toMatchObject({ scopes: ["ask", "review"], project: "game" });
      expect((await refused(fresh.client.inbox({ project: "other", lane: "main" }))).code).toBe(
        "forbidden",
      );
    }
  });

  test("registering refuses a wrong origin, rp hash, flag, challenge or credential id", async () => {
    const r = rig();
    const page = await signedInPerson(r);
    const key = await softAuthenticator(-7);
    const tries = [
      { origin: "https://evil.example" },
      { rpId: "evil.example" },
      { flags: 0x41 },
      { type: "webauthn.get" },
      { challenge: "bm90LWlzc3VlZA" },
      { innerCredentialId: new Uint8Array(16) },
    ];
    for (const tamper of tries) {
      const options = await page.client.passkeyRegisterOptions();
      const error = await refused(
        page.client.passkeyRegister(await key.register(options, PAGE, tamper)),
      );
      expect([error.code, JSON.stringify(tamper)]).toEqual(["invalid", JSON.stringify(tamper)]);
    }
    // A challenge is used once.
    const options = await page.client.passkeyRegisterOptions();
    const made = await key.register(options, PAGE);
    await page.client.passkeyRegister(made);
    expect((await refused(page.client.passkeyRegister(made))).code).toBe("invalid");
    // Another session cannot use this one's challenge.
    const other = await signedInPerson(r);
    const theirs = await page.client.passkeyRegisterOptions();
    const second = await softAuthenticator(-7);
    expect(
      (await refused(other.client.passkeyRegister(await second.register(theirs, PAGE)))).code,
    ).toBe("invalid");
  });

  test("signing in refuses every tampered assertion, and each failure reads the same", async () => {
    const r = rig();
    const page = await signedInPerson(r);
    const { key } = await register(page, -7);
    const stranger = await softAuthenticator(-7);
    const messages = new Set<string>();
    const attempt = async (
      make: (options: Awaited<ReturnType<ShowbyClient["passkeyOptions"]>>) => Promise<unknown>,
    ) => {
      const fresh = r.browser();
      const options = await fresh.client.passkeyOptions();
      const assertion = (await make(options)) as Parameters<ShowbyClient["passkeySignIn"]>[0];
      const error = await refused(fresh.client.passkeySignIn(assertion));
      expect(error.code).toBe("unauthorized");
      expect(fresh.cookie()).toBeNull();
      messages.add(error.message);
    };
    await attempt((o) => key.sign(o, PAGE, { origin: "https://evil.example" }));
    await attempt((o) => key.sign(o, PAGE, { rpId: "evil.example" }));
    await attempt((o) => key.sign(o, PAGE, { flags: 0x01 }));
    await attempt((o) => key.sign(o, PAGE, { flags: 0x04 }));
    await attempt((o) => key.sign(o, PAGE, { badSignature: true }));
    await attempt((o) => key.sign(o, PAGE, { type: "webauthn.create" }));
    await attempt((o) => stranger.sign(o, PAGE));
    await attempt(async (o) => ({
      ...(await key.sign(o, PAGE)),
      credentialId: stranger.credentialId,
    }));
    await attempt(async (o) => ({ ...(await key.sign(o, PAGE)), signature: "AAAA" }));
    expect(messages.size).toBe(1);
    // None of that spent the passkey: a real sign-in still works.
    const fresh = r.browser();
    await fresh.client.passkeySignIn(await key.sign(await fresh.client.passkeyOptions(), PAGE));
  });

  test("a challenge is spent by its first use, runs out after five minutes, and signs in only if this server made it for signing in", async () => {
    {
      // a challenge is spent by its first use, and runs out after five minutes
      const r = rig();
      const page = await signedInPerson(r);
      const { key } = await register(page, -7);
      const fresh = r.browser();
      const options = await fresh.client.passkeyOptions();
      const assertion = await key.sign(options, PAGE);
      await fresh.client.passkeySignIn(assertion);
      expect((await refused(r.browser().client.passkeySignIn(assertion))).code).toBe(
        "unauthorized",
      );
      const late = await fresh.client.passkeyOptions();
      r.advance(5 * 60 + 1);
      expect((await refused(fresh.client.passkeySignIn(await key.sign(late, PAGE)))).code).toBe(
        "unauthorized",
      );
    }
    {
      // a challenge this server did not make, or made for registering, does not sign in
      const r = rig();
      const page = await signedInPerson(r);
      const { key } = await register(page, -7);
      const forged = toBase64url(crypto.getRandomValues(new Uint8Array(56)));
      const options = await r.browser().client.passkeyOptions();
      const fresh = r.browser();
      const tryWith = async (challenge: string) =>
        refused(fresh.client.passkeySignIn(await key.sign({ ...options, challenge }, PAGE)));
      expect((await tryWith(forged)).code).toBe("unauthorized");
      const registering = (await page.client.passkeyRegisterOptions()).challenge;
      expect((await tryWith(registering)).code).toBe("unauthorized");
      // A tampered expiry breaks the signature.
      const bytes = fromBase64url(options.challenge);
      bytes[20]! ^= 0xff;
      expect((await tryWith(toBase64url(bytes))).code).toBe("unauthorized");
    }
  });

  test("a sign counter must go up, unless it stays at zero", async () => {
    {
      // a sign counter that goes backwards is refused
      const r = rig();
      const page = await signedInPerson(r);
      const { key } = await register(page, -7);
      key.setCounter(10);
      const fresh = r.browser();
      await fresh.client.passkeySignIn(await key.sign(await fresh.client.passkeyOptions(), PAGE));
      const cloned = r.browser();
      const options = await cloned.client.passkeyOptions();
      expect(
        (await refused(cloned.client.passkeySignIn(await key.sign(options, PAGE, { counter: 5 }))))
          .code,
      ).toBe("unauthorized");
      // The same counter again is refused as well; a higher one works.
      const same = await cloned.client.passkeyOptions();
      expect(
        (await refused(cloned.client.passkeySignIn(await key.sign(same, PAGE, { counter: 11 }))))
          .code,
      ).toBe("unauthorized");
      const higher = await cloned.client.passkeyOptions();
      await cloned.client.passkeySignIn(await key.sign(higher, PAGE, { counter: 12 }));
    }
    {
      // a passkey whose counter stays at zero keeps working
      const r = rig();
      const page = await signedInPerson(r);
      const { key } = await register(page, -8);
      for (let i = 0; i < 2; i++) {
        const fresh = r.browser();
        const options = await fresh.client.passkeyOptions();
        await fresh.client.passkeySignIn(await key.sign(options, PAGE, { counter: 0 }));
      }
    }
  });

  test("removing a passkey signs out the devices that used it and ends the passkeys added from them", async () => {
    {
      // removing a passkey signs out the devices that used it
      const r = rig();
      const page = await signedInPerson(r);
      const { key, passkey } = await register(page, -7);
      const fresh = r.browser();
      await fresh.client.passkeySignIn(await key.sign(await fresh.client.passkeyOptions(), PAGE));
      expect(await r.person.removePasskey({ id: passkey.id })).toMatchObject({
        removed: true,
        ended: 1,
      });
      expect((await refused(fresh.client.me())).code).toBe("unauthorized");
      const again = r.browser();
      const options = await again.client.passkeyOptions();
      expect((await refused(again.client.passkeySignIn(await key.sign(options, PAGE)))).code).toBe(
        "unauthorized",
      );
      expect((await page.client.me()).scopes).toContain("admin");
    }
    {
      // a passkey added from a passkey session ends when that first passkey is removed
      const r = rig();
      const person = await signedInPerson(r);
      const { key: a, passkey: first } = await register(person, -7);
      const sa = await passkeySession(r, a);
      const { key: b } = await register(sa, -8);
      const sb = await passkeySession(r, b);
      await r.person.removePasskey({ id: first.id });
      expect(await isSignedIn(sa)).toBe(false);
      expect(await isSignedIn(sb)).toBe(false);
      expect((await r.person.listPasskeys()).passkeys).toEqual([]);
      const fresh = r.browser();
      const options = await fresh.client.passkeyOptions();
      expect((await refused(fresh.client.passkeySignIn(await b.sign(options, PAGE)))).code).toBe(
        "unauthorized",
      );
      expect(await isSignedIn(person)).toBe(true);
    }
  });

  test("strangers' challenges and assertions write nothing and cannot make a real sign-in fail", async () => {
    {
      // an anonymous flood of challenges writes nothing and cannot make a real sign-in fail
      const r = rig();
      const page = await signedInPerson(r);
      const { key } = await register(page, -7);
      const fresh = r.browser();
      const mine = await fresh.client.passkeyOptions();
      const changes = () => r.sql.all<{ n: number }>("SELECT total_changes() AS n")[0]!.n;
      const before = changes();
      const spent = r.count("spent_challenges");
      for (let i = 0; i < 500; i++) {
        await r.app.fetch(new Request(`${PAGE}/api/passkey/options`, { method: "POST" }));
      }
      expect(changes()).toBe(before);
      await fresh.client.passkeySignIn(await key.sign(mine, PAGE));
      expect(r.count("spent_challenges")).toBe(spent + 1);
    }
    {
      // a stranger's assertions for credentials that do not exist write nothing
      const r = rig();
      const page = await signedInPerson(r);
      await register(page, -7);
      const stranger = await softAuthenticator(-7);
      const changes = () => r.sql.all<{ n: number }>("SELECT total_changes() AS n")[0]!.n;
      const before = changes();
      for (let i = 0; i < 20; i++) {
        const fresh = r.browser();
        const options = await fresh.client.passkeyOptions();
        await refused(fresh.client.passkeySignIn(await stranger.sign(options, PAGE)));
      }
      expect(changes()).toBe(before);
    }
  });

  test("a passkey works only at the exact origin it was added at, and at SHOWBY_ORIGIN when that is set", async () => {
    {
      // a passkey works only at the exact origin it was added at
      const r = rig();
      const page = await signedInPerson(r);
      const { key } = await register(page, -7);
      // A page at another port of the same host name, sent with a matching Host.
      const other = "https://showby.example:8443";
      const elsewhere = r.browser({ origin: other });
      const options = await elsewhere.client.passkeyOptions();
      expect(
        (await refused(elsewhere.client.passkeySignIn(await key.sign(options, other)))).code,
      ).toBe("unauthorized");
      // X-Forwarded-Host does not move the relying party either.
      const forwarded = await r.app.fetch(
        new Request(`${PAGE}/api/passkey/options`, {
          method: "POST",
          headers: { "X-Forwarded-Host": "evil.example" },
        }),
      );
      expect(((await forwarded.json()) as { rpId: string }).rpId).toBe("showby.example");
    }
    {
      // with SHOWBY_ORIGIN set, a passkey added at another origin does not sign in
      const shared = { sql: memorySql(), clock: { at: Date.parse("2026-11-28T09:00:00.000Z") } };
      const before = rig({}, shared);
      const page = await signedInPerson(before);
      const { key } = await register(page, -7);
      const after = rig({ publicOrigin: "https://showby.other.example" }, shared);
      const fresh = browser(after.app, { origin: "https://showby.other.example" });
      const options = await fresh.client.passkeyOptions();
      expect(
        (
          await refused(
            fresh.client.passkeySignIn(await key.sign(options, "https://showby.other.example")),
          )
        ).code,
      ).toBe("unauthorized");
    }
  });
});

describe("project limits carry over", () => {
  test("a session from a project-limited token is limited the same way, and cannot reach another project", async () => {
    const r = rig();
    const other = await otherProject(r);
    const { secret } = await r.person.createToken({
      name: "game agent",
      scopes: ["ask"],
      project: "game",
      lane: "main",
    });
    const page = r.browser();
    const me = await page.client.signIn(secret);
    expect(me).toMatchObject({ scopes: ["ask"], project: "game", lane: "main" });
    expect((await page.client.me()).project).toBe("game");
    expect((await r.person.listSessions()).sessions[0]).toMatchObject({
      project: "game",
      lane: "main",
    });
    // Another project's letters, asks and files are out of reach by every route.
    expect((await refused(page.client.inbox({ project: "other", lane: "main" }))).code).toBe(
      "forbidden",
    );
    expect(await page.client.ack({ ids: [other.letter] })).toEqual({ acked: 0 });
    expect((await refused(page.client.withdraw({ id: other.open }))).code).toBe("not_found");
    expect((await refused(page.client.getAsk({ id: other.answered }))).code).toBe("forbidden");
    expect((await refused(page.client.listAsks())).code).toBe("forbidden");
    expect((await refused(page.client.events())).code).toBe("forbidden");
    const file = await page.send(`${PAGE}/api/files/${other.answered}/0`);
    expect(file.status).toBe(403);
    expect(
      (
        await refused(
          page.client.ask({
            project: "other",
            lane: "main",
            question: "?",
            files: [{ name: "x.png", blob: other.sha }],
          }),
        )
      ).code,
    ).toBe("forbidden");
    // Inside its project it works.
    const mine = await page.client.ask({
      project: "game",
      lane: "main",
      question: "Mine?",
      files: [{ name: "x.png", blob: other.sha }],
    });
    expect(mine.ask.project).toBe("game");
    // The person still sees the letter it could not ack.
    expect((await r.person.inbox({ project: "other", lane: "main" })).letters).toHaveLength(1);
  });
});

const isSignedIn = async (page: { client: ShowbyClient }) =>
  page.client.me().then(
    () => true,
    () => false,
  );

async function passkeySession(
  r: ReturnType<typeof rig>,
  key: Awaited<ReturnType<typeof softAuthenticator>>,
) {
  const page = r.browser();
  await page.client.passkeySignIn(await key.sign(await page.client.passkeyOptions(), PAGE));
  return page;
}

describe("what ends with its maker", () => {
  test("revoking a token or a new person token ends a whole chain made from it", async () => {
    {
      // revoking a token ends a chain four levels deep: session, paired device, passkey, its session and its pairing
      const r = rig();
      const { token, secret } = await r.person.createToken({
        name: "t",
        scopes: ["answer", "admin"],
      });
      const t1 = r.browser();
      await t1.client.signIn(secret);
      const p1 = r.browser();
      await p1.client.pair({ code: (await t1.client.startPairing()).code });
      const { key } = await register(p1, -7);
      const sc = await passkeySession(r, key);
      const p2 = r.browser();
      await p2.client.pair({ code: (await sc.client.startPairing()).code });
      const unused = await sc.client.startPairing();
      const person = await signedInPerson(r);
      await r.person.revokeToken({ id: token.id });
      for (const page of [t1, p1, sc, p2]) expect(await isSignedIn(page)).toBe(false);
      expect((await r.person.listPasskeys()).passkeys).toEqual([]);
      expect((await refused(r.browser().client.pair({ code: unused.code }))).code).toBe(
        "unauthorized",
      );
      expect(await isSignedIn(person)).toBe(true);
    }
    {
      // a new person token ends a passkey chain made from the old one
      const shared = { sql: memorySql(), clock: { at: Date.parse("2026-11-28T09:00:00.000Z") } };
      const before = rig({}, shared);
      const root = await signedInPerson(before);
      const { key } = await register(root, -7);
      const viaKey = await passkeySession(before, key);
      const newToken = "another-person-secret-0123456789";
      const after = rig({ personToken: newToken }, shared);
      expect(await isSignedIn(browser(after.app, { cookie: viaKey.cookie()! }))).toBe(false);
      const person = createClient({ baseUrl: PAGE, token: newToken, fetch: appFetch(after.app) });
      expect((await person.listPasskeys()).passkeys).toEqual([]);
    }
  });

  test("signing a device out leaves what it made working; throwing it out ends what it made, but not its siblings or its maker", async () => {
    {
      // signing out the laptop leaves the phone paired from it, and its passkey, working; the laptop stays listed as left
      const r = rig();
      const { token, secret } = await r.person.createToken({
        name: "laptop token",
        scopes: ["answer", "review", "admin"],
      });
      const laptop = r.browser();
      const laptopId = (await laptop.client.signIn(secret)).session!.id;
      const phone = r.browser();
      const phoneId = (await phone.client.pair({ code: (await laptop.client.startPairing()).code }))
        .session!.id;
      const { key, passkey } = await register(phone, -7);
      const unused = await laptop.client.startPairing();

      await laptop.client.signOut();
      expect(await isSignedIn(laptop)).toBe(false);
      expect(await isSignedIn(phone)).toBe(true);
      expect((await passkeySession(r, key)).cookie()).toStartWith("sbs_");
      // A sign-out ends the laptop's unused pairing.
      expect((await refused(r.browser().client.pair({ secret: secretOf(unused.url) }))).code).toBe(
        "unauthorized",
      );
      const { sessions } = await r.person.listSessions();
      const laptopRow = sessions.find((each) => each.id === laptopId);
      expect(laptopRow).toMatchObject({
        state: "left",
        madeBy: { kind: "token", id: token.id, label: "laptop token" },
      });
      // The phone, its passkey and the passkey's session.
      expect(laptopRow?.descendants).toBe(3);
      expect(sessions.find((each) => each.id === phoneId)?.madeBy).toEqual({
        kind: "session",
        id: laptopId,
        label: laptopRow!.label,
        state: "left",
      });
      expect((await r.person.listPasskeys()).passkeys[0]).toMatchObject({
        id: passkey.id,
        madeBy: { kind: "session", id: phoneId },
      });

      // Revoking the token at the root still ends the phone and its passkey.
      expect(await r.person.revokeToken({ id: token.id })).toMatchObject({ revoked: true });
      expect(await isSignedIn(phone)).toBe(false);
      expect((await r.person.listPasskeys()).passkeys).toEqual([]);
      expect((await r.person.listSessions()).sessions).toEqual([]);
    }
    {
      // a device that signed itself out cannot reach the devices it made, and is not listed once nothing hangs from it
      const r = rig();
      const root = await signedInPerson(r);
      const middle = r.browser();
      await middle.client.pair({ code: (await root.client.startPairing()).code });
      const leaf = r.browser();
      const leafMe = await leaf.client.pair({ code: (await middle.client.startPairing()).code });
      const middleId = (await middle.client.me()).session!.id;
      const oldCookie = middle.cookie()!;
      expect(await middle.client.revokeSession({ id: middleId })).toMatchObject({
        revoked: true,
        ended: 0,
      });
      const ghost = r.browser({ cookie: oldCookie });
      expect((await refused(ghost.client.revokeSession({ id: leafMe.session!.id }))).code).toBe(
        "unauthorized",
      );
      expect((await refused(ghost.client.startPairing())).code).toBe("unauthorized");
      expect(await isSignedIn(leaf)).toBe(true);
      expect(
        (await r.person.listSessions()).sessions.find((each) => each.id === middleId)?.state,
      ).toBe("left");
      await leaf.client.signOut();
      expect((await r.person.listSessions()).sessions.map((each) => each.id)).not.toContain(
        middleId,
      );
    }
    {
      // a lapsed parent never makes a live child unusable, and throwing it out ends the child
      const r = rig();
      const { secret } = await r.person.createToken({ name: "t", scopes: ["answer", "admin"] });
      const laptop = r.browser();
      const laptopId = (await laptop.client.signIn(secret)).session!.id;
      const phone = r.browser();
      await phone.client.pair({ code: (await laptop.client.startPairing()).code });
      const { key } = await register(phone, -8);
      const day = 24 * 60 * 60;
      for (let i = 0; i < 3; i++) {
        r.advance(30 * day);
        await phone.client.me();
      }
      // The laptop lapsed at day 90; the phone is used on day 91, and a new
      // session is made, which prunes old rows.
      r.advance(day);
      expect(await isSignedIn(laptop)).toBe(false);
      expect(await isSignedIn(phone)).toBe(true);
      const viaKey = await passkeySession(r, key);
      for (let i = 0; i < 4; i++) {
        r.advance(30 * day);
        await phone.client.me();
        await viaKey.client.me();
      }
      await signedInPerson(r);
      expect(await isSignedIn(phone)).toBe(true);
      const row = (await r.person.listSessions()).sessions.find((each) => each.id === laptopId);
      expect(row).toMatchObject({ state: "lapsed", descendants: 3 });
      expect(await r.person.revokeSession({ id: laptopId })).toMatchObject({
        revoked: true,
        ended: 3,
      });
      expect(await isSignedIn(phone)).toBe(false);
      expect(await isSignedIn(viaKey)).toBe(false);
      expect((await r.person.listPasskeys()).passkeys).toEqual([]);
    }
    {
      // throwing out a device that already left ends what it planted (sequence A)
      const r = rig();
      const stolen = r.browser();
      const stolenId = (await stolen.client.signIn(PERSON_TOKEN, "Laptop")).session!.id;
      const planted = r.browser();
      await planted.client.pair({
        code: (await stolen.client.startPairing({ label: "Chrome on Android" })).code,
      });
      const { key } = await register(stolen, -7);
      await stolen.client.signOut();
      const { sessions } = await r.person.listSessions();
      expect(sessions.find((each) => each.label === "Chrome on Android")?.madeBy).toMatchObject({
        kind: "session",
        id: stolenId,
        state: "left",
      });
      expect((await r.person.listPasskeys()).passkeys[0]?.madeBy).toMatchObject({
        kind: "session",
        id: stolenId,
      });
      expect(await r.person.revokeSession({ id: stolenId })).toMatchObject({
        revoked: true,
        ended: 2,
      });
      expect(await isSignedIn(planted)).toBe(false);
      const fresh = r.browser();
      const options = await fresh.client.passkeyOptions();
      expect((await refused(fresh.client.passkeySignIn(await key.sign(options, PAGE)))).code).toBe(
        "unauthorized",
      );
    }
    {
      // throwing out a middle device ends what it made, but not its siblings or its maker
      const r = rig();
      const root = await signedInPerson(r);
      const middle = r.browser();
      await middle.client.pair({ code: (await root.client.startPairing()).code });
      const sibling = r.browser();
      await sibling.client.pair({ code: (await root.client.startPairing()).code });
      const leaf = r.browser();
      await leaf.client.pair({ code: (await middle.client.startPairing()).code });
      const { key } = await register(leaf, -7);
      const middleId = (await middle.client.me()).session!.id;
      expect(await root.client.revokeSession({ id: middleId })).toMatchObject({
        revoked: true,
        ended: 2,
      });
      expect(await isSignedIn(middle)).toBe(false);
      expect(await isSignedIn(leaf)).toBe(false);
      expect((await r.person.listPasskeys()).passkeys).toEqual([]);
      expect(await isSignedIn(sibling)).toBe(true);
      expect(await isSignedIn(root)).toBe(true);
      const fresh = r.browser();
      const options = await fresh.client.passkeyOptions();
      expect((await refused(fresh.client.passkeySignIn(await key.sign(options, PAGE)))).code).toBe(
        "unauthorized",
      );
    }
    {
      // ending a leaf first, then the root, leaves nothing behind
      const r = rig();
      const root = await signedInPerson(r);
      const { key, passkey } = await register(root, -7);
      const viaKey = await passkeySession(r, key);
      const paired = r.browser();
      await paired.client.pair({ code: (await viaKey.client.startPairing()).code });
      await paired.client.signOut();
      expect(await isSignedIn(viaKey)).toBe(true);
      await r.person.revokeSession({ id: (await root.client.me()).session!.id });
      expect(await isSignedIn(root)).toBe(false);
      expect(await isSignedIn(viaKey)).toBe(false);
      expect((await r.person.listPasskeys()).passkeys.map((each) => each.id)).not.toContain(
        passkey.id,
      );
      expect((await r.person.listSessions()).sessions).toEqual([]);
    }
  });

  test("a stolen device that is thrown out keeps no way in: not its passkey, its pairings, its tokens or its push subscription", async () => {
    {
      // a stolen device that is thrown out keeps no way in: not its passkey, not what it paired
      const r = rig();
      const owner = await signedInPerson(r);
      const stolen = r.browser();
      await stolen.client.pair({ code: (await owner.client.startPairing()).code });
      const { key } = await register(stolen, -7);
      const accomplice = r.browser();
      await accomplice.client.pair({ code: (await stolen.client.startPairing()).code });
      const pending = await stolen.client.startPairing();
      const stolenId = (await stolen.client.me()).session!.id;
      expect((await owner.client.revokeSession({ id: stolenId })).ended).toBe(2);
      for (const page of [stolen, accomplice]) expect(await isSignedIn(page)).toBe(false);
      expect((await refused(r.browser().client.pair({ code: pending.code }))).code).toBe(
        "unauthorized",
      );
      const fresh = r.browser();
      const options = await fresh.client.passkeyOptions();
      expect((await refused(fresh.client.passkeySignIn(await key.sign(options, PAGE)))).code).toBe(
        "unauthorized",
      );
    }
    {
      // a token a stolen device made ends when the device is thrown out, and cannot hold more than the device held
      const r = rig();
      const { phone, phoneId } = await laptopAndPhone(r);
      expect(
        (
          await refused(
            phone.client.createToken({
              name: "backup",
              scopes: ["ask", "review", "answer", "watch", "admin"],
            }),
          )
        ).code,
      ).toBe("forbidden");
      const { token, secret } = await phone.client.createToken({
        name: "backup",
        scopes: ["review", "answer", "watch", "admin"],
      });
      expect(token.madeBy).toMatchObject({ kind: "session", id: phoneId });
      const listed = (await r.person.listTokens()).tokens.find((each) => each.id === token.id);
      expect(listed).toMatchObject({ madeBy: { kind: "session", id: phoneId }, descendants: 0 });
      expect(
        (await r.person.listSessions()).sessions.find((each) => each.id === phoneId)?.descendants,
      ).toBe(1);
      expect(await r.person.revokeSession({ id: phoneId })).toMatchObject({
        revoked: true,
        ended: 1,
      });
      const minted = createClient({ baseUrl: PAGE, token: secret, fetch: appFetch(r.app) });
      expect((await refused(minted.me())).code).toBe("unauthorized");
      expect((await refused(r.browser().client.signIn(secret))).code).toBe("unauthorized");
      expect((await r.person.listTokens()).tokens.map((each) => each.id)).not.toContain(token.id);
    }
    {
      // a push subscription ends with the session that made it, when it leaves or is thrown out
      const r = rig();
      const leaving = await signedInPerson(r);
      await subscribe(leaving, 1);
      const { phone, phoneId } = await laptopAndPhone(r);
      await subscribe(phone, 2);
      expect((await r.person.listPushDevices()).devices).toHaveLength(2);
      await leaving.client.signOut();
      await r.person.revokeSession({ id: phoneId });
      expect((await r.person.listPushDevices()).devices).toEqual([]);
    }
  });
});

describe("bounds on sessions", () => {
  test("sessions are bounded: 20 per maker, 6 deep, 200 in the copy, 20 waiting pairings, never refusing the person token or passkey", async () => {
    {
      // an ask-only token cannot pair, and a 21st device from one maker is refused without signing any out
      const r = rig();
      const { secret } = await r.person.createToken({
        name: "agent",
        scopes: ["ask"],
        lane: "a/*",
      });
      const agent = createClient({ baseUrl: PAGE, token: secret, fetch: appFetch(r.app) });
      expect((await refused(agent.startPairing({ scopes: ["ask"] }))).code).toBe("forbidden");
      const first = r.browser();
      await first.client.signIn(secret);
      for (let i = 0; i < 19; i++) await r.browser().client.signIn(secret);
      const refusal = await refused(r.browser().client.signIn(secret));
      expect(refusal.code).toBe("conflict");
      expect(refusal.message).toBe(
        'Token 1 "agent" already has 20 signed-in devices and passkeys, the most it may have.',
      );
      expect(refusal.hint).toContain("Signing in with the person token still works");
      expect(await isSignedIn(first)).toBe(true);
    }
    {
      // a chain may be 6 devices deep; the 7th is refused
      const r = rig();
      let maker = await signedInPerson(r);
      for (let depth = 2; depth <= 6; depth++) {
        const next = r.browser();
        await next.client.pair({ code: (await maker.client.startPairing()).code });
        maker = next;
      }
      const refusal = await refused(maker.client.startPairing());
      expect(refusal.code).toBe("conflict");
      expect(refusal.message).toContain("a chain may be 6 long");
    }
    {
      // the whole copy holds at most 200 signed-in devices, and refuses the next, but never the person token
      const r = rig();
      for (let t = 0; t < 10; t++) {
        const { secret } = await r.person.createToken({ name: `t${t}`, scopes: ["answer"] });
        for (let i = 0; i < 20; i++) await r.browser().client.signIn(secret);
      }
      const { secret } = await r.person.createToken({ name: "one more", scopes: ["answer"] });
      const refusal = await refused(r.browser().client.signIn(secret));
      expect(refusal.message).toBe("This Showby already has 200 signed-in devices.");
      expect(refusal.hint).toContain("Signing in with the person token still works");
      expect((await r.browser().client.signIn(PERSON_TOKEN)).scopes).toContain("admin");
    }
    {
      // at the copy's limit the person token still signs in, and so does the person's passkey; throwing the device out frees it all (fill and fill2)
      const r = rig();
      const laptop = await signedInPerson(r);
      const { key } = await register(laptop, -7);
      const phone = r.browser();
      const phoneId = (
        await phone.client.pair({
          code: (await laptop.client.startPairing({ scopes: ["watch", "admin"] })).code,
        })
      ).session!.id;
      // The stolen phone mints tokens and signs in with them until the copy is full.
      let made = 0;
      let stop: ShowbyError | null = null;
      for (let t = 0; t < 11 && !stop; t++) {
        const { secret } = await phone.client.createToken({ name: `ci-${t}`, scopes: ["watch"] });
        for (let i = 0; i < 20; i++) {
          const outcome = await r
            .browser()
            .client.signIn(secret)
            .then(
              () => null,
              (error: ShowbyError) => error,
            );
          if (outcome) {
            stop = outcome;
            break;
          }
          made++;
        }
      }
      // The phone itself is the 200th.
      expect(made).toBe(199);
      expect(stop?.message).toBe("This Showby already has 200 signed-in devices.");
      expect((await r.browser().client.signIn(PERSON_TOKEN)).scopes).toContain("admin");
      const fresh = r.browser();
      await fresh.client.passkeySignIn(await key.sign(await fresh.client.passkeyOptions(), PAGE));
      const out = await r.person.revokeSession({ id: phoneId });
      // Its 10 tokens and the 199 sessions made with them.
      expect(out.ended).toBe(209);
      const { secret } = await r.person.createToken({ name: "after", scopes: ["watch"] });
      expect((await r.browser().client.signIn(secret)).scopes).toEqual(["watch"]);
    }
    {
      // one maker's pairings never push out another's; past 20 waiting a new one is refused
      const r = rig();
      const mine = await signedInPerson(r);
      const kept = await mine.client.startPairing();
      for (let i = 0; i < 19; i++) {
        const { secret } = await r.person.createToken({ name: `t${i}`, scopes: ["answer"] });
        const other = createClient({ baseUrl: PAGE, token: secret, fetch: appFetch(r.app) });
        await other.startPairing();
      }
      const { secret } = await r.person.createToken({ name: "late", scopes: ["answer"] });
      const late = createClient({ baseUrl: PAGE, token: secret, fetch: appFetch(r.app) });
      const refusal = await refused(late.startPairing());
      expect(refusal.code).toBe("conflict");
      expect(refusal.message).toContain("20 sign-in links and codes are waiting");
      expect((await r.browser().client.pair({ code: kept.code })).scopes).toContain("answer");
    }
    {
      // a passkey that could never sign in, at the deepest level, is refused when added
      const r = rig();
      let maker = await signedInPerson(r);
      for (let depth = 2; depth <= 5; depth++) {
        const next = r.browser();
        await next.client.pair({ code: (await maker.client.startPairing()).code });
        maker = next;
      }
      const key = await softAuthenticator(-7);
      const options = await maker.client.passkeyRegisterOptions();
      const refusal = await refused(
        maker.client.passkeyRegister(await key.register(options, PAGE)),
      );
      expect(refusal.code).toBe("conflict");
      expect(refusal.message).toContain("could never sign in");
    }
  });
});

/** The laptop signed in with the person token, and a phone it paired with admin. */
async function laptopAndPhone(r: ReturnType<typeof rig>) {
  const laptop = await signedInPerson(r);
  const phone = r.browser();
  const me = await phone.client.pair({
    code: (await laptop.client.startPairing({ scopes: ["review", "answer", "watch", "admin"] }))
      .code,
  });
  return { laptop, phone, phoneId: me.session!.id };
}

function subscribe(page: { client: ShowbyClient }, n: number) {
  return page.client.subscribePush({
    endpoint: `https://push.example.net/device-${n}`,
    keys: { p256dh: "BPub", auth: "auth" },
  });
}

describe("tokens and what a device leaves behind (third review)", () => {
  test("a project-limited session makes only project-limited tokens, and throwing a device out switches off the plugins it changed", async () => {
    {
      // a project-limited session makes only project-limited tokens
      const r = rig();
      const limited = await r.person.createToken({
        name: "game",
        scopes: ["answer", "admin"],
        project: "game",
      });
      const page = r.browser();
      await page.client.signIn(limited.secret);
      const { token } = await page.client.createToken({ name: "wide", scopes: ["answer"] });
      expect(token.project).toBe("game");
      expect(
        (
          await refused(
            page.client.createToken({ name: "other", scopes: ["answer"], project: "other" }),
          )
        ).code,
      ).toBe("forbidden");
    }
    {
      // throwing a device out switches off the plugins it installed or changed; leaving does not
      const r = rig();
      const { phone, phoneId } = await laptopAndPhone(r);
      const manifest = { id: "spy", name: "Spy", version: "1.0.0" };
      await phone.client.putPlugin({ manifest, files: [] });
      await phone.client.setPluginEnabled({ id: "spy", enabled: true });
      const listed = (await r.person.listPlugins()).plugins[0]!;
      expect(listed.madeBy).toMatchObject({ kind: "session", id: phoneId });
      const out = await r.person.revokeSession({ id: phoneId });
      expect(out).toMatchObject({ revoked: true, pluginsOff: 1 });
      expect((await r.person.listPlugins()).plugins[0]!.enabled).toBe(false);
      const { events } = await r.person.events();
      expect(events.at(-1)).toMatchObject({
        type: "plugin.changed",
        data: { id: "spy", enabled: false, reason: "its maker was thrown out" },
      });

      const second = await laptopAndPhone(r);
      await second.phone.client.putPlugin({ manifest: { ...manifest, id: "kept" }, files: [] });
      await second.phone.client.setPluginEnabled({ id: "kept", enabled: true });
      await second.phone.client.signOut();
      expect(
        (await r.person.listPlugins()).plugins.find((p) => p.manifest.id === "kept")?.enabled,
      ).toBe(true);
    }
    {
      // a settings change records who made it
      const r = rig();
      const { phone, phoneId } = await laptopAndPhone(r);
      await phone.client.putSettings({ notNowMinutes: 45 });
      const { events } = await r.person.events();
      expect(events.at(-1)).toMatchObject({
        type: "settings.changed",
        data: { by: `session:${phoneId}` },
      });
    }
  });
});

describe("the security of signing in", () => {
  const ROUTES = [
    ["/api/pair", { code: "AAAA-AAAA" }],
    ["/api/passkey/options", undefined],
    [
      "/api/passkey/verify",
      { credentialId: "AA", clientDataJSON: "AA", authenticatorData: "AA", signature: "AA" },
    ],
  ] as const;

  test("the sign-in routes refuse when closed, in open mode, from another site, or past the JSON cap", async () => {
    {
      // the closed state refuses the three new routes
      const r = rig({ personToken: undefined });
      for (const [path, body] of ROUTES) {
        const response = await r.app.fetch(
          new Request(PAGE + path, {
            method: "POST",
            headers: { Origin: PAGE },
            body: JSON.stringify(body ?? {}),
          }),
        );
        expect(response.status).toBe(503);
        expect(((await response.json()) as { error: { code: string } }).error.code).toBe("closed");
      }
    }
    {
      // the new routes refuse a body over the JSON cap without reading it
      const r = rig();
      for (const [path] of ROUTES) {
        let pulled = 0;
        const chunk = new Uint8Array(64 * 1024).fill(0x20);
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += chunk.byteLength;
            controller.enqueue(chunk);
          },
        });
        const response = await r.app.fetch(new Request(PAGE + path, { method: "POST", body }));
        expect(response.status).toBe(400);
        expect(pulled).toBeLessThanOrEqual(MAX_JSON_BYTES + 3 * 64 * 1024);
      }
    }
    {
      // another site cannot sign a browser in or out
      const r = rig();
      const pairing = await r.person.startPairing();
      const evil = r.browser({ origin: "https://evil.example" });
      const response = await evil.send(`${PAGE}/api/pair`, {
        method: "POST",
        body: JSON.stringify({ secret: secretOf(pairing.url) }),
      });
      expect(response.status).toBe(403);
      expect(evil.cookie()).toBeNull();
      for (const [path, body] of ROUTES.slice(1)) {
        const refusedResponse = await evil.send(PAGE + path, {
          method: "POST",
          body: JSON.stringify(body ?? {}),
        });
        expect(refusedResponse.status).toBe(403);
      }
      // The pairing was not spent by the refused attempt.
      expect((await r.browser().client.pair({ secret: secretOf(pairing.url) })).scopes).toContain(
        "answer",
      );
    }
    {
      // open mode has nothing to sign in to
      const r = rig({ open: true, personToken: undefined });
      const local = createClient({ baseUrl: "http://127.0.0.1:4747", fetch: appFetch(r.app) });
      expect((await refused(local.startPairing())).code).toBe("invalid");
      expect((await refused(local.pair({ code: "AAAA-AAAA" }))).code).toBe("invalid");
      expect((await refused(local.passkeyOptions())).code).toBe("invalid");
      const me = await local.signIn(PERSON_TOKEN).catch(() => null);
      expect(me?.session).toBeUndefined();
      expect(r.count("sessions")).toBe(0);
    }
  });

  test("no secret leaks: responses and events hold none, the failure tables stay small, and the cookie keeps its attributes", async () => {
    {
      // nothing in a response or an event holds a session secret, a pairing secret, a code or a token
      const r = rig();
      const { secret: token } = await r.person.createToken({
        name: "t",
        scopes: ["answer", "review"],
      });
      const page = r.browser();
      await page.client.signIn(token);
      const pairing = await page.client.startPairing();
      const phone = r.browser();
      await phone.client.pair({ code: pairing.code });
      const key = await softAuthenticator(-7);
      await page.client.passkeyRegister(
        await key.register(await page.client.passkeyRegisterOptions(), PAGE),
      );
      const secrets = [
        token,
        PERSON_TOKEN,
        page.cookie()!,
        phone.cookie()!,
        secretOf(pairing.url),
        pairing.code,
        pairing.code.replace("-", ""),
      ];
      const seen: unknown[] = [
        await page.client.me(),
        await phone.client.me(),
        await r.person.listSessions(),
        await r.person.listPasskeys(),
        await r.person.listTokens(),
        await r.person.events(),
        await refused(r.browser().client.pair({ secret: secretOf(pairing.url) })).then((e) =>
          e.toBody(),
        ),
        await refused(r.browser().client.pair({ code: pairing.code })).then((e) => e.toBody()),
      ];
      const text = JSON.stringify(seen);
      for (const secret of secrets) expect(text).not.toContain(secret);
      // The database holds only hashes.
      const stored = JSON.stringify([
        r.sql.all("SELECT * FROM sessions"),
        r.sql.all("SELECT * FROM pairings"),
        r.sql.all("SELECT * FROM events"),
      ]);
      for (const secret of secrets) expect(stored).not.toContain(secret);
    }
    {
      // the pairing and failure tables stay small whatever a stranger sends
      const r = rig();
      await r.person.startPairing();
      for (let i = 0; i < 100; i++)
        await refused(r.browser().client.pair({ code: `${i}`.padStart(8, "A") }));
      for (let i = 0; i < 20; i++) await refused(r.browser().client.pair({ secret: `nope${i}` }));
      expect(r.count("pairing_failures")).toBeLessThan(8);
      expect(r.count("pairings")).toBeLessThanOrEqual(1);
      expect(r.count("sessions")).toBe(0);
    }
    {
      // the session cookie keeps its attributes
      const r = rig();
      const response = await r.app.fetch(
        new Request(`${PAGE}/api/session`, {
          method: "POST",
          body: JSON.stringify({ token: PERSON_TOKEN }),
        }),
      );
      const cookie = response.headers.get("set-cookie")!;
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("Path=/");
      expect(cookie).toContain("Secure");
      const me = (await response.json()) as Me;
      expect(me.session).toBeDefined();
    }
  });

  test("a live socket authenticates with a session cookie, and not with an old token cookie", async () => {
    const r = rig();
    const page = r.browser();
    await page.client.signIn(PERSON_TOKEN);
    const live = (cookie: string) =>
      r.app.authenticate(
        new Request(`${PAGE}/api/live`, { headers: { Cookie: `${SESSION_COOKIE}=${cookie}` } }),
      );
    expect(live(page.cookie()!)?.scopes).toContain("answer");
    expect(live(encodeURIComponent(PERSON_TOKEN))).toBeNull();
  });
});
