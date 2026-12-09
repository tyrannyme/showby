// RFC 8291 message encryption for Web Push, with the aes128gcm content coding
// of RFC 8188. Web Crypto only, so it runs on Bun and in a Durable Object.
import { concat, fromBase64url, toBase64url, utf8 } from "./bytes.ts";
import { type Jwk, subtle, type KeyPair } from "./webcrypto.ts";

/** One record holds the whole message: push services accept at most 4096 bytes. */
export const RECORD_SIZE = 4096;
/** The most plaintext that fits one record: 4096 less the tag (16) and the delimiter (1). */
export const MAX_PLAINTEXT = RECORD_SIZE - 17;

export interface Subscriber {
  /** The browser's P-256 public key, uncompressed, base64url. */
  p256dh: string;
  /** The browser's 16-byte authentication secret, base64url. */
  auth: string;
}

export interface EncryptOptions {
  /** 16 random bytes by default. A test passes RFC 8291's. */
  salt?: Uint8Array;
  /** A fresh ECDH key pair by default. A test passes RFC 8291's. */
  localKeys?: KeyPair;
}

/** An ECDH key pair on P-256 from its private scalar and uncompressed public point. */
export async function importEcdhKeyPair(
  privateKey: Uint8Array,
  publicKey: Uint8Array,
): Promise<KeyPair> {
  const jwk = pointToJwk(publicKey);
  const algorithm = { name: "ECDH", namedCurve: "P-256" };
  return {
    privateKey: await subtle.importKey(
      "jwk",
      { ...jwk, d: toBase64url(privateKey) },
      algorithm,
      true,
      ["deriveBits"],
    ),
    publicKey: await subtle.importKey("raw", new Uint8Array(publicKey), algorithm, true, []),
  };
}

/** The body of a push message: the aes128gcm header, then one encrypted record. */
export async function encryptPayload(
  plaintext: Uint8Array,
  subscriber: Subscriber,
  options: EncryptOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  if (plaintext.byteLength > MAX_PLAINTEXT) {
    throw new Error(`A push message holds at most ${MAX_PLAINTEXT} bytes.`);
  }
  const uaPublic = fromBase64url(subscriber.p256dh);
  const authSecret = fromBase64url(subscriber.auth);
  if (uaPublic.byteLength !== 65 || uaPublic[0] !== 4) {
    throw new Error("The subscription's p256dh is not an uncompressed P-256 point.");
  }
  if (authSecret.byteLength < 16) throw new Error("The subscription's auth secret is too short.");

  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const local =
    options.localKeys ??
    (await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]));
  const asPublic = new Uint8Array(await subtle.exportKey("raw", local.publicKey));

  const uaKey = await subtle.importKey(
    "raw",
    new Uint8Array(uaPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdhSecret = new Uint8Array(
    await subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256),
  );

  // RFC 8291 section 3.4: combine the ECDH secret with the auth secret...
  const keyInfo = concat(utf8("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  // ...then RFC 8188 derives the content key and nonce from it with the salt.
  const cek = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12);

  // One record, so it is the last: its padding delimiter is 2.
  const record = concat(plaintext, new Uint8Array([2]));
  const key = await subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, record),
  );

  const header = new Uint8Array(16 + 4 + 1);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.byteLength;
  return concat(header, asPublic, ciphertext);
}

async function hkdf(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  bytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await subtle.importKey("raw", new Uint8Array(ikm), "HKDF", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(salt), info: new Uint8Array(info) },
    key,
    bytes * 8,
  );
  return new Uint8Array(bits);
}

/** The JWK of an uncompressed P-256 point (0x04 || x || y), without its private part. */
export function pointToJwk(point: Uint8Array): Jwk {
  if (point.byteLength !== 65 || point[0] !== 4) {
    throw new Error("Not an uncompressed P-256 point.");
  }
  return {
    kty: "EC",
    crv: "P-256",
    x: toBase64url(point.subarray(1, 33)),
    y: toBase64url(point.subarray(33, 65)),
    ext: true,
  };
}
