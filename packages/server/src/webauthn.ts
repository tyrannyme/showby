// The parts of Web Authentication a server checks, with Web Crypto and no
// CBOR: the page sends the public key as SPKI, which the browser exposes, so
// the attestation object is never parsed.
import { concat, fromBase64url as decode, toBase64url } from "./push/bytes.ts";

export { toBase64url };

export const ES256 = -7;
export const RS256 = -257;
export const EDDSA = -8;
/** In the order offered to the browser, most preferred first. */
export const ALGORITHMS = [EDDSA, ES256, RS256] as const;

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_ATTESTED = 0x40;

/** A check that failed. The message is for the log of a test, not for a caller. */
function fail(message: string): never {
  throw new Error(message);
}

/** Strict base64url: no padding, nothing from plain base64. */
export function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) fail("not base64url");
  return decode(text);
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i]! ^ b[i]!;
  return difference === 0;
}

/** The client data, checked for its type and origin. Returns its challenge. */
export function readClientData(
  clientDataJSON: Uint8Array<ArrayBuffer>,
  type: "webauthn.create" | "webauthn.get",
  origin: string,
): string {
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(clientDataJSON));
  } catch {
    fail("client data is not JSON");
  }
  const {
    type: given,
    challenge,
    origin: from,
    crossOrigin,
  } = (data ?? {}) as Record<string, unknown>;
  if (given !== type) fail(`client data type is ${String(given)}`);
  if (typeof challenge !== "string" || challenge === "") fail("no challenge");
  if (from !== origin) fail(`origin ${String(from)} is not ${origin}`);
  if (crossOrigin === true) fail("made inside another site's frame");
  return challenge;
}

export interface AuthenticatorData {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
  /** The credential id, when the data carries an attested credential. */
  credentialId?: Uint8Array;
}

export function readAuthenticatorData(bytes: Uint8Array): AuthenticatorData {
  if (bytes.length < 37) fail("authenticator data is too short");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const data: AuthenticatorData = {
    rpIdHash: bytes.slice(0, 32),
    flags: bytes[32]!,
    signCount: view.getUint32(33),
  };
  if (data.flags & FLAG_ATTESTED) {
    // aaguid (16 bytes), then a two-byte length and the credential id.
    if (bytes.length < 55) fail("attested credential data is too short");
    const length = view.getUint16(53);
    if (bytes.length < 55 + length) fail("credential id runs past the end");
    data.credentialId = bytes.slice(55, 55 + length);
  }
  return data;
}

/** The relying party is ours, and the person was present and verified. */
export async function checkAuthenticatorData(data: AuthenticatorData, rpId: string) {
  const expected = await sha256(new TextEncoder().encode(rpId));
  if (!equalBytes(data.rpIdHash, expected)) fail("relying party hash does not match");
  if (!(data.flags & FLAG_USER_PRESENT)) fail("user not present");
  if (!(data.flags & FLAG_USER_VERIFIED)) fail("user not verified");
}

type ImportParams = Parameters<typeof crypto.subtle.importKey>[2];

function importParams(algorithm: number): ImportParams {
  if (algorithm === ES256) return { name: "ECDSA", namedCurve: "P-256" };
  if (algorithm === RS256) return { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  if (algorithm === EDDSA) return { name: "Ed25519" };
  return fail(`algorithm ${algorithm} is not supported`);
}

/** Import an SPKI public key for one of ALGORITHMS; throws if it is not one. */
export async function importPublicKey(spki: Uint8Array<ArrayBuffer>, algorithm: number) {
  const params = importParams(algorithm);
  try {
    return await crypto.subtle.importKey("spki", spki, params, true, ["verify"]);
  } catch {
    return fail("the public key does not import");
  }
}

/**
 * An ECDSA signature as WebAuthn sends it, in the fixed r||s form Web Crypto
 * verifies, each half `size` bytes. Only canonical DER is taken: a SEQUENCE
 * of two positive INTEGERs in minimal form, short lengths, nothing after.
 * Low S is not required, as WebAuthn does not require it.
 */
export function derToRaw(der: Uint8Array, size = 32): Uint8Array<ArrayBuffer> {
  // Two integers of at most size + 1 bytes each, with their headers, fit a
  // short-form length for P-256; a long form is never canonical here.
  if (der.length < 8 || der[0] !== 0x30 || der[1] !== der.length - 2 || der[1]! >= 0x80) {
    fail("signature is not a canonical DER sequence");
  }
  const out = new Uint8Array(size * 2);
  let at = 2;
  for (const half of [0, 1]) {
    if (der[at] !== 0x02) fail("signature part is not an integer");
    const count = der[at + 1]!;
    at += 2;
    if (count === 0 || count >= 0x80 || at + count > der.length) {
      fail("signature integer length is malformed");
    }
    const value = der.subarray(at, at + count);
    at += count;
    if (value[0]! & 0x80) fail("signature integer is negative");
    // A leading zero is allowed only to keep a top bit from reading as negative.
    if (value[0] === 0 && count > 1 && !(value[1]! & 0x80)) {
      fail("signature integer is not minimal");
    }
    const magnitude = value[0] === 0 ? value.subarray(1) : value;
    if (magnitude.length > size) fail("signature integer is too long");
    out.set(magnitude, half * size + size - magnitude.length);
  }
  if (at !== der.length) fail("signature has trailing bytes");
  return out;
}

/** Verify an assertion's signature over authenticatorData || SHA-256(clientDataJSON). */
export async function verifySignature(
  key: CryptoKey,
  algorithm: number,
  authenticatorData: Uint8Array<ArrayBuffer>,
  clientDataJSON: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const es256 = algorithm === ES256;
  const params = es256 ? { name: "ECDSA", hash: "SHA-256" } : importParams(algorithm);
  const signed = concat(authenticatorData, await sha256(clientDataJSON));
  const raw = es256 ? derToRaw(signature) : signature;
  if (!(await crypto.subtle.verify(params, key, raw, signed))) fail("signature does not verify");
}
