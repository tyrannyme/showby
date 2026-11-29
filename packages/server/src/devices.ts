// Signing in a device: the session cookie, sign-in links and codes, and
// passkeys. The core stores; this checks what needs the request's address or
// Web Crypto, and sets the cookie.
import { type Core, parentOf, type SignedIn } from "@showby/core";
import {
  type Actor,
  type Me,
  OPERATIONS,
  PairRequest,
  PasskeyAssertion,
  type PasskeyCreationOptions,
  PasskeyRegistration,
  type PasskeyRequestOptions,
  permits,
  scopesOf,
  SESSION_COOKIE,
  type ServerOperationName,
  ShowbyError,
} from "@showby/protocol";
import type { Hono } from "hono";
import {
  ALGORITHMS,
  checkAuthenticatorData,
  equalBytes,
  fromBase64url,
  importPublicKey,
  readAuthenticatorData,
  readClientData,
  toBase64url,
  verifySignature,
} from "./webauthn.ts";

/** Browsers keep a cookie at most 400 days; a session lapses sooner, after 90 unused. */
const COOKIE_MAX_AGE = 400 * 24 * 60 * 60;
const PASSKEY_TIMEOUT_MS = 5 * 60 * 1000;
/** How long a passkey challenge may be used. */
export const CHALLENGE_MS = 5 * 60 * 1000;

export interface DeviceContext {
  core: Core;
  open: boolean;
  readJson(request: Request): Promise<unknown>;
  isHttps(request: Request): boolean;
  me(actor: Actor): Me;
  /** Something changed in the record: tell the waiters. */
  changed(): void;
  /** A session may have ended (a cap gave way): the host checks its sockets. */
  ended(): void;
  /** The copy's public origin (SHOWBY_ORIGIN), normalised, when set. */
  publicOrigin?: string;
  now(): Date;
}

export function sessionCookie(secret: string, secure: boolean): string {
  const flag = secure ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(secret)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}${flag}`;
}

export function clearedCookie(secure: boolean): string {
  const flag = secure ? "; Secure" : "";
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${flag}`;
}

/** A name for a device from its User-Agent, such as "Chrome on Android". */
export function deviceLabel(userAgent: string | null): string {
  const ua = userAgent ?? "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\/|FxiOS\//.test(ua)
      ? "Firefox"
      : /Chrome\/|CriOS\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : null;
  const system = /Android/.test(ua)
    ? "Android"
    : /iPhone/.test(ua)
      ? "iPhone"
      : /iPad/.test(ua)
        ? "iPad"
        : /Mac OS X|Macintosh/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : /CrOS/.test(ua)
              ? "ChromeOS"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "A browser";
}

function safeUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** A public origin as configured, such as "https://showby.example", or a refusal. */
export function normalizeOrigin(value: string): string {
  const url = safeUrl(value.trim());
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new Error(
      `SHOWBY_ORIGIN must be the address the page is opened at, such as https://showby.example; "${value}" is not one.`,
    );
  }
  return url.origin;
}

const unusablePasskey = () =>
  new ShowbyError("unauthorized", "That passkey did not sign you in.", {
    hint: "Try again, or sign in with a code from a device that is already signed in.",
  });

const unusableCode = () =>
  new ShowbyError("unauthorized", "That code or link did not work.", {
    hint: "Make a new one on a device that is signed in (showby signin, or Settings → Devices), and use it within 10 minutes.",
  });

/** The device's own name for itself, or one made from its User-Agent. */
function labelFor(request: Request, given: string | undefined): string {
  return given ?? deviceLabel(request.headers.get("user-agent"));
}

function refuse(why: string): ShowbyError {
  return new ShowbyError("invalid", `The passkey was not added: ${why}.`, {
    hint: "Try adding it again from this page.",
  });
}

function refuseInOpenMode(open: boolean) {
  if (open) {
    throw new ShowbyError("invalid", "This Showby is in open mode, so nothing needs signing in.", {
      hint: "Run it with --remote and SHOWBY_PERSON_TOKEN set to sign in other devices.",
    });
  }
}

function parseOrInvalid<T>(
  schema: { safeParse(v: unknown): { success: boolean; data?: T } },
  value: unknown,
  what: string,
): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ShowbyError("invalid", `Send ${what}.`);
  return result.data as T;
}

/** The relying party id for an origin: its host name, without the port. */
function rpIdOf(pageOrigin: string): string {
  return safeUrl(pageOrigin)?.hostname ?? "";
}

function signed(kind: string, binding: string, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const label = new TextEncoder().encode(`${kind}\n${binding}\n`);
  const message = new Uint8Array(label.length + body.length);
  message.set(label);
  message.set(body, label.length);
  return message;
}

const NONCE_BYTES = 16;
const MAC_BYTES = 32;

export function mountDevices(app: Hono, ctx: DeviceContext) {
  const { core } = ctx;

  /**
   * The page's origin. SHOWBY_ORIGIN when it is set. Otherwise the Host
   * header, never X-Forwarded-Host, with the scheme from the browser's Origin
   * header when that names the same host, or else as for the cookie.
   */
  function origin(request: Request): string {
    if (ctx.publicOrigin) return ctx.publicOrigin;
    const host = (request.headers.get("host") ?? safeUrl(request.url)?.host ?? "").toLowerCase();
    const header = safeUrl(request.headers.get("origin") ?? "");
    if (header && header.host.toLowerCase() === host) return header.origin;
    return `${ctx.isHttps(request) ? "https" : "http"}://${host}`;
  }

  function signedIn(made: SignedIn, request: Request): Response {
    ctx.ended();
    return Response.json(ctx.me(made.actor), {
      headers: { "Set-Cookie": sessionCookie(made.secret, ctx.isHttps(request)) },
    });
  }

  // Challenges are stateless: a nonce and an expiry, signed with a key kept
  // in the core. Making one writes nothing, so nobody can flush them; a used
  // one is remembered only when a verify call spends it.
  let hmacKey: Promise<CryptoKey> | undefined;
  function key(): Promise<CryptoKey> {
    hmacKey ??= crypto.subtle.importKey(
      "raw",
      fromBase64url(core.challengeKey()),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );
    return hmacKey;
  }

  async function makeChallenge(kind: "get" | "create", binding: string): Promise<string> {
    const body = new Uint8Array(NONCE_BYTES + 8);
    body.set(crypto.getRandomValues(new Uint8Array(NONCE_BYTES)));
    new DataView(body.buffer).setBigUint64(NONCE_BYTES, BigInt(ctx.now().getTime() + CHALLENGE_MS));
    const mac = new Uint8Array(
      await crypto.subtle.sign("HMAC", await key(), signed(kind, binding, body)),
    );
    const out = new Uint8Array(body.length + MAC_BYTES);
    out.set(body);
    out.set(mac, body.length);
    return toBase64url(out);
  }

  /** True once for a challenge this server made for `kind` and `binding`, before it expires. */
  /** A challenge this server made for `kind` and `binding`, not yet expired: its nonce, or null. Writes nothing. */
  async function readChallenge(
    challenge: string,
    kind: "get" | "create",
    binding: string,
  ): Promise<{ nonce: string; expires: string } | null> {
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = fromBase64url(challenge);
    } catch {
      return null;
    }
    if (bytes.length !== NONCE_BYTES + 8 + MAC_BYTES) return null;
    const body = bytes.slice(0, NONCE_BYTES + 8);
    const mac = bytes.slice(NONCE_BYTES + 8);
    const message = signed(kind, binding, body);
    if (!(await crypto.subtle.verify("HMAC", await key(), mac, message))) return null;
    const expires = Number(new DataView(body.buffer).getBigUint64(NONCE_BYTES));
    if (!(expires > ctx.now().getTime())) return null;
    return {
      nonce: toBase64url(body.slice(0, NONCE_BYTES)),
      expires: new Date(expires).toISOString(),
    };
  }

  /** True once for a challenge this server made for `kind` and `binding`, before it expires. */
  async function spendChallenge(
    challenge: string,
    kind: "get" | "create",
    binding: string,
  ): Promise<boolean> {
    const read = await readChallenge(challenge, kind, binding);
    return read !== null && core.spendChallenge(read.nonce, read.expires);
  }

  // A sign-in link's secret or a short code. Needs no sign-in, so every
  // failure is answered alike and a wrong code counts against all codes.
  app.post("/api/pair", async (c) => {
    refuseInOpenMode(ctx.open);
    const request = c.req.raw;
    const body = parseOrInvalid<PairRequest>(
      PairRequest,
      await ctx.readJson(request),
      "{ secret } from a sign-in link, or { code }",
    );
    const made = core.redeemPairing(
      body,
      body.label,
      deviceLabel(request.headers.get("user-agent")),
    );
    if (!made) throw unusableCode();
    ctx.changed();
    return signedIn(made, request);
  });

  app.post("/api/passkey/options", async (c) => {
    refuseInOpenMode(ctx.open);
    const request = c.req.raw;
    await ctx.readJson(request);
    const options: PasskeyRequestOptions = {
      challenge: await makeChallenge("get", ""),
      rpId: rpIdOf(origin(request)),
      timeout: PASSKEY_TIMEOUT_MS,
      userVerification: "required",
      allowCredentials: [],
    };
    return Response.json(options);
  });

  app.post("/api/passkey/verify", async (c) => {
    refuseInOpenMode(ctx.open);
    const request = c.req.raw;
    const body = parseOrInvalid<PasskeyAssertion>(
      PasskeyAssertion,
      await ctx.readJson(request),
      "the passkey's credentialId, clientDataJSON, authenticatorData and signature, as base64url",
    );
    let made: SignedIn | null = null;
    try {
      const clientDataJSON = fromBase64url(body.clientDataJSON);
      const stored = core.passkeyFor(body.credentialId);
      // A passkey works only at the exact origin it was added at (and, when
      // SHOWBY_ORIGIN is set, only there), whatever the request's headers say.
      const expected = stored?.origin ?? origin(request);
      const challenge = readClientData(clientDataJSON, "webauthn.get", expected);
      // The challenge's signature is checked for every caller alike, but it is
      // marked spent, which writes a row, only for a credential that exists:
      // a stranger's guesses write nothing.
      const read = await readChallenge(challenge, "get", "");
      if (!read || !stored) throw unusablePasskey();
      if (!core.spendChallenge(read.nonce, read.expires)) throw unusablePasskey();
      if (ctx.publicOrigin && stored.origin !== ctx.publicOrigin) throw unusablePasskey();
      const authenticatorData = fromBase64url(body.authenticatorData);
      const data = readAuthenticatorData(authenticatorData);
      await checkAuthenticatorData(data, stored.rpId);
      const publicKey = await importPublicKey(fromBase64url(stored.publicKey), stored.algorithm);
      await verifySignature(
        publicKey,
        stored.algorithm,
        authenticatorData,
        clientDataJSON,
        fromBase64url(body.signature),
      );
      made = core.passkeySignIn(stored.id, data.signCount, labelFor(request, body.label));
    } catch {
      made = null;
    }
    if (!made) throw unusablePasskey();
    return signedIn(made, request);
  });

  async function passkeyRegisterOptions(
    actor: Actor,
    request: Request,
  ): Promise<PasskeyCreationOptions> {
    return {
      challenge: await makeChallenge("create", parentOf(actor)),
      rp: { id: rpIdOf(origin(request)), name: "Showby" },
      user: { id: core.passkeyUserId(), name: "showby", displayName: "Showby" },
      pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: "public-key" as const, alg })),
      timeout: PASSKEY_TIMEOUT_MS,
      attestation: "none",
      authenticatorSelection: {
        residentKey: "required",
        requireResidentKey: true,
        userVerification: "required",
      },
      excludeCredentials: core.passkeyCredentials().map((each) => ({
        type: "public-key" as const,
        id: each.id,
        transports: each.transports,
      })),
    };
  }

  /**
   * The browser's public key is taken as it says, which is safe here: the
   * browser registering it is already signed in with at least the scopes the
   * passkey will grant, and no attestation is asked for, so nothing more
   * could be learned from the attestation object. The origin it is added at
   * is the person's real one for the same reason, and the passkey is bound to
   * it.
   */
  async function passkeyRegister(actor: Actor, input: unknown, request: Request) {
    const body = OPERATIONS.passkeyRegister.input.parse(input) as PasskeyRegistration;
    const pageOrigin = origin(request);
    const rpId = rpIdOf(pageOrigin);
    let clientDataJSON: Uint8Array<ArrayBuffer>;
    let challenge: string;
    try {
      clientDataJSON = fromBase64url(body.clientDataJSON);
      challenge = readClientData(clientDataJSON, "webauthn.create", pageOrigin);
    } catch (error) {
      throw refuse(error instanceof Error ? error.message : "its client data is not right");
    }
    if (!(await spendChallenge(challenge, "create", parentOf(actor)))) {
      throw refuse("its challenge was not made for this device, was used, or ran out");
    }
    try {
      const data = readAuthenticatorData(fromBase64url(body.authenticatorData));
      await checkAuthenticatorData(data, rpId);
      const credentialId = fromBase64url(body.credentialId);
      if (!data.credentialId || !equalBytes(data.credentialId, credentialId)) {
        throw new Error("the credential id does not match the authenticator data");
      }
      await importPublicKey(fromBase64url(body.publicKey), body.publicKeyAlgorithm);
      return core.addPasskey(actor, {
        credentialId: toBase64url(credentialId),
        publicKey: body.publicKey,
        algorithm: body.publicKeyAlgorithm,
        transports: body.transports ?? [],
        label: labelFor(request, body.label),
        signCount: data.signCount,
        origin: pageOrigin,
        rpId,
      });
    } catch (error) {
      if (error instanceof ShowbyError) throw error;
      throw refuse(error instanceof Error ? error.message : "it did not check out");
    }
  }

  return {
    /** Answer an operation the core leaves to the server. */
    async serverOperation(
      name: ServerOperationName,
      actor: Actor,
      input: unknown,
      request: Request,
    ): Promise<unknown> {
      refuseInOpenMode(ctx.open);
      const scope = OPERATIONS[name].scope;
      if (!permits(scope, actor.scopes)) {
        throw new ShowbyError(
          "forbidden",
          `This may not call ${name}: that needs the ${scopesOf(scope).join(" or ")} scope.`,
          { hint: "Add a passkey from a device signed in as the person." },
        );
      }
      if (name === "passkeyRegisterOptions") return passkeyRegisterOptions(actor, request);
      return passkeyRegister(actor, input, request);
    },

    /** A pairing's path made into a link at the page's origin. */
    pairingUrl(path: string, request: Request): string {
      return origin(request) + path;
    },

    origin,
    labelFor,
    signedIn,
    refuseInOpenMode: () => refuseInOpenMode(ctx.open),
  };
}
