// The byte-level parts of passkey checks: DER signatures and authenticator data.
import { describe, expect, test } from "bun:test";
import {
  derToRaw,
  fromBase64url,
  readAuthenticatorData,
  readClientData,
  toBase64url,
} from "../src/webauthn.ts";
import { rawToDer } from "./authenticator.ts";

function json(value: object) {
  return new TextEncoder().encode(JSON.stringify(value));
}

function bytes(...values: number[]) {
  return new Uint8Array(values);
}

describe("an ES256 signature from DER to r||s", () => {
  test("an ES256 signature goes from canonical DER to r||s and back, and anything else is refused", () => {
    {
      // halves with a top bit set carry a 0x00 that is dropped
      const r = new Uint8Array(32).fill(0xff);
      const s = new Uint8Array(32).fill(0x80);
      const der = new Uint8Array([0x30, 70, 0x02, 33, 0, ...r, 0x02, 33, 0, ...s]);
      expect(derToRaw(der)).toEqual(new Uint8Array([...r, ...s]));
    }
    {
      // short halves, odd lengths and leading zeros are padded back to 32 bytes
      const r = new Uint8Array(31).fill(0x11);
      const s = bytes(0x01);
      const der = new Uint8Array([0x30, 2 + 31 + 2 + 1, 0x02, 31, ...r, 0x02, 1, ...s]);
      const raw = derToRaw(der);
      expect(raw.length).toBe(64);
      expect(raw[0]).toBe(0);
      expect(raw.subarray(1, 32)).toEqual(r);
      expect(raw.subarray(32, 63)).toEqual(new Uint8Array(31));
      expect(raw[63]).toBe(1);
    }
    {
      // only canonical DER is taken: no needless zeros, negatives or trailing bytes
      const loose = [
        // A needless leading zero before a byte without its top bit.
        bytes(0x30, 8, 0x02, 3, 0, 0, 5, 0x02, 1, 7),
        bytes(0x30, 7, 0x02, 2, 0, 5, 0x02, 1, 7),
        // Zero written as 00 00, and as an empty integer.
        bytes(0x30, 7, 0x02, 2, 0, 0, 0x02, 1, 7),
        bytes(0x30, 5, 0x02, 0, 0x02, 1, 7),
        // A negative integer.
        bytes(0x30, 6, 0x02, 1, 0x85, 0x02, 1, 7),
        // A long-form length.
        bytes(0x30, 0x81, 6, 0x02, 1, 5, 0x02, 1, 7),
        // Trailing bytes inside and outside the sequence.
        bytes(0x30, 7, 0x02, 1, 5, 0x02, 1, 7, 0),
        bytes(0x30, 6, 0x02, 1, 5, 0x02, 1, 7, 0),
        // 33 bytes of value with no top bit set (too long, not minimal).
        new Uint8Array([0x30, 38, 0x02, 33, 1, ...new Uint8Array(32).fill(1), 0x02, 1, 1]),
      ];
      for (const der of loose) expect(() => derToRaw(der)).toThrow();
      expect(derToRaw(bytes(0x30, 6, 0x02, 1, 5, 0x02, 1, 7))[31]).toBe(5);
      // Zero itself is the single byte 00.
      expect(derToRaw(bytes(0x30, 6, 0x02, 1, 0, 0x02, 1, 7))[31]).toBe(0);
    }
    {
      // any r||s survives the trip through DER, whatever its leading bytes
      for (let i = 0; i < 200; i++) {
        const raw = crypto.getRandomValues(new Uint8Array(64));
        if (i % 4 === 1) raw.fill(0, 0, 1 + (i % 7));
        if (i % 4 === 2) raw.fill(0, 32, 33 + (i % 5));
        if (i % 4 === 3) raw[0] = 0x80;
        expect(derToRaw(rawToDer(raw))).toEqual(raw);
      }
    }
    {
      // malformed DER is refused
      const bad = [
        bytes(),
        bytes(0x31, 6, 0x02, 1, 1, 0x02, 1, 1),
        bytes(0x30, 7, 0x02, 1, 1, 0x02, 1, 1),
        bytes(0x30, 6, 0x03, 1, 1, 0x02, 1, 1),
        bytes(0x30, 6, 0x02, 1, 1, 0x02, 2, 1),
        bytes(0x30, 7, 0x02, 1, 1, 0x02, 1, 1, 9),
        new Uint8Array([0x30, 38, 0x02, 33, ...new Uint8Array(33).fill(1), 0x02, 1, 1]),
      ];
      for (const der of bad) expect(() => derToRaw(der)).toThrow();
    }
  });
});

describe("authenticator data and client data", () => {
  test("authenticator data, client data and base64url are read strictly", () => {
    {
      // the attested credential id is read from its place
      const id = bytes(9, 8, 7);
      const data = new Uint8Array([
        ...new Uint8Array(32),
        0x45,
        0,
        0,
        1,
        2,
        ...new Uint8Array(16),
        0,
        3,
        ...id,
        0xa0,
      ]);
      const read = readAuthenticatorData(data);
      expect(read.signCount).toBe(258);
      expect(read.flags).toBe(0x45);
      expect(read.credentialId).toEqual(id);
    }
    {
      // authenticator data cut short is refused
      expect(() => readAuthenticatorData(new Uint8Array(36))).toThrow();
      const cut = new Uint8Array([
        ...new Uint8Array(32),
        0x45,
        0,
        0,
        0,
        0,
        ...new Uint8Array(16),
        0,
        9,
        1,
      ]);
      expect(() => readAuthenticatorData(cut)).toThrow();
    }
    {
      // client data made inside another site's frame is refused
      const good = { type: "webauthn.get", challenge: "abc", origin: "https://showby.example" };
      expect(readClientData(json(good), "webauthn.get", good.origin)).toBe("abc");
      expect(() =>
        readClientData(json({ ...good, crossOrigin: true }), "webauthn.get", good.origin),
      ).toThrow();
      expect(() =>
        readClientData(json(good), "webauthn.get", "https://showby.example:8443"),
      ).toThrow();
    }
    {
      // base64url round-trips
      const all = new Uint8Array(256).map((_, i) => i);
      expect(fromBase64url(toBase64url(all))).toEqual(all);
      expect(() => fromBase64url("a+b/")).toThrow();
    }
  });
});
