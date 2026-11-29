// A software authenticator: what a phone's or a laptop's passkey does, made
// with Web Crypto, so the server's checks run against real signatures.
import type {
  PasskeyAssertion,
  PasskeyCreationOptions,
  PasskeyRegistration,
  PasskeyRequestOptions,
} from "@showby/protocol";
import { toBase64url } from "../src/webauthn.ts";

export type Algorithm = -7 | -257 | -8;

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

/** One DER INTEGER: leading zeros dropped, and one 0x00 put back if the top bit is set. */
function derInteger(bytes: Uint8Array): Uint8Array {
  let value = bytes;
  while (value.length > 1 && value[0] === 0) value = value.subarray(1);
  if (value[0]! & 0x80) value = concat(new Uint8Array([0]), value);
  return concat(new Uint8Array([0x02, value.length]), value);
}

/** Web Crypto's r||s as the DER an authenticator sends. */
export function rawToDer(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const half = raw.length / 2;
  const body = concat(derInteger(raw.subarray(0, half)), derInteger(raw.subarray(half)));
  return concat(new Uint8Array([0x30, body.length]), body);
}

function params(algorithm: Algorithm) {
  if (algorithm === -7) {
    return {
      generate: { name: "ECDSA", namedCurve: "P-256" },
      sign: { name: "ECDSA", hash: "SHA-256" },
    };
  }
  if (algorithm === -257) {
    return {
      generate: {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      sign: { name: "RSASSA-PKCS1-v1_5" },
    };
  }
  return { generate: { name: "Ed25519" }, sign: { name: "Ed25519" } };
}

/** Things a test changes to make one check fail. */
export interface Tamper {
  origin?: string;
  type?: string;
  /** The relying party id whose hash goes in the authenticator data. */
  rpId?: string;
  flags?: number;
  counter?: number;
  /** The credential id written into the attested credential data. */
  innerCredentialId?: Uint8Array;
  /** Flip a bit of the signature. */
  badSignature?: boolean;
  challenge?: string;
}

async function authenticatorData(
  rpId: string,
  flags: number,
  count: number,
  attested?: Uint8Array,
) {
  const head = concat(
    await sha256(new TextEncoder().encode(rpId)),
    new Uint8Array([flags]),
    u32(count),
  );
  if (!attested) return head;
  const length = new Uint8Array([attested.length >> 8, attested.length & 0xff]);
  // aaguid of zeros, the id, then a stand-in for the COSE key nobody parses.
  return concat(head, new Uint8Array(16), length, attested, new Uint8Array([0xa0]));
}

function clientData(type: string, challenge: string, origin: string) {
  return new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
}

export async function softAuthenticator(algorithm: Algorithm) {
  const { generate, sign } = params(algorithm);
  const keys = (await crypto.subtle.generateKey(generate, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey));
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  let counter = 0;

  return {
    credentialId: toBase64url(credentialId),
    /** Set the counter the next assertion carries, less one. */
    setCounter(value: number) {
      counter = value;
    },

    async register(
      options: PasskeyCreationOptions,
      origin: string,
      tamper: Tamper = {},
    ): Promise<PasskeyRegistration> {
      const data = await authenticatorData(
        tamper.rpId ?? options.rp.id,
        tamper.flags ?? UP | UV | AT,
        tamper.counter ?? counter,
        tamper.innerCredentialId ?? credentialId,
      );
      return {
        credentialId: toBase64url(credentialId),
        clientDataJSON: toBase64url(
          clientData(
            tamper.type ?? "webauthn.create",
            tamper.challenge ?? options.challenge,
            tamper.origin ?? origin,
          ),
        ),
        authenticatorData: toBase64url(data),
        publicKey: toBase64url(spki),
        publicKeyAlgorithm: algorithm,
        transports: ["internal"],
      };
    },

    async sign(
      options: PasskeyRequestOptions,
      origin: string,
      tamper: Tamper = {},
    ): Promise<PasskeyAssertion> {
      counter = tamper.counter ?? counter + 1;
      const data = await authenticatorData(
        tamper.rpId ?? options.rpId,
        tamper.flags ?? UP | UV,
        counter,
      );
      const client = clientData(
        tamper.type ?? "webauthn.get",
        tamper.challenge ?? options.challenge,
        tamper.origin ?? origin,
      );
      const signed = concat(data, await sha256(client));
      let signature = new Uint8Array(await crypto.subtle.sign(sign, keys.privateKey, signed));
      if (algorithm === -7) signature = rawToDer(signature);
      if (tamper.badSignature) signature[signature.length - 1]! ^= 0x01;
      return {
        credentialId: toBase64url(credentialId),
        clientDataJSON: toBase64url(client),
        authenticatorData: toBase64url(data),
        signature: toBase64url(signature),
      };
    },
  };
}
