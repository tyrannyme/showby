// A live socket ends with the sign-in that opened it: the local host, a real
// server and real WebSockets.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { softAuthenticator } from "../../../../packages/server/test/authenticator.ts";
import { startLocalHost, type LocalHost } from "../../src/host/index.ts";

const PERSON_TOKEN = "person-secret-for-live-0123456789";
const running: { host: LocalHost; dir: string }[] = [];

afterEach(async () => {
  for (const { host, dir } of running.splice(0)) {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function start(
  personToken = PERSON_TOKEN,
  dir = mkdtempSync(join(tmpdir(), "showby-live-")),
) {
  const host = await startLocalHost({
    port: 0,
    hostname: "127.0.0.1",
    remote: true,
    personToken,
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
  const bearer = (token = personToken) => ({ authorization: `Bearer ${token}` });
  return { host, dir, call, bearer };
}

type Host = Awaited<ReturnType<typeof start>>;

/** A browser's live socket, opened with a session cookie and the page's Origin. */
async function browserSocket(h: Host, cookie: string) {
  return socket(h, { cookie: `showby_session=${cookie}`, origin: h.host.url });
}

async function socket(h: Host, headers: Record<string, string>) {
  const ws = new WebSocket(`${h.host.url.replace("http", "ws")}/api/live`, { headers } as never);
  const closed = new Promise<number>((resolve) =>
    ws.addEventListener("close", (event) => resolve(event.code)),
  );
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("the socket did not open")));
  });
  return { ws, closed };
}

function within<T>(promise: Promise<T>, ms = 2000): Promise<T | "still open"> {
  return Promise.race([promise, Bun.sleep(ms).then(() => "still open" as const)]);
}

describe("live sockets end with their sign-in", () => {
  test("D4: signing out closes the browser's live socket at once", async () => {
    const h = await start();
    const { cookie } = await h.call("/api/session", { token: PERSON_TOKEN });
    const live = await browserSocket(h, cookie!);
    await fetch(`${h.host.url}/api/session`, {
      method: "DELETE",
      headers: { cookie: `showby_session=${cookie}`, origin: h.host.url },
    });
    expect(await within(live.closed)).toBe(4001);
  });

  test("D4: signing a device out from another closes its socket, and leaves the other's open", async () => {
    const h = await start();
    const phone = await h.call("/api/session", { token: PERSON_TOKEN });
    const laptop = await h.call("/api/session", { token: PERSON_TOKEN });
    const phoneLive = await browserSocket(h, phone.cookie!);
    const laptopLive = await browserSocket(h, laptop.cookie!);
    await h.call(
      "/api/revokeSession",
      { id: phone.body.session.id },
      { cookie: `showby_session=${laptop.cookie}` },
    );
    expect(await within(phoneLive.closed)).toBe(4001);
    expect(await within(laptopLive.closed, 300)).toBe("still open");
  });

  test("D4: signing the laptop out closes its socket only; the phone it paired keeps its socket", async () => {
    const h = await start();
    const laptop = await h.call("/api/session", { token: PERSON_TOKEN });
    const asLaptop = { cookie: `showby_session=${laptop.cookie}` };
    const pairing = await h.call("/api/startPairing", {}, asLaptop);
    const phone = await h.call("/api/pair", { code: pairing.body.code });
    const laptopLive = await browserSocket(h, laptop.cookie!);
    const phoneLive = await browserSocket(h, phone.cookie!);
    await fetch(`${h.host.url}/api/session`, {
      method: "DELETE",
      headers: { ...asLaptop, origin: h.host.url },
    });
    expect(await within(laptopLive.closed)).toBe(4001);
    expect(await within(phoneLive.closed, 300)).toBe("still open");
  });

  test("D4: throwing out the laptop closes its socket and the phone's", async () => {
    const h = await start();
    const laptop = await h.call("/api/session", { token: PERSON_TOKEN });
    const pairing = await h.call(
      "/api/startPairing",
      {},
      { cookie: `showby_session=${laptop.cookie}` },
    );
    const phone = await h.call("/api/pair", { code: pairing.body.code });
    const laptopLive = await browserSocket(h, laptop.cookie!);
    const phoneLive = await browserSocket(h, phone.cookie!);
    const revoked = await h.call("/api/revokeSession", { id: laptop.body.session.id }, h.bearer());
    expect(revoked.body).toMatchObject({ revoked: true, ended: 1 });
    expect(await within(laptopLive.closed)).toBe(4001);
    expect(await within(phoneLive.closed)).toBe(4001);
  });

  test("D4: revoking a token closes the sockets of its bearer and of its sessions", async () => {
    const h = await start();
    const made = await h.call(
      "/api/createToken",
      { name: "t", scopes: ["answer", "watch"] },
      h.bearer(),
    );
    const page = await h.call("/api/session", { token: made.body.secret });
    const pageLive = await browserSocket(h, page.cookie!);
    const wakerLive = await socket(h, h.bearer(made.body.secret));
    await h.call("/api/revokeToken", { id: made.body.token.id }, h.bearer());
    expect(await within(pageLive.closed)).toBe(4001);
    expect(await within(wakerLive.closed)).toBe(4001);
  });

  test("D2: removing a passkey closes the sockets of the devices that signed in with it", async () => {
    const h = await start();
    const person = await h.call("/api/session", { token: PERSON_TOKEN });
    const asPerson = { cookie: `showby_session=${person.cookie}` };
    const key = await softAuthenticator(-7);
    const options = await h.call("/api/passkeyRegisterOptions", {}, asPerson);
    const added = await h.call(
      "/api/passkeyRegister",
      await key.register(options.body, h.host.url),
      asPerson,
    );
    expect(added.status).toBe(200);
    const challenge = await h.call("/api/passkey/options", {});
    const signedIn = await h.call(
      "/api/passkey/verify",
      await key.sign(challenge.body, h.host.url),
    );
    expect(signedIn.status).toBe(200);
    const live = await browserSocket(h, signedIn.cookie!);
    await h.call("/api/removePasskey", { id: added.body.id }, h.bearer());
    expect(await within(live.closed)).toBe(4001);
  });

  test("D5: after a new person token, the old one's sessions cannot open a socket again", async () => {
    const first = await start();
    const { cookie } = await first.call("/api/session", { token: PERSON_TOKEN });
    const { host, dir } = running.pop()!;
    await host.stop();
    const second = await start("a-different-person-secret-987654321", dir);
    const ws = new WebSocket(`${second.host.url.replace("http", "ws")}/api/live`, {
      headers: { cookie: `showby_session=${cookie}`, origin: second.host.url },
    } as never);
    const outcome = await new Promise<string>((resolve) => {
      ws.addEventListener("open", () => resolve("open"));
      ws.addEventListener("error", () => resolve("refused"));
      ws.addEventListener("close", () => resolve("refused"));
    });
    expect(outcome).toBe("refused");
  });
});
