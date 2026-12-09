// The slice of Web Crypto that Web Push uses, typed once. Bun's and
// Cloudflare's type definitions of `crypto.subtle` differ in detail, and the
// same code must check against both, so it goes through this.

/** A JSON Web Key for P-256, as Web Crypto imports and exports it. */
export interface Jwk {
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  d?: string;
  ext?: boolean;
  key_ops?: string[];
}

/** A key Web Crypto made or imported; opaque here. */
export interface Key {
  readonly type: string;
}

export interface KeyPair {
  publicKey: Key;
  privateKey: Key;
}

type Bytes = ArrayBuffer | Uint8Array;
type Algorithm = string | Record<string, unknown>;

export interface Subtle {
  importKey(
    format: "raw" | "jwk",
    data: Bytes | Jwk,
    algorithm: Algorithm,
    extractable: boolean,
    usages: string[],
  ): Promise<Key>;
  exportKey(format: "raw", key: Key): Promise<ArrayBuffer>;
  exportKey(format: "jwk", key: Key): Promise<Jwk>;
  generateKey(algorithm: Algorithm, extractable: boolean, usages: string[]): Promise<KeyPair>;
  deriveBits(algorithm: Algorithm, key: Key, length: number): Promise<ArrayBuffer>;
  encrypt(algorithm: Algorithm, key: Key, data: Bytes): Promise<ArrayBuffer>;
  decrypt(algorithm: Algorithm, key: Key, data: Bytes): Promise<ArrayBuffer>;
  sign(algorithm: Algorithm, key: Key, data: Bytes): Promise<ArrayBuffer>;
  verify(algorithm: Algorithm, key: Key, signature: Bytes, data: Bytes): Promise<boolean>;
}

export const subtle = crypto.subtle as unknown as Subtle;
