// A request held open by sending its body slowly cannot outlast a sign-out or
// a revoked token.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { softAuthenticator } from "../../../../packages/server/test/authenticator.ts";
import { asCookie, bearer, PERSON_TOKEN, start, within } from "./remote.ts";

/** A POST whose body starts with "{" and is finished later, as an attacker would hold it open. */
async function held(url: string, headers: Record<string, string>) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const response = fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
    duplex: "half",
  } as RequestInit);
  controller.enqueue(new TextEncoder().encode("{"));
  // Long enough for the request to reach the host and be let in.
  await Bun.sleep(50);
  return {
    async finish(rest: string) {
      controller.enqueue(new TextEncoder().encode(rest));
      controller.close();
      const answer = await response;
      return { status: answer.status, body: (await answer.json().catch(() => null)) as any };
    },
  };
}

test("a stolen session holding startPairing open while the person signs it out gets no pairing", async () => {
  const h = await start();
  const stolen = await h.call("/api/session", { token: PERSON_TOKEN });
  const headers = { origin: h.host.url, ...asCookie(stolen.cookie!) };
  const pending = await held(`${h.host.url}/api/startPairing`, headers);
  const out = await h.call("/api/revokeSession", { id: stolen.body.session.id }, bearer());
  expect(out.body.revoked).toBe(true);
  const answer = await pending.finish("}");
  expect(answer.status).toBe(401);
  expect(answer.body.url).toBeUndefined();
});

test("a session holding startPairing open while it signs itself out gets no pairing", async () => {
  const h = await start();
  const made = await h.call(
    "/api/createToken",
    { name: "laptop", scopes: ["answer", "admin"] },
    bearer(),
  );
  const laptop = await h.call("/api/session", { token: made.body.secret });
  const headers = { origin: h.host.url, ...asCookie(laptop.cookie!) };
  const pending = await held(`${h.host.url}/api/startPairing`, headers);
  await h.signOut(laptop.cookie!);
  const answer = await pending.finish("}");
  expect(answer.status).toBe(401);
  expect(answer.body.url).toBeUndefined();
});

test("a stolen token holding passkeyRegister open while it is revoked adds no passkey", async () => {
  const h = await start();
  const made = await h.call("/api/createToken", { name: "cli", scopes: ["answer"] }, bearer());
  const key = await softAuthenticator(-7);
  const options = await h.call("/api/passkeyRegisterOptions", {}, bearer(made.body.secret));
  const registration = JSON.stringify(await key.register(options.body, h.host.url));
  const headers = { origin: h.host.url, ...bearer(made.body.secret) };
  const pending = await held(`${h.host.url}/api/passkeyRegister`, headers);
  await h.call("/api/revokeToken", { id: made.body.token.id }, bearer());
  const answer = await pending.finish(registration.slice(1));
  expect(answer.status).toBe(401);
  const passkeys = await h.call("/api/listPasskeys", {}, bearer());
  expect(passkeys.body.passkeys).toEqual([]);
  const challenge = await h.call("/api/passkey/options", {});
  const signIn = await h.call("/api/passkey/verify", await key.sign(challenge.body, h.host.url));
  expect(signIn.status).toBe(401);
});

test("a live socket whose session lapses is closed when the lapse is noticed", async () => {
  const h = await start();
  const page = await h.call("/api/session", { token: PERSON_TOKEN });
  const live = await h.browser(page.cookie!);
  // 91 days pass for that session alone.
  const db = new Database(join(h.dir, "showby.db"));
  db.run("UPDATE sessions SET last_used_at = ? WHERE id = ?", [
    new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString(),
    page.body.session.id,
  ]);
  db.close();
  // Any change is broadcast, and the broadcast notices the lapse first.
  await h.call("/api/putSettings", { notNowMinutes: 31 }, bearer());
  expect(await within(live.closed)).toBe(4001);
});
