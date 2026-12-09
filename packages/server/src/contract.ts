// What a host passes to the server, and what it gets back.
import type { Blobs, Core, Hasher } from "@showby/core";
import type { Actor, LiveBeat } from "@showby/protocol";
import type { Looking, WatchScope } from "./presence.ts";

export interface AppDeps {
  core: Core;
  blobs: Blobs;
  host: "local" | "cloudflare";
  version: string;
  /**
   * Open mode: every request is the person, but only a loopback Host header
   * is served, so a proxy or a rebinding page cannot reach it.
   */
  open: boolean;
  /** Remote mode's person secret. Missing, short or a placeholder: every request is `closed`. */
  personToken?: string;
  /** A SHA-256 hasher for checking uploads; defaults to the core's pure TypeScript one. */
  sha256?: () => Hasher;
  /** The page's files. Return null to fall through to a 404. */
  assets?: (request: Request) => Promise<Response | null>;
  /** VAPID's `sub`, a mailto: or https: URL; without it, the page's address when https. */
  pushContact?: string;
  /**
   * The devices whose page is in use now (presence.ts), one per socket. While
   * one shows a scope, no notification of that kind is sent. Defaults to nobody.
   */
  lookers?: () => readonly Looking[];
  /**
   * Called inside the request after a change: `nextTick()` may now be sooner.
   * The host runs `tick()` then from something its runtime guarantees to run
   * (a timer, the Durable Object's alarm), never from work left after the response.
   */
  schedule?: () => void;
  /** How the server reaches push services. Defaults to the global fetch. */
  pushFetch?: (request: Request) => Promise<Response>;
  /** How long a push service has to answer before the try counts as failed. Tests shorten it. */
  pushTimeoutMs?: number;
  /** How the notifier waits between quick tries to a brand-new subscription. Tests pass one that does not sleep. */
  pushWait?: (ms: number) => Promise<void>;
  /** The clock the notifier and passkey challenges read. Defaults to the system clock. */
  now?: () => Date;
  /**
   * SHOWBY_ORIGIN, such as "https://showby.example": the only origin passkeys
   * work at and the one sign-in links name. Unset, the Host header is used.
   */
  publicOrigin?: string;
}

export interface App {
  /** Handle everything except the WebSocket upgrade at /api/live. */
  fetch(request: Request): Promise<Response>;
  /** Who is calling, from the bearer token or session cookie. Null if nobody. */
  authenticate(request: Request): Actor | null;
  /** Call `listener` with the new sequence number after every change. Returns unsubscribe. */
  onChange(listener: (seq: number) => void): () => void;
  /** Send what has come due: a notification held back by the gap, a retry, an ask back from "not now". */
  tick(): Promise<void>;
  /** When `tick` should next run, or null when nothing is waiting on time. */
  nextTick(): Date | null;
  /** The name a live socket's device goes by: its session's label, or one from its User-Agent. */
  liveLabel(request: Request, actor: Actor): string;
  /** A live socket showing these scopes sent a beat; the host stores its presence first. */
  heard(scopes: readonly WatchScope[], beat: LiveBeat): void;
  /** A live socket that may have been in use closed: the notifier decides again if it held anything back. */
  lookingChanged(): void;
  /**
   * What gave an actor access, as a short string a host keeps with each live
   * socket: "session:<id>", "token:<id>", "person:<mark>" or "open".
   */
  accessKey(actor: Actor): string;
  /** True while that access still works. A host closes a socket whose access does not. */
  accessValid(key: string): boolean;
  /** Call `listener` when some access may have ended, to check sockets with `accessValid`. */
  onAccessEnded(listener: () => void): () => void;
}

/**
 * The scopes a live socket shows the person looking at: those of its actor's
 * "answer" and "review", if it was opened by a browser. A browser always sends
 * Origin on a WebSocket; the waker and other programs do not, so they never
 * hold notifications back.
 */
export function viewingScopes(
  request: Request,
  actor: { scopes: readonly string[] },
): ("answer" | "review")[] {
  if (!request.headers.get("origin")) return [];
  return (["answer", "review"] as const).filter((scope) => actor.scopes.includes(scope));
}
