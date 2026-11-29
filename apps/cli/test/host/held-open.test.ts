// A request held open by sending its body slowly cannot outlast a sign-out or
// a revoked token: real requests against the local host.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { softAuthenticator } from "../../../../packages/server/test/authenticator.ts";
import { startLocalHost, type LocalHost } from "../../src/host/index.ts";

const PERSON_TOKEN = "person-secret-for-held-0123456789";
const running: { host: LocalHost; dir: string }[] = [];

afterEach(async () => {
  for (const { host, dir } of running.splice(0)) {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function start() {
  const dir = mkdtempSync(join(tmpdir(), "showby-held-"));
  const host = await startLocalHost({
    port: 0,
    hostname: "127.0.0.1",
    remote: true,
    personToken: PERSON_TOKEN,
    dataDir: dir,
    version: "0.0.0-test",
  });
  running.push({ host, dir });
  const call = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(host.url + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: host.url, ...headers },
      body: JSON.stringify(body ?? {}),
    });
    const cookie = /showby_session=([^;]*)/.exec(response.headers.get("set-cookie") ?? "")?.[1];
    return {
      status: response.status,
      body: (await response.json().catch(() => null)) as any,
      cookie,
    };
  };
  return { host, dir, call };
}

const asCookie = (cookie: string) => ({ cookie: `showby_session=${cookie}` });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** A POST whose body starts with "{" and is finished later, as an attacker would hold it open. */
function held(url: string, headers: Record<string, string>) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const response = fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
    duplex: "half",
  } as RequestInit);
  controller.enqueue(new TextEncoder().encode("{"));
  return {
    async finish(rest: string) {
      controller.enqueue(new TextEncoder().encode(rest));
      controller.close();
      const answer = await response;
      return { status: answer.status, body: (await answer.json().catch(() => null)) as any };
    },
  };
}

describe("a request held open cannot outlast a sign-out", () => {
  test("D4: a stolen session holding startPairing open while the person signs it out gets no pairing (sequence C)", async () => {
    const h = await start();
    const stolen = await h.call("/api/session", { token: PERSON_TOKEN });
    const pending = held(`${h.host.url}/api/startPairing`, {
      origin: h.host.url,
      ...asCookie(stolen.cookie!),
    });
    await Bun.sleep(200);
    const out = await h.call(
      "/api/revokeSession",
      { id: stolen.body.session.id },
      bearer(PERSON_TOKEN),
    );
    expect(out.body.revoked).toBe(true);
    const answer = await pending.finish("}");
    expect(answer.status).toBe(401);
    expect(answer.body.url).toBeUndefined();
  });

  test("D4: a session holding startPairing open while it signs itself out gets no pairing (sequence B)", async () => {
    const h = await start();
    const made = await h.call(
      "/api/createToken",
      { name: "laptop", scopes: ["answer", "admin"] },
      bearer(PERSON_TOKEN),
    );
    const laptop = await h.call("/api/session", { token: made.body.secret });
    const pending = held(`${h.host.url}/api/startPairing`, {
      origin: h.host.url,
      ...asCookie(laptop.cookie!),
    });
    await Bun.sleep(200);
    await fetch(`${h.host.url}/api/session`, {
      method: "DELETE",
      headers: { origin: h.host.url, ...asCookie(laptop.cookie!) },
    });
    const answer = await pending.finish("}");
    expect(answer.status).toBe(401);
    expect(answer.body.url).toBeUndefined();
  });

  test("D2: a stolen token holding passkeyRegister open while it is revoked adds no passkey (sequence D)", async () => {
    const h = await start();
    const made = await h.call(
      "/api/createToken",
      { name: "cli", scopes: ["answer"] },
      bearer(PERSON_TOKEN),
    );
    const key = await softAuthenticator(-7);
    const options = await h.call("/api/passkeyRegisterOptions", {}, bearer(made.body.secret));
    const registration = JSON.stringify(await key.register(options.body, h.host.url));
    const pending = held(`${h.host.url}/api/passkeyRegister`, {
      origin: h.host.url,
      ...bearer(made.body.secret),
    });
    await Bun.sleep(200);
    await h.call("/api/revokeToken", { id: made.body.token.id }, bearer(PERSON_TOKEN));
    const answer = await pending.finish(registration.slice(1));
    expect(answer.status).toBe(401);
    const passkeys = await h.call("/api/listPasskeys", {}, bearer(PERSON_TOKEN));
    expect(passkeys.body.passkeys).toEqual([]);
    const challenge = await h.call("/api/passkey/options", {});
    const signIn = await h.call("/api/passkey/verify", await key.sign(challenge.body, h.host.url));
    expect(signIn.status).toBe(401);
  });

  test("D4: a live socket whose session lapses is closed when the lapse is noticed", async () => {
    const h = await start();
    const page = await h.call("/api/session", { token: PERSON_TOKEN });
    const ws = new WebSocket(`${h.host.url.replace("http", "ws")}/api/live`, {
      headers: { ...asCookie(page.cookie!), origin: h.host.url },
    } as never);
    const closed = new Promise<number>((resolve) =>
      ws.addEventListener("close", (e) => resolve(e.code)),
    );
    await new Promise((resolve) => ws.addEventListener("open", resolve));
    // 91 days pass for that session alone.
    const db = new Database(join(h.dir, "showby.db"));
    db.run("UPDATE sessions SET last_used_at = ? WHERE id = ?", [
      new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString(),
      page.body.session.id,
    ]);
    db.close();
    // Any change is broadcast, and the broadcast notices the lapse first.
    await h.call("/api/putSettings", { notNowMinutes: 31 }, bearer(PERSON_TOKEN));
    const code = await Promise.race([closed, Bun.sleep(2000).then(() => "still open")]);
    expect(code).toBe(4001);
  });
});
