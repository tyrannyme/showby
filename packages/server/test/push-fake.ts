// A fake push service, standing in for FCM, Mozilla's or Apple's: it holds
// browsers' private keys, decrypts what it receives as a browser would, and
// answers with whatever status a test sets for an endpoint.
import type { PushPayload, PushSubscriptionInput } from "@showby/protocol";
import { concat, toBase64url, utf8 } from "../src/push/bytes.ts";
import { verifyVapid } from "../src/push/vapid.ts";

export interface Received {
  endpoint: string;
  headers: Record<string, string>;
  payload: PushPayload;
  /** The VAPID claims, already checked against the key in the header. */
  claims: Record<string, unknown>;
}

interface Browser {
  keys: CryptoKeyPair;
  publicKey: Uint8Array;
  auth: Uint8Array;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) {
  const key = await crypto.subtle.importKey("raw", concat(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: concat(salt), info: concat(info) },
      key,
      bytes * 8,
    ),
  );
}

export function pushService() {
  const browsers = new Map<string, Browser>();
  const statuses = new Map<string, number[]>();
  const received: Received[] = [];
  let count = 0;

  async function decrypt(browser: Browser, body: Uint8Array): Promise<Uint8Array> {
    const salt = body.subarray(0, 16);
    const idLength = body[20]!;
    const asPublic = body.subarray(21, 21 + idLength);
    const ciphertext = body.subarray(21 + idLength);
    const asKey = await crypto.subtle.importKey(
      "raw",
      concat(asPublic),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    const ecdh = new Uint8Array(
      await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, browser.keys.privateKey, 256),
    );
    const info = concat(utf8("WebPush: info\0"), browser.publicKey, asPublic);
    const ikm = await hkdf(browser.auth, ecdh, info, 32);
    const cek = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
    const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12);
    const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, concat(ciphertext)),
    );
    let end = plain.length - 1;
    while (end > 0 && plain[end] === 0) end--;
    if (plain[end] !== 2) throw new Error("the last record's delimiter is not 2");
    return plain.subarray(0, end);
  }

  return {
    received,
    /** A browser subscribing: a new key pair, auth secret and endpoint. */
    async subscribe(label?: string): Promise<PushSubscriptionInput> {
      const keys = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
        "deriveBits",
      ])) as CryptoKeyPair;
      const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
      const auth = crypto.getRandomValues(new Uint8Array(16));
      const endpoint = `https://push.example.net/send/${++count}`;
      browsers.set(endpoint, { keys, publicKey, auth });
      return {
        endpoint,
        keys: { p256dh: toBase64url(publicKey), auth: toBase64url(auth) },
        label,
      };
    },
    /** The statuses to answer for an endpoint, one per message; 201 once they run out. 0 never answers. */
    answer(endpoint: string, ...status: number[]) {
      statuses.set(endpoint, status);
    },
    to(endpoint: string): Received[] {
      return received.filter((each) => each.endpoint === endpoint);
    },
    async fetch(request: Request): Promise<Response> {
      const status = statuses.get(request.url)?.shift() ?? 201;
      if (status === 0) {
        // Holds the request open until the sender gives up on it.
        return new Promise((_, reject) => {
          request.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      if (status !== 201) return new Response(null, { status });
      const browser = browsers.get(request.url);
      if (!browser) return new Response(null, { status: 404 });
      const authorization = request.headers.get("authorization") ?? "";
      const { valid, claims } = await verifyVapid(authorization);
      if (!valid || claims.aud !== new URL(request.url).origin) {
        return new Response(null, { status: 403 });
      }
      const body = new Uint8Array(await request.arrayBuffer());
      const payload = JSON.parse(new TextDecoder().decode(await decrypt(browser, body)));
      received.push({
        endpoint: request.url,
        headers: Object.fromEntries(request.headers),
        payload,
        claims,
      });
      return new Response(null, { status: 201 });
    },
  };
}
