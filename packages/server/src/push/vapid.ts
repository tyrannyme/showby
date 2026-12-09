// RFC 8292 VAPID: the server proves to a push service which key it holds, with
// an ES256 JWT signed by Web Crypto.
import { concat, fromBase64url, toBase64url, utf8 } from "./bytes.ts";
import { type Jwk, subtle } from "./webcrypto.ts";
import { pointToJwk } from "./encrypt.ts";

/** What the core stores: the public key for browsers, the private key as a JWK. */
export interface VapidKeys {
  /** Uncompressed P-256 point, base64url: what pushManager.subscribe takes. */
  publicKey: string;
  privateJwk: Jwk;
}

/** Push services refuse a token that lives longer than 24 hours. */
export const VAPID_LIFETIME_SECONDS = 12 * 60 * 60;

const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const;

export async function generateVapidKeys(): Promise<VapidKeys> {
  const pair = await subtle.generateKey(ECDSA, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await subtle.exportKey("jwk", pair.privateKey);
  return { publicKey: toBase64url(publicKey), privateJwk };
}

/**
 * The Authorization header for one push service. `aud` is the endpoint's
 * origin; `sub`, when given, must be a mailto: or https: URL.
 */
export async function vapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  options: { sub?: string; now: Date },
): Promise<string> {
  const claims: Record<string, string | number> = {
    aud: new URL(endpoint).origin,
    exp: Math.floor(options.now.getTime() / 1000) + VAPID_LIFETIME_SECONDS,
  };
  if (options.sub) claims.sub = options.sub;
  const signing = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const key = await subtle.importKey("jwk", keys.privateJwk, ECDSA, false, ["sign"]);
  // Web Crypto signs ECDSA as r || s, which is exactly JWS's ES256 form.
  const signature = new Uint8Array(
    await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(signing)),
  );
  return `vapid t=${signing}.${toBase64url(signature)}, k=${keys.publicKey}`;
}

/** Check a VAPID header against its own public key. For tests and diagnosis. */
export async function verifyVapid(
  header: string,
): Promise<{ valid: boolean; claims: Record<string, unknown> }> {
  const match = /^vapid t=([^,\s]+),\s*k=(\S+)$/.exec(header);
  if (!match) return { valid: false, claims: {} };
  const [head = "", body = "", signature = ""] = match[1]!.split(".");
  const key = await subtle.importKey("jwk", pointToJwk(fromBase64url(match[2]!)), ECDSA, false, [
    "verify",
  ]);
  const valid = await subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    concat(fromBase64url(signature)),
    concat(utf8(`${head}.${body}`)),
  );
  const claims = JSON.parse(new TextDecoder().decode(fromBase64url(body))) as Record<
    string,
    unknown
  >;
  return { valid, claims };
}

function part(value: unknown): string {
  return toBase64url(utf8(JSON.stringify(value)));
}
