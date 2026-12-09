// Passkeys in this browser: sign in with one, add one. The conversions
// and the words live in webauthn.ts; this hands them to the browser.
import type { Me, Passkey } from "@showby/protocol";
import { client } from "./client.ts";
import { deviceLabel } from "./device.ts";
import {
  assertionFrom,
  type CreatedCredential,
  creationOptions,
  type GotCredential,
  PasskeyFailure,
  type PasskeySupport,
  passkeySupport,
  registrationFrom,
  requestOptions,
} from "./webauthn.ts";

/** The name this device gives itself, such as "Chrome on Android". It can be renamed later. */
export function thisDeviceLabel(): string {
  return deviceLabel(navigator.userAgent, navigator.maxTouchPoints);
}

/** Whether passkeys can be used on this page, and if not, why. */
export function passkeysHere(): PasskeySupport {
  return passkeySupport({
    api: typeof PublicKeyCredential === "function" && !!navigator.credentials,
    secure: isSecureContext,
    hostname: location.hostname,
  });
}

/** Ask the browser for a passkey for this address and sign in with it. */
export async function signInWithPasskey(): Promise<Me> {
  const options = await client.passkeyOptions();
  const credential: unknown = await navigator.credentials.get({
    publicKey: requestOptions(options),
  });
  if (!credential) throw new PasskeyFailure("cancelled", "No passkey was used.");
  return client.passkeySignIn(assertionFrom(credential as GotCredential, thisDeviceLabel()));
}

/** Make a passkey on this device for this address, and store it. */
export async function addPasskey(): Promise<Passkey> {
  const options = await client.passkeyRegisterOptions();
  const credential: unknown = await navigator.credentials.create({
    publicKey: creationOptions(options),
  });
  if (!credential) throw new PasskeyFailure("cancelled", "No passkey was added.");
  return client.passkeyRegister(
    registrationFrom(credential as CreatedCredential, thisDeviceLabel()),
  );
}
