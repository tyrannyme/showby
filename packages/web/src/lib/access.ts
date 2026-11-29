// Noticing that this device was signed out from elsewhere: by another device,
// a removed passkey, a revoked token, or a session that lapsed. Then the page
// drops what it holds, stops reconnecting and shows the sign-in screen, once.
// Pure, so it is tested without a browser.
import { PATHS } from "@showby/protocol";

/** The code the server closes a live socket with when its access ended. */
export const ACCESS_ENDED = 4001;

/** Paths that answer 401 for a wrong token, code or passkey, which is not being signed out. */
const SIGN_IN_PATHS: ReadonlySet<string> = new Set([
  PATHS.session,
  PATHS.pair,
  PATHS.passkeyOptions,
  PATHS.passkeyVerify,
]);

export function isSignInPath(url: string): boolean {
  let path = url;
  try {
    path = new URL(url, "http://page.invalid").pathname;
  } catch {
    // Taken as it is.
  }
  return SIGN_IN_PATHS.has(path);
}

/** unknown: not yet signed in on this load. in: signed in. out: signed out, told once. */
export type Access = "unknown" | "in" | "out";

export function createAccessWatch(onSignedOut: () => void) {
  let state: Access = "unknown";
  const out = () => {
    state = "out";
    onSignedOut();
  };
  return {
    get state(): Access {
      return state;
    },
    /** The server said who this is: signed in from here on. */
    signedIn() {
      state = "in";
    },
    /** Every answer from the server passes here. */
    response(url: string, status: number) {
      if (state === "in" && status === 401 && !isSignInPath(url)) out();
    },
    /** The live socket closed with this code. Returns true when it must not reconnect. */
    socketClosed(code: number): boolean {
      if (code !== ACCESS_ENDED) return false;
      if (state === "in") out();
      return true;
    },
  };
}
