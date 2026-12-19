// The /pair page of a sign-in link, `<origin>/pair#<secret>`. The address is
// replaced with plain /pair before any request or drawing, so the secret never
// stays in the address bar, the history or a screenshot; it is kept only in
// memory, sent only in a POST body, and dropped once sent.

import { readShareSecret, SHARED_PATH } from "@showby/protocol";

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

/** On /pair (or `path`, such as a shared link's /shared), clears the address and returns its secret; elsewhere touches nothing. */
export function takeSecret(
  location: PairLocation,
  history: PairHistory,
  path: string = PAIR_PATH,
): string | null {
  if (location.pathname !== path) return null;
  const hash = location.hash;
  // A reload of a friend's page keeps the address naming its link (`/shared?link=<id>`).
  if (path === SHARED_PATH && hash === "") return null;
  history.replaceState(null, "", path);
  let secret = hash.startsWith("#") ? hash.slice(1) : hash;
  // A shared link may come pasted with a space, capitals or a full stop after it.
  if (path === SHARED_PATH) secret = readShareSecret(decoded(secret));
  return SECRET.test(secret) ? secret : null;
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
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

/** Sends the secret at most once: a second call (React runs effects twice in development) gets the same promise. */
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
      const taken = held;
      held = null;
      sent = post(taken);
      return sent as Promise<T>;
    },
  };
}
