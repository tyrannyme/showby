// Passkeys on the page (D2): the server's options as the browser wants them,
// the browser's answer as the server wants it, and what to say when it fails.
// Every buffer travels as base64url without padding. Pure, apart from the
// facts it is handed, so it is tested without a browser.
import {
  type PasskeyAssertion,
  type PasskeyCreationOptions,
  type PasskeyRegistration,
  type PasskeyRequestOptions,
  ShowbyError,
} from "@showby/protocol";

type Bytes = ArrayBuffer | ArrayBufferView;

function view(bytes: Bytes): Uint8Array {
  return bytes instanceof ArrayBuffer
    ? new Uint8Array(bytes)
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function toBase64url(bytes: Bytes): string {
  let binary = "";
  for (const byte of view(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text))
    throw new Error("The server sent a value that is not base64url.");
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** The server's options for adding a passkey, ready for navigator.credentials.create. */
export function creationOptions(
  options: PasskeyCreationOptions,
): PublicKeyCredentialCreationOptions {
  return {
    challenge: fromBase64url(options.challenge),
    rp: { id: options.rp.id, name: options.rp.name },
    user: {
      id: fromBase64url(options.user.id),
      name: options.user.name,
      displayName: options.user.displayName,
    },
    pubKeyCredParams: options.pubKeyCredParams.map((param) => ({
      type: param.type,
      alg: param.alg,
    })),
    timeout: options.timeout,
    attestation: options.attestation,
    authenticatorSelection: { ...options.authenticatorSelection },
    excludeCredentials: options.excludeCredentials.map((each) => ({
      type: each.type,
      id: fromBase64url(each.id),
      ...(each.transports ? { transports: each.transports as AuthenticatorTransport[] } : {}),
    })),
  };
}

/** The server's options for signing in, ready for navigator.credentials.get. */
export function requestOptions(options: PasskeyRequestOptions): PublicKeyCredentialRequestOptions {
  return {
    challenge: fromBase64url(options.challenge),
    rpId: options.rpId,
    timeout: options.timeout,
    userVerification: options.userVerification,
    allowCredentials: options.allowCredentials.map((each) => ({
      type: each.type,
      id: fromBase64url(each.id),
      ...(each.transports ? { transports: each.transports as AuthenticatorTransport[] } : {}),
    })),
  };
}

/** The parts of what navigator.credentials.create gives that the server reads. */
export interface CreatedCredential {
  rawId: ArrayBuffer;
  response: {
    clientDataJSON: ArrayBuffer;
    getAuthenticatorData(): ArrayBuffer;
    getPublicKey(): ArrayBuffer | null;
    getPublicKeyAlgorithm(): number;
    getTransports?(): string[];
  };
}

/** The parts of what navigator.credentials.get gives that the server reads. */
export interface GotCredential {
  rawId: ArrayBuffer;
  response: { clientDataJSON: ArrayBuffer; authenticatorData: ArrayBuffer; signature: ArrayBuffer };
}

export function registrationFrom(
  credential: CreatedCredential,
  label?: string,
): PasskeyRegistration {
  const { response } = credential;
  const publicKey = response.getPublicKey();
  if (!publicKey) {
    throw new PasskeyFailure(
      "unsupported",
      "This device made a kind of key the browser cannot hand over, so the passkey was not added.",
    );
  }
  const transports = response.getTransports?.() ?? [];
  return {
    credentialId: toBase64url(credential.rawId),
    clientDataJSON: toBase64url(response.clientDataJSON),
    authenticatorData: toBase64url(response.getAuthenticatorData()),
    publicKey: toBase64url(publicKey),
    publicKeyAlgorithm: response.getPublicKeyAlgorithm(),
    ...(transports.length > 0 ? { transports } : {}),
    ...(label ? { label } : {}),
  };
}

export function assertionFrom(credential: GotCredential, label?: string): PasskeyAssertion {
  const { response } = credential;
  return {
    credentialId: toBase64url(credential.rawId),
    clientDataJSON: toBase64url(response.clientDataJSON),
    authenticatorData: toBase64url(response.authenticatorData),
    signature: toBase64url(response.signature),
    ...(label ? { label } : {}),
  };
}

/** Whether passkeys can be used here, and if not, why. */
export type PasskeySupport =
  | "ok"
  /** The browser has no Web Authentication. */
  | "unsupported"
  /** Plain http away from localhost: the browser turns passkeys off. */
  | "insecure"
  /** Opened at a number address: a passkey needs a name to belong to. */
  | "ip-address";

export function passkeySupport(facts: {
  api: boolean;
  secure: boolean;
  hostname: string;
}): PasskeySupport {
  if (!facts.secure) return "insecure";
  if (!facts.api) return "unsupported";
  const host = facts.hostname.replace(/^\[|\]$/g, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) return "ip-address";
  return "ok";
}

/** Plain words for why passkeys cannot be used here. */
export function supportWords(support: PasskeySupport): string | null {
  switch (support) {
    case "insecure":
      return "Passkeys need a secure address: HTTPS, or localhost on the machine running Showby. This page is on plain http.";
    case "unsupported":
      return "This browser cannot use passkeys. Try a current Chrome, Edge, Firefox or Safari.";
    case "ip-address":
      return "Passkeys need an address with a name, such as localhost or a domain, not a number address. Open Showby at its name to use them.";
    default:
      return null;
  }
}

export type PasskeyProblemKind =
  /** The person closed the browser's prompt, or it timed out. Nothing alarming. */
  | "cancelled"
  /** The server does not know the passkey the browser offered. */
  | "none-here"
  | "unsupported"
  /** The browser refused the address. */
  | "wrong-address"
  /** Adding: this device already holds a passkey for this Showby. */
  | "already"
  | "failed";

export class PasskeyFailure extends Error {
  override name = "PasskeyFailure";
  constructor(
    readonly kind: PasskeyProblemKind,
    message: string,
  ) {
    super(message);
  }
}

export const NO_PASSKEY_HERE =
  "No passkey for this address yet: use a code from a device that is signed in.";

/**
 * What to say when signing in or adding a passkey fails. The browser answers
 * NotAllowedError both when the person cancels and when it holds no passkey
 * for the address, so that one is told quietly, with the way forward.
 */
export function passkeyProblem(
  error: unknown,
  during: "sign-in" | "add",
): { kind: PasskeyProblemKind; message: string } {
  if (error instanceof PasskeyFailure) return { kind: error.kind, message: error.message };
  if (error instanceof ShowbyError) {
    if (during === "sign-in" && error.code === "unauthorized") {
      return { kind: "none-here", message: NO_PASSKEY_HERE };
    }
    return {
      kind: "failed",
      message: error.hint ? `${error.message} ${error.hint}` : error.message,
    };
  }
  const name = (error as { name?: unknown } | null)?.name;
  switch (name) {
    case "NotAllowedError":
    case "AbortError":
      return {
        kind: "cancelled",
        message:
          during === "sign-in"
            ? "No passkey was used. If this device has none for this address yet, use a code from a device that is signed in."
            : "No passkey was added.",
      };
    case "InvalidStateError":
      return during === "add"
        ? { kind: "already", message: "This device already has a passkey for this Showby." }
        : { kind: "failed", message: "The browser could not use the passkey. Try again." };
    case "NotSupportedError":
      return {
        kind: "unsupported",
        message: "This browser or device cannot make or use this kind of passkey.",
      };
    case "SecurityError":
      return {
        kind: "wrong-address",
        message:
          "The browser refused passkeys at this address. They need a secure address with a name: HTTPS, or localhost.",
      };
    default:
      return {
        kind: "failed",
        message: error instanceof Error ? error.message : "The passkey did not work. Try again.",
      };
  }
}
