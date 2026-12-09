// Signing in a device: sessions, pairing a new device from one already signed
// in, and passkeys. The shapes live here; their operations are in OPERATIONS.
import { z } from "zod";
import { MadeBy, Scope } from "./model.ts";

/** A session secret starts with this, so it is never mistaken for a token. */
export const SESSION_PREFIX = "sbs_";
/** A session unused for this many days no longer works. */
export const SESSION_IDLE_DAYS = 90;
/** How long a sign-in link and its short code last. */
export const PAIRING_MINUTES = 10;
/** The short code's alphabet: no 0, O, 1, I or L, which are easy to mix up. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** A name the person recognises, such as "Chrome on Android". */
export const DeviceLabel = z.string().trim().min(1).max(100);

/** Bytes as unpadded base64url, as WebAuthn values are sent. */
const Base64url = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/, "must be base64url without padding");

/** How a session was made. */
export const SessionVia = z.enum(["token", "pairing", "passkey"]);
export type SessionVia = z.infer<typeof SessionVia>;

/**
 * live    signed in and working
 * left    it signed itself out; listed only while devices or passkeys it made still work
 * lapsed  unused for SESSION_IDLE_DAYS; listed on the same terms
 */
export const SessionState = z.enum(["live", "left", "lapsed"]);
export type SessionState = z.infer<typeof SessionState>;

/** A signed-in browser. Its secret lives only in that browser's cookie. */
export const Session = z.object({
  id: z.number().int(),
  label: z.string(),
  scopes: z.array(Scope),
  /** Restricts it to projects matching this pattern, when the grant had one. */
  project: z.string().optional(),
  /** Restricts it to lanes, within the project, matching this pattern. */
  lane: z.string().optional(),
  via: SessionVia,
  state: SessionState,
  createdAt: z.string(),
  lastUsedAt: z.string(),
  /** True for the session that is asking. */
  current: z.boolean().optional(),
  madeBy: MadeBy,
  /** Live sessions and passkeys below it, however deep, that end if it is thrown out. */
  descendants: z.number().int().nonnegative(),
});
export type Session = z.infer<typeof Session>;

export const Passkey = z.object({
  id: z.number().int(),
  label: z.string(),
  /** What a sign-in with it may do: the scopes of the session that added it. */
  scopes: z.array(Scope),
  /** The project and lane limits of the session that added it, if any. */
  project: z.string().optional(),
  lane: z.string().optional(),
  createdAt: z.string(),
  lastUsedAt: z.string().optional(),
  madeBy: MadeBy,
  /** Live sessions and passkeys that would end with it if it were removed. */
  descendants: z.number().int().nonnegative(),
});
export type Passkey = z.infer<typeof Passkey>;

export const PairingInput = z
  .object({
    /** What the new device may do. Defaults to the caller's scopes without "ask". */
    scopes: z.array(Scope).min(1).optional(),
    /** A name for the new device. It can also name itself when it signs in. */
    label: DeviceLabel.optional(),
  })
  .optional();

export const Pairing = z.object({
  /** For typing by hand, as XXXX-XXXX. */
  code: z.string(),
  /** `<origin>/pair#<secret>`: open it, or scan it as a picture. */
  url: z.string(),
  expiresAt: z.string(),
});
export type Pairing = z.infer<typeof Pairing>;

/** What POST /api/pair takes: the link's secret or the short code. */
export const PairRequest = z.union([
  z.object({ secret: z.string().min(1).max(200), label: DeviceLabel.optional() }),
  z.object({ code: z.string().min(1).max(40), label: DeviceLabel.optional() }),
]);
export type PairRequest = z.infer<typeof PairRequest>;

const CredentialDescriptor = z.object({
  type: z.literal("public-key"),
  id: z.string(),
  transports: z.array(z.string()).optional(),
});

/**
 * PublicKeyCredentialCreationOptions with every buffer as base64url. Decode
 * `challenge`, `user.id` and each `excludeCredentials[].id` before passing it
 * to navigator.credentials.create({ publicKey }).
 */
export const PasskeyCreationOptions = z.object({
  challenge: z.string(),
  rp: z.object({ id: z.string(), name: z.string() }),
  user: z.object({ id: z.string(), name: z.string(), displayName: z.string() }),
  pubKeyCredParams: z.array(z.object({ type: z.literal("public-key"), alg: z.number().int() })),
  timeout: z.number().int(),
  attestation: z.literal("none"),
  authenticatorSelection: z.object({
    residentKey: z.literal("required"),
    requireResidentKey: z.literal(true),
    userVerification: z.literal("required"),
  }),
  excludeCredentials: z.array(CredentialDescriptor),
});
export type PasskeyCreationOptions = z.infer<typeof PasskeyCreationOptions>;

/** What the browser exposes after create(), every buffer as base64url. */
export const PasskeyRegistration = z.object({
  /** credential.rawId */
  credentialId: Base64url(1400),
  /** response.clientDataJSON */
  clientDataJSON: Base64url(4000),
  /** response.getAuthenticatorData() */
  authenticatorData: Base64url(4000),
  /** response.getPublicKey(): the key as SPKI. */
  publicKey: Base64url(2000),
  /** response.getPublicKeyAlgorithm(): -7 (ES256), -257 (RS256) or -8 (Ed25519). */
  publicKeyAlgorithm: z.number().int(),
  /** response.getTransports() */
  transports: z.array(z.string().max(32)).max(10).optional(),
  label: DeviceLabel.optional(),
});
export type PasskeyRegistration = z.infer<typeof PasskeyRegistration>;

/**
 * PublicKeyCredentialRequestOptions with the challenge as base64url. An empty
 * `allowCredentials` lets the browser offer any passkey it holds for the site.
 */
export const PasskeyRequestOptions = z.object({
  challenge: z.string(),
  rpId: z.string(),
  timeout: z.number().int(),
  userVerification: z.literal("required"),
  allowCredentials: z.array(CredentialDescriptor),
});
export type PasskeyRequestOptions = z.infer<typeof PasskeyRequestOptions>;

/** What the browser exposes after get(), every buffer as base64url. */
export const PasskeyAssertion = z.object({
  /** credential.rawId */
  credentialId: Base64url(1400),
  clientDataJSON: Base64url(4000),
  authenticatorData: Base64url(4000),
  signature: Base64url(1000),
  label: DeviceLabel.optional(),
});
export type PasskeyAssertion = z.infer<typeof PasskeyAssertion>;

/**
 * Operations the server answers itself, because they need the request's
 * address or Web Crypto. The core implements every other operation.
 */
export const SERVER_OPERATIONS = ["passkeyRegisterOptions", "passkeyRegister"] as const;
export type ServerOperationName = (typeof SERVER_OPERATIONS)[number];

/** Upper-case with every separator removed: what a typed code is compared as. */
export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^0-9A-Z]/g, "");
}
