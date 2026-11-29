// Keeping this device's push subscription and the server's record of it the
// same (N1). Pure, so the rules are tested without a browser.
//
// Turning on subscribes at most once and registers exactly what the browser
// then holds; nothing replaces it afterwards. On every load the page compares
// what the browser holds with what it last registered: a different one is
// registered and the old one removed, quietly; one the server says is gone is
// dropped in the browser too, and the page offers to turn notifications on again.

/** What the browser holds when the person taps Turn on. */
export interface Held {
  endpoint: string;
  /** Made with the server's current key. */
  keyMatches: boolean;
}

export interface TurnOnPlan {
  /** Unsubscribe what the browser holds first: it cannot be used. */
  unsubscribe: boolean;
  /** Call pushManager.subscribe, once. */
  subscribe: boolean;
}

/**
 * What turning on does with what the browser holds. A subscription made with
 * another key, or one the server already found gone, cannot be used again;
 * anything else is registered as it is.
 */
export function turnOnPlan(held: Held | null, serverSaysGone: boolean): TurnOnPlan {
  if (!held) return { unsubscribe: false, subscribe: true };
  const unusable = !held.keyMatches || serverSaysGone;
  return { unsubscribe: unusable, subscribe: unusable };
}

/** Where the server stands on the device this page registered: by its id. */
export type ServerRecord = "live" | "gone" | "absent" | "unknown";

export interface SyncFacts {
  /** The endpoint the browser holds now, or null. */
  held: string | null;
  /** The endpoint this page last registered, or null. */
  sent: string | null;
  server: ServerRecord;
}

export interface SyncPlan {
  /** Register what the browser holds. */
  register?: true;
  /** Remove this endpoint from the server. */
  forget?: string;
  /** Unsubscribe in the browser: it is dead. Then offer to turn on again. */
  drop?: true;
}

export function syncPlan({ held, sent, server }: SyncFacts): SyncPlan {
  // Nothing in the browser: what the server has for it can never be reached.
  if (held === null) return sent ? { forget: sent } : {};
  // The browser holds another one than was registered: it is the live one.
  if (held !== sent) return sent ? { register: true, forget: sent } : { register: true };
  // The same one, which the push service has dropped: so must the browser.
  if (server === "gone") return { drop: true, forget: held };
  // The same one, removed from the server on purpose: this device is off.
  if (server === "absent") return { drop: true };
  return {};
}
