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
   * Open mode: the person's own machine. Every request is the person and no
   * token is needed, but only requests whose Host header is a loopback name
   * are served, so a proxy or a rebinding page cannot reach it.
   */
  open: boolean;
  /**
   * Remote mode: the secret that acts as the person, from the environment.
   * If it is missing, shorter than 24 characters or a known placeholder, the
   * server answers every request with the `closed` error (W6).
   */
  personToken?: string;
  /**
   * Makes a SHA-256 hasher for checking an upload against its name. Defaults
   * to the core's pure TypeScript one; a host with a native one passes it.
   */
  sha256?: () => Hasher;
  /** The page's files. Return null to fall through to a 404. */
  assets?: (request: Request) => Promise<Response | null>;
  /**
   * VAPID's `sub`: a mailto: or https: URL a push service can reach the
   * operator at. Without it, the page's address is used when it is https.
   */
  pushContact?: string;
  /**
   * The devices whose page is open and in use right now: a browser's live
   * socket that has said "here" recently (presence.ts), one entry per socket,
   * with the scopes it shows. While one shows a scope, no notification of that
   * kind is sent (N2). Defaults to nobody.
   */
  lookers?: () => readonly Looking[];
  /**
   * Called synchronously, inside the request, after a change whose
   * notification the server has decided on: `nextTick()` may now be sooner,
   * even now. The host runs `tick()` at that time from something its runtime
   * guarantees to run (a timer on the local host, the Durable Object's alarm),
   * never from work left behind after the response. Without it, nothing is sent
   * until the host's own `tick()`.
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
   * The address the page is opened at, such as "https://showby.example"
   * (SHOWBY_ORIGIN). When set, it is the only origin passkeys work at and the
   * one sign-in links name. When not set, the Host header is used, never
   * X-Forwarded-Host.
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
  /**
   * A live socket showing these scopes sent a beat. The host stores the
   * socket's new presence (presenceAfter) first, then calls this: input the
   * beat reports means what arrived before it was seen, and an "away" lets
   * the notifier decide again.
   */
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
  /**
   * Call `listener` when some access may have ended: a sign-out, a revoked
   * session or token, a removed passkey. The host then checks its sockets
   * with `accessValid`. Returns unsubscribe.
   */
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

// createApp(deps: AppDeps): App is exported from ./app.ts
