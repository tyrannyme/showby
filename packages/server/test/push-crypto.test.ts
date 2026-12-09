// Web Push encryption against RFC 8291's worked example, and VAPID against
// its own signature.
import { describe, expect, test } from "bun:test";
import { fromBase64url, toBase64url } from "../src/push/bytes.ts";
import { encryptPayload, importEcdhKeyPair } from "../src/push/encrypt.ts";
import { topicOf } from "../src/push/send.ts";
import { generateVapidKeys, vapidAuthorization, verifyVapid } from "../src/push/vapid.ts";

/** RFC 8291 Appendix A, with the whitespace of the RFC's line breaks removed. */
const RFC = {
  plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  asPublic:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  header:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};

describe("Web Push encryption", () => {
  test("encryption matches RFC 8291's example byte for byte, with a fresh salt and key each time", async () => {
    {
      // matches the RFC 8291 Appendix A example byte for byte
      const localKeys = await importEcdhKeyPair(
        fromBase64url(RFC.asPrivate),
        fromBase64url(RFC.asPublic),
      );
      const body = await encryptPayload(
        fromBase64url(RFC.plaintext),
        { p256dh: RFC.uaPublic, auth: RFC.auth },
        { salt: fromBase64url(RFC.salt), localKeys },
      );
      // The RFC writes header and ciphertext as two base64url strings; 86 bytes
      // is not a multiple of 3, so they are compared as bytes.
      expect(toBase64url(body.subarray(0, 86))).toBe(RFC.header);
      expect(toBase64url(body.subarray(86))).toBe(RFC.ciphertext);
    }
    {
      // a fresh salt and key each time, so two messages never match
      const browser = (await crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveBits"],
      )) as CryptoKeyPair;
      const p256dh = toBase64url(
        new Uint8Array(await crypto.subtle.exportKey("raw", browser.publicKey)),
      );
      const auth = toBase64url(crypto.getRandomValues(new Uint8Array(16)));
      const message = new TextEncoder().encode("hello");
      const a = await encryptPayload(message, { p256dh, auth });
      const b = await encryptPayload(message, { p256dh, auth });
      expect(toBase64url(a)).not.toBe(toBase64url(b));
    }
  });

  test("base64url reads back what it writes, and a topic is at most 32 characters of its alphabet", () => {
    {
      // base64url reads back what it writes, padded or not
      const bytes = crypto.getRandomValues(new Uint8Array(31));
      expect(fromBase64url(toBase64url(bytes))).toEqual(bytes);
      expect(fromBase64url("AQID==")).toEqual(new Uint8Array([1, 2, 3]));
    }
    {
      // a topic is at most 32 characters of the base64url alphabet
      expect(topicOf("showby-queue")).toBe("showby-queue");
      expect(topicOf("a tag with spaces and more than thirty-two characters")).toMatch(
        /^[A-Za-z0-9_-]{32}$/,
      );
    }
  });
});

describe("VAPID", () => {
  test("a VAPID token verifies against its own key for the push service's origin, and not once tampered with", async () => {
    {
      // the token verifies against its own public key, for the push service's origin
      const keys = await generateVapidKeys();
      expect(fromBase64url(keys.publicKey).byteLength).toBe(65);
      const now = new Date("2026-11-28T09:00:00Z");
      const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc123", keys, {
        sub: "https://showby.example",
        now,
      });
      expect(header).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
      expect(header.endsWith(`k=${keys.publicKey}`)).toBe(true);
      const { valid, claims } = await verifyVapid(header);
      expect(valid).toBe(true);
      expect(claims.aud).toBe("https://fcm.googleapis.com");
      expect(claims.sub).toBe("https://showby.example");
      const exp = claims.exp as number;
      expect(exp - now.getTime() / 1000).toBeGreaterThan(0);
      expect(exp - now.getTime() / 1000).toBeLessThanOrEqual(24 * 60 * 60);
    }
    {
      // a tampered token does not verify, and no sub is invented
      const keys = await generateVapidKeys();
      const header = await vapidAuthorization("https://push.example/x", keys, { now: new Date() });
      expect((await verifyVapid(header)).claims.sub).toBeUndefined();
      const other = await generateVapidKeys();
      const forged = header.replace(/k=.*$/, `k=${other.publicKey}`);
      expect((await verifyVapid(forged)).valid).toBe(false);
    }
  });
});
