import type { Blobs, Core } from "@showby/core";
import type { Actor, LiveBeat, ShowbyEvent } from "@showby/protocol";
import type { Looking, WatchScope } from "./presence.ts";

export interface UploadHasher {
  update(chunk: Uint8Array): void | Promise<void>;
  /** Lower-case hex. */
  digest(): string | Promise<string>;
}

export interface AppDeps {
  core: Core;
  blobs: Blobs;
  host: "local" | "cloudflare";
  version: string;
  /** Open mode: every request is the person, and only a loopback Host is served, against proxies and rebinding. */
  open: boolean;
  /** Remote mode's person secret. Missing, short or a placeholder: every request is `closed`. */
  personToken?: string;
  /** A SHA-256 hasher for checking uploads, which may be async; defaults to the core's pure TypeScript one. */
  sha256?: () => UploadHasher;
  assets?: (request: Request) => Promise<Response | null>;
  /** VAPID's `sub`, a mailto: or https: URL; without it, the page's address when https. */
  pushContact?: string;
  /** The devices whose page is in use now, one per socket; no notification of a scope they show is sent. */
  lookers?: () => readonly Looking[];
  /** Called inside the request after a change. The host runs `tick()` from a timer or alarm, never from work left after the response. */
  schedule?: () => void;
  pushFetch?: (request: Request) => Promise<Response>;
  /** How long a push service has to answer before the try counts as failed. Tests shorten it. */
  pushTimeoutMs?: number;
  /** How the notifier waits between quick tries to a brand-new subscription. Tests pass one that does not sleep. */
  pushWait?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** SHOWBY_ORIGIN: the only origin passkeys work at and the one sign-in links name. Unset, the Host header is used. */
  publicOrigin?: string;
}

/** What the live socket says after a change: the newest event's number, and, for a socket that may
 * `watch`, the events after `after` that led to it. */
export interface News {
  seq: number;
  after?: number;
  events?: ShowbyEvent[];
}

/** The message for a live socket whose caller may `watch`, or may not. */
export const newsFor = ({ seq, ...rest }: News, watch: boolean): string =>
  JSON.stringify(watch ? { seq, ...rest } : { seq });

export interface App {
  fetch(request: Request): Promise<Response>;
  authenticate(request: Request): Actor | null;
  /** Who is opening the live socket, or the refusal to send: closed, another site's page, or no sign-in. */
  liveActor(request: Request): Actor | Response;
  onChange(listener: (news: News) => void): () => void;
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
  /** What gave an actor access: "session:<id>", "token:<id>", "person:<mark>" or "open". */
  accessKey(actor: Actor): string;
  /** True while that access still works. A host closes a socket whose access does not. */
  accessValid(key: string): boolean;
  /** Call `listener` when some access may have ended, to check sockets with `accessValid`. */
  onAccessEnded(listener: () => void): () => void;
}

/** A browser always sends Origin on a WebSocket; the waker does not, so it never holds notifications back. */
export function viewingScopes(
  request: Request,
  actor: { scopes: readonly string[] },
): ("answer" | "review")[] {
  if (!request.headers.get("origin")) return [];
  return (["answer", "review"] as const).filter((scope) => actor.scopes.includes(scope));
}
