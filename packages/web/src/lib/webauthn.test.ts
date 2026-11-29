import { describe, expect, test } from "bun:test";
import {
  type PasskeyCreationOptions,
  type PasskeyRequestOptions,
  ShowbyError,
} from "@showby/protocol";
import {
  assertionFrom,
  creationOptions,
  fromBase64url,
  NO_PASSKEY_HERE,
  passkeyProblem,
  passkeySupport,
  registrationFrom,
  requestOptions,
  supportWords,
  toBase64url,
} from "./webauthn.ts";

const bytes = (...values: number[]) => new Uint8Array(values);
const buffer = (...values: number[]) => bytes(...values).buffer;

describe("base64url", () => {
  test("D2: every byte value and every padding length goes there and back, unpadded", () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    for (let length = 0; length <= all.length; length += length < 8 ? 1 : 37) {
      const part = all.slice(0, length);
      const text = toBase64url(part);
      expect(text).toMatch(/^[A-Za-z0-9_-]*$/);
      expect([...fromBase64url(text)]).toEqual([...part]);
    }
    expect(toBase64url(bytes(0xfb, 0xff))).toBe("-_8");
    expect([...fromBase64url("-_8")]).toEqual([0xfb, 0xff]);
  });

  test("D2: a view into a larger buffer is encoded as just its own bytes", () => {
    const whole = bytes(1, 2, 3, 4, 5);
    expect(toBase64url(whole.subarray(1, 3))).toBe(toBase64url(bytes(2, 3)));
  });

  test("D2: standard base64 and padding are refused, as the server sends neither", () => {
    for (const text of ["+/8", "AQ==", "A Q"]) expect(() => fromBase64url(text)).toThrow();
  });
});

const CREATE: PasskeyCreationOptions = {
  challenge: toBase64url(bytes(9, 8, 7, 6)),
  rp: { id: "showby.test", name: "Showby" },
  user: { id: toBase64url(bytes(1, 1, 2)), name: "showby", displayName: "Showby" },
  pubKeyCredParams: [
    { type: "public-key", alg: -8 },
    { type: "public-key", alg: -7 },
    { type: "public-key", alg: -257 },
  ],
  timeout: 300_000,
  attestation: "none",
  authenticatorSelection: {
    residentKey: "required",
    requireResidentKey: true,
    userVerification: "required",
  },
  excludeCredentials: [
    { type: "public-key", id: toBase64url(bytes(42, 43)), transports: ["internal"] },
    { type: "public-key", id: toBase64url(bytes(44)) },
  ],
};

describe("options for the browser", () => {
  test("D2: adding: the challenge, the user id and each excluded id become bytes; the rest is kept", () => {
    const options = creationOptions(CREATE);
    expect([...new Uint8Array(options.challenge as ArrayBuffer)]).toEqual([9, 8, 7, 6]);
    expect([...new Uint8Array(options.user.id as ArrayBuffer)]).toEqual([1, 1, 2]);
    const excluded = options.excludeCredentials!;
    expect(excluded.map((each) => [...new Uint8Array(each.id as ArrayBuffer)])).toEqual([
      [42, 43],
      [44],
    ]);
    expect(excluded[0]!.transports).toEqual(["internal"]);
    expect("transports" in excluded[1]!).toBe(false);
    expect(options.rp).toEqual({ id: "showby.test", name: "Showby" });
    expect(options.pubKeyCredParams.map((param) => param.alg)).toEqual([-8, -7, -257]);
    expect(options.authenticatorSelection).toEqual(CREATE.authenticatorSelection);
    expect(options.attestation).toBe("none");
    expect(options.timeout).toBe(300_000);
  });

  test("D2: signing in: the opaque challenge becomes bytes, and no credential is named", () => {
    const server: PasskeyRequestOptions = {
      challenge: "q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA",
      rpId: "showby.test",
      timeout: 300_000,
      userVerification: "required",
      allowCredentials: [],
    };
    const options = requestOptions(server);
    expect(toBase64url(options.challenge as ArrayBuffer)).toBe(server.challenge);
    expect(options.rpId).toBe("showby.test");
    expect(options.userVerification).toBe("required");
    expect(options.allowCredentials).toEqual([]);
  });
});

describe("the browser's answer for the server", () => {
  test("D2: a new passkey is sent as rawId, client data, authenticator data and the SPKI key", () => {
    const registration = registrationFrom(
      {
        rawId: buffer(1, 2, 3),
        response: {
          clientDataJSON: buffer(4),
          getAuthenticatorData: () => buffer(5, 6),
          getPublicKey: () => buffer(7, 8, 9),
          getPublicKeyAlgorithm: () => -7,
          getTransports: () => ["internal", "hybrid"],
        },
      },
      "Chrome on Mac",
    );
    expect(registration).toEqual({
      credentialId: toBase64url(bytes(1, 2, 3)),
      clientDataJSON: toBase64url(bytes(4)),
      authenticatorData: toBase64url(bytes(5, 6)),
      publicKey: toBase64url(bytes(7, 8, 9)),
      publicKeyAlgorithm: -7,
      transports: ["internal", "hybrid"],
      label: "Chrome on Mac",
    });
  });

  test("D2: a key the browser cannot hand over is refused before anything is sent", () => {
    const credential = {
      rawId: buffer(1),
      response: {
        clientDataJSON: buffer(1),
        getAuthenticatorData: () => buffer(1),
        getPublicKey: () => null,
        getPublicKeyAlgorithm: () => -7,
      },
    };
    expect(() => registrationFrom(credential)).toThrow("not added");
  });

  test("D2: a sign-in is sent as rawId, client data, authenticator data and signature", () => {
    expect(
      assertionFrom({
        rawId: buffer(1),
        response: {
          clientDataJSON: buffer(2),
          authenticatorData: buffer(3),
          signature: buffer(4, 5),
        },
      }),
    ).toEqual({
      credentialId: "AQ",
      clientDataJSON: "Ag",
      authenticatorData: "Aw",
      signature: "BAU",
    });
  });
});

const dom = (name: string) => Object.assign(new Error(name), { name });

describe("what a passkey failure says", () => {
  test("D2: the person cancelling is told quietly, with the way forward", () => {
    for (const name of ["NotAllowedError", "AbortError"]) {
      const signIn = passkeyProblem(dom(name), "sign-in");
      expect(signIn.kind).toBe("cancelled");
      expect(signIn.message).toContain("use a code from a device that is signed in");
      expect(passkeyProblem(dom(name), "add")).toEqual({
        kind: "cancelled",
        message: "No passkey was added.",
      });
    }
  });

  test("D2: a passkey this address does not know says so in the agreed words", () => {
    const refused = new ShowbyError("unauthorized", "That passkey did not sign you in.");
    expect(passkeyProblem(refused, "sign-in")).toEqual({
      kind: "none-here",
      message: NO_PASSKEY_HERE,
    });
    expect(NO_PASSKEY_HERE).toBe(
      "No passkey for this address yet: use a code from a device that is signed in.",
    );
  });

  test("D2: one already on this device, an unsupported kind, and a refused address each say so", () => {
    expect(passkeyProblem(dom("InvalidStateError"), "add").kind).toBe("already");
    expect(passkeyProblem(dom("NotSupportedError"), "sign-in").kind).toBe("unsupported");
    expect(passkeyProblem(dom("SecurityError"), "add").kind).toBe("wrong-address");
  });

  test("D2: a server refusal while adding, such as a limit, is shown as it comes", () => {
    const limit = new ShowbyError("conflict", "This device has made 20 passkeys and devices.", {
      hint: "Sign one of them out first.",
    });
    expect(passkeyProblem(limit, "add")).toEqual({
      kind: "failed",
      message: "This device has made 20 passkeys and devices. Sign one of them out first.",
    });
  });
});

describe("where passkeys work", () => {
  test("D2: a secure address with a name; not plain http, a number address, or no API", () => {
    expect(passkeySupport({ api: true, secure: true, hostname: "localhost" })).toBe("ok");
    expect(passkeySupport({ api: true, secure: true, hostname: "showby.example" })).toBe("ok");
    expect(passkeySupport({ api: true, secure: false, hostname: "showby.example" })).toBe(
      "insecure",
    );
    expect(passkeySupport({ api: true, secure: true, hostname: "127.0.0.1" })).toBe("ip-address");
    expect(passkeySupport({ api: true, secure: true, hostname: "[::1]" })).toBe("ip-address");
    expect(passkeySupport({ api: false, secure: true, hostname: "localhost" })).toBe("unsupported");
    expect(supportWords("ok")).toBeNull();
    expect(supportWords("ip-address")).toContain("not a number address");
  });
});
