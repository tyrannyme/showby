// The /pair page, reached by opening a sign-in link or scanning its QR code
// (D1, D3). The link is `<origin>/pair#<secret>`. The secret is read from the
// fragment once, and the address is replaced with plain /pair before any
// request is made or anything is drawn, so it never stays in the address bar,
// the history, a bookmark or a screenshot. It is kept only in memory, sent
// only in a POST body, and dropped once sent.

export interface PairLocation {
  readonly pathname: string;
  readonly hash: string;
}

export interface PairHistory {
  replaceState(data: unknown, unused: string, url?: string): void;
}

export const PAIR_PATH = "/pair";

/** A secret is base64url; anything else in the fragment is ignored. */
const SECRET = /^[A-Za-z0-9_-]{16,200}$/;

/**
 * On /pair: clears the address and returns the secret it held, or null.
 * Elsewhere: touches nothing and returns null.
 */
export function takeSecret(location: PairLocation, history: PairHistory): string | null {
  if (location.pathname !== PAIR_PATH) return null;
  const hash = location.hash;
  history.replaceState(null, "", PAIR_PATH);
  const secret = hash.startsWith("#") ? hash.slice(1) : hash;
  return SECRET.test(secret) ? secret : null;
}

/** What the /pair page does once it knows whether this device is signed in. */
export type PairStart =
  /** Signed in already (or on the person's own machine): offer the queue, keep the link unspent. */
  | "already"
  /** Send the secret now. */
  | "send"
  /** Inside a frame: wait for a tap, so another site cannot sign this browser in unseen. */
  | "confirm"
  /** No secret: the link was opened again, or cut short. */
  | "missing";

export function pairStart(facts: {
  signedIn: boolean;
  secret: boolean;
  framed: boolean;
}): PairStart {
  if (facts.signedIn) return "already";
  if (!facts.secret) return "missing";
  return facts.framed ? "confirm" : "send";
}

/**
 * Holds the secret in memory and sends it at most once. `send` gets it and
 * the secret is forgotten straight away; a second call (React runs effects
 * twice in development) gets the same promise, not a second request.
 */
export function createPairOnce(secret: string | null) {
  let held = secret;
  let sent: Promise<unknown> | null = null;
  return {
    get has() {
      return held !== null || sent !== null;
    },
    /** Forget the secret without sending it. */
    drop() {
      held = null;
    },
    send<T>(post: (secret: string) => Promise<T>): Promise<T> | null {
      if (sent) return sent as Promise<T>;
      if (held === null) return null;
      const secret = held;
      held = null;
      sent = post(secret);
      return sent as Promise<T>;
    },
  };
}
