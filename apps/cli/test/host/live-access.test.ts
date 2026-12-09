// A live socket ends with the sign-in that opened it.
import { expect, test } from "bun:test";
import { softAuthenticator } from "../../../../packages/server/test/authenticator.ts";
import { asCookie, bearer, PERSON_TOKEN, start, within } from "./remote.ts";

test("signing out closes the browser's live socket at once; the phone it paired keeps its own", async () => {
  const h = await start();
  const laptop = await h.call("/api/session", { token: PERSON_TOKEN });
  const pairing = await h.call("/api/startPairing", {}, asCookie(laptop.cookie!));
  const phone = await h.call("/api/pair", { code: pairing.body.code });
  const laptopLive = await h.browser(laptop.cookie!);
  const phoneLive = await h.browser(phone.cookie!);
  await h.signOut(laptop.cookie!);
  expect(await within(laptopLive.closed)).toBe(4001);
  expect(await within(phoneLive.closed, 50)).toBe("still open");
});

test("signing a device out closes its socket and those of the devices it paired, and no other", async () => {
  const h = await start();
  const laptop = await h.call("/api/session", { token: PERSON_TOKEN });
  const desk = await h.call("/api/session", { token: PERSON_TOKEN });
  const pairing = await h.call("/api/startPairing", {}, asCookie(laptop.cookie!));
  const phone = await h.call("/api/pair", { code: pairing.body.code });
  const laptopLive = await h.browser(laptop.cookie!);
  const phoneLive = await h.browser(phone.cookie!);
  const deskLive = await h.browser(desk.cookie!);
  const revoked = await h.call(
    "/api/revokeSession",
    { id: laptop.body.session.id },
    asCookie(desk.cookie!),
  );
  expect(revoked.body).toMatchObject({ revoked: true, ended: 1 });
  expect(await within(laptopLive.closed)).toBe(4001);
  expect(await within(phoneLive.closed)).toBe(4001);
  expect(await within(deskLive.closed, 50)).toBe("still open");
});

test("revoking a token closes the sockets of its bearer and of its sessions", async () => {
  const h = await start();
  const made = await h.call(
    "/api/createToken",
    { name: "t", scopes: ["answer", "watch"] },
    bearer(),
  );
  const page = await h.call("/api/session", { token: made.body.secret });
  const pageLive = await h.browser(page.cookie!);
  const wakerLive = await h.socket(bearer(made.body.secret));
  await h.call("/api/revokeToken", { id: made.body.token.id }, bearer());
  expect(await within(pageLive.closed)).toBe(4001);
  expect(await within(wakerLive.closed)).toBe(4001);
});

test("removing a passkey closes the sockets of the devices that signed in with it", async () => {
  const h = await start();
  const person = await h.call("/api/session", { token: PERSON_TOKEN });
  const key = await softAuthenticator(-7);
  const options = await h.call("/api/passkeyRegisterOptions", {}, asCookie(person.cookie!));
  const registration = await key.register(options.body, h.host.url);
  const added = await h.call("/api/passkeyRegister", registration, asCookie(person.cookie!));
  expect(added.status).toBe(200);
  const challenge = await h.call("/api/passkey/options", {});
  const signedIn = await h.call("/api/passkey/verify", await key.sign(challenge.body, h.host.url));
  expect(signedIn.status).toBe(200);
  const live = await h.browser(signedIn.cookie!);
  await h.call("/api/removePasskey", { id: added.body.id }, bearer());
  expect(await within(live.closed)).toBe(4001);
});

test("after a new person token, the old one's sessions cannot open a socket again", async () => {
  const first = await start();
  const { cookie } = await first.call("/api/session", { token: PERSON_TOKEN });
  await first.host.stop();
  const second = await start("a-different-person-secret-987654321", first.dir);
  await expect(second.browser(cookie!)).rejects.toThrow("did not open");
});
