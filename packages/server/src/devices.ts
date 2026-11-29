// Signing in a device: the session cookie, sign-in links and codes, and
// passkeys. The core stores; this checks what needs the request's address or
// Web Crypto, and sets the cookie.
import type { Core, SignedIn } from "@showby/core";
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

export interface DeviceContext {
  core: Core;
  open: boolean;
  readJson(request: Request): Promise<unknown>;
  isHttps(request: Request): boolean;
  me(actor: Actor): Me;
  /** Something changed in the record: tell the waiters. */
  changed(): void;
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

/**
 * The host the request came to, as the browser sees it. Behind a proxy in
 * remote mode, X-Forwarded-Host; in open mode a header like that is ignored.
 */
export function publicHost(request: Request, open: boolean): string {
  const forwarded = open
    ? undefined
    : request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwarded || request.headers.get("host") || safeUrl(request.url)?.host || "";
  return host.toLowerCase();
}

function safeUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** The host name without its port: the relying party id. */
function hostName(host: string): string {
  if (host.startsWith("[")) return host.slice(0, host.indexOf("]") + 1);
  return host.split(":")[0] ?? host;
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

export function mountDevices(app: Hono, ctx: DeviceContext) {
  const { core } = ctx;

  /**
   * The page's origin. The browser's Origin header gives the scheme, but only
   * when it names the very host the request came to; otherwise the scheme is
   * worked out as for the cookie.
   */
  function origin(request: Request): string {
    const host = publicHost(request, ctx.open);
    const header = safeUrl(request.headers.get("origin") ?? "");
    if (header && header.host.toLowerCase() === host) return header.origin;
    return `${ctx.isHttps(request) ? "https" : "http"}://${host}`;
  }

  function signedIn(made: SignedIn, request: Request): Response {
    return Response.json(ctx.me(made.actor), {
      headers: { "Set-Cookie": sessionCookie(made.secret, ctx.isHttps(request)) },
    });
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
    const label = body.label;
    const made = core.redeemPairing(body, label, deviceLabel(request.headers.get("user-agent")));
    if (!made) throw unusableCode();
    ctx.changed();
    return signedIn(made, request);
  });

  app.post("/api/passkey/options", async (c) => {
    refuseInOpenMode(ctx.open);
    const request = c.req.raw;
    await ctx.readJson(request);
    const options: PasskeyRequestOptions = {
      challenge: core.passkeyChallenge("get"),
      rpId: hostName(publicHost(request, ctx.open)),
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
      const challenge = readClientData(clientDataJSON, "webauthn.get", origin(request));
      // Spend the challenge before anything else, so each one is tried once.
      if (!core.takeChallenge(challenge, "get")) throw unusablePasskey();
      const stored = core.passkeyFor(body.credentialId);
      if (!stored) throw unusablePasskey();
      const authenticatorData = fromBase64url(body.authenticatorData);
      const data = readAuthenticatorData(authenticatorData);
      await checkAuthenticatorData(data, hostName(publicHost(request, ctx.open)));
      const key = await importPublicKey(fromBase64url(stored.publicKey), stored.algorithm);
      await verifySignature(
        key,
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
      challenge: core.passkeyChallenge("create", actor),
      rp: { id: hostName(publicHost(request, ctx.open)), name: "Showby" },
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
   * could be learned from the attestation object.
   */
  async function passkeyRegister(actor: Actor, input: unknown, request: Request) {
    const body = OPERATIONS.passkeyRegister.input.parse(input) as PasskeyRegistration;
    let clientDataJSON: Uint8Array<ArrayBuffer>;
    let challenge: string;
    try {
      clientDataJSON = fromBase64url(body.clientDataJSON);
      challenge = readClientData(clientDataJSON, "webauthn.create", origin(request));
    } catch (error) {
      throw refuse(error instanceof Error ? error.message : "its client data is not right");
    }
    if (!core.takeChallenge(challenge, "create", actor)) {
      throw refuse("its challenge was not issued to this device, was used, or ran out");
    }
    try {
      const data = readAuthenticatorData(fromBase64url(body.authenticatorData));
      await checkAuthenticatorData(data, hostName(publicHost(request, ctx.open)));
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

    /** A pairing's path made into a link at the address the caller used. */
    pairingUrl(path: string, request: Request): string {
      return origin(request) + path;
    },

    origin,
    labelFor,
    signedIn,
    refuseInOpenMode: () => refuseInOpenMode(ctx.open),
  };
}
