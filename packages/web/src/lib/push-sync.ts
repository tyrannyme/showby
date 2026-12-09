// Keeping this device's push subscription and the server's record of it the
// same (docs/architecture.md, "Notifications"). Pure, so it is tested alone.

/** What the browser holds when the person taps Turn on. */
export interface Held {
  endpoint: string;
  /** Made with the server's current key. */
  keyMatches: boolean;
}

/**
 * What turning on does with what the browser holds: unsubscribe it and
 * subscribe again when it was made with another key or the server found it
 * gone; anything else is registered as it is.
 */
export function turnOnPlan(
  held: Held | null,
  serverSaysGone: boolean,
): { unsubscribe: boolean; subscribe: boolean } {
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
