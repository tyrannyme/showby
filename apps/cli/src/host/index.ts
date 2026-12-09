import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import { createCore, type Hasher } from "@showby/core";
import { PATHS, readBeat } from "@showby/protocol";
import {
  createApp,
  lookingNow,
  type Looking,
  type Presence,
  presenceAfter,
  presenceLimits,
  redirectedPush,
  viewingScopes,
} from "@showby/server";
import { createAssets, pageSource } from "./assets.ts";
import { diskBlobs } from "./blobs.ts";
import { acquireLock, checkBinding, urlHost } from "./lock.ts";
import { openSql } from "./sql.ts";

export interface LocalHostOptions {
  port: number;
  hostname: string;
  remote: boolean;
  dataDir: string;
  personToken?: string;
  /** VAPID's contact for push services, from SHOWBY_PUSH_CONTACT: a mailto: or https: URL. */
  pushContact?: string;
  publicOrigin?: string;
  pushFetch?: (request: Request) => Promise<Response>;
  version: string;
}

export interface LocalHost {
  url: string;
  stop(): Promise<void>;
}

const LIVE_TOPIC = "live";
/**
 * Remote mode closes a connection that sends and receives nothing for this
 * long, so one that never signs in cannot sit open. It is well past `wait`'s
 * 55 seconds, and an upload or a download is never idle.
 */
const REMOTE_IDLE_SECONDS = 120;
/** setTimeout's longest wait; a later tick is simply rescheduled. */
const MAX_TIMER_MS = 2 ** 31 - 1;

interface LiveData {
  viewing: ("answer" | "review")[];
  access: string;
  label: string;
  /** Set by its last "here" beat; none means nobody is at that page. */
  presence?: Presence | null;
}

const SIGNED_OUT = 4001;

function nativeSha256(): Hasher {
  const hasher = new Bun.CryptoHasher("sha256");
  return {
    update: (chunk) => void hasher.update(chunk),
    digest: () => hasher.digest("hex"),
  };
}

function logFailure(error: unknown) {
  console.error("Notifications failed:", error);
}

function refuse(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

function plain(status: number, message: string): Response {
  return new Response(`${message}\n`, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" },
  });
}

function ownerOnly(path: string) {
  if (process.platform === "win32") return;
  try {
    chmodSync(path, 0o600);
  } catch {
    // Not there yet, or not ours to change; SQLite creates it below.
  }
}

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

export async function startLocalHost(options: LocalHostOptions): Promise<LocalHost> {
  checkBinding(options);
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const lock = acquireLock(options.dataDir);
  // What to undo, in reverse, on a failed start or on stop.
  const cleanup: (() => unknown)[] = [() => lock.release()];
  const undo = async () => {
    for (const step of cleanup.splice(0).toReversed()) await step();
  };

  try {
    const dbPath = join(options.dataDir, "showby.db");
    // Made owner-only before SQLite opens it, which gives its -wal and -shm
    // files the same mode. An older copy is tightened too.
    closeSync(openSync(dbPath, "a", 0o600));
    for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) ownerOnly(path);
    const sql = openSql(dbPath);
    cleanup.push(() => sql.close());
    const core = createCore({ sql, now: () => new Date() });
    core.migrate();

    // Open live sockets, for telling the notifier whether the person is looking.
    const sockets = new Set<ServerWebSocket<LiveData>>();
    // Shortened by tests only; the page has its own copy of these.
    const limits = presenceLimits({
      beatSeconds: process.env.SHOWBY_TEST_BEAT_SECONDS,
      idleSeconds: process.env.SHOWBY_TEST_IDLE_SECONDS,
    });
    function closeEnded() {
      for (const ws of sockets) {
        if (!app.accessValid(ws.data.access)) {
          sockets.delete(ws);
          ws.close(SIGNED_OUT, "Signed out.");
        }
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopping = false;
    function schedule() {
      clearTimeout(timer);
      timer = undefined;
      if (stopping) return;
      const at = app.nextTick();
      if (!at) return;
      const wait = Math.min(Math.max(at.getTime() - Date.now(), 0), MAX_TIMER_MS);
      timer = setTimeout(() => {
        if (stopping) return;
        app.tick().catch(logFailure).finally(schedule);
      }, wait);
    }

    const app = createApp({
      core,
      blobs: diskBlobs(join(options.dataDir, "blobs")),
      host: "local",
      version: options.version,
      open: !options.remote,
      personToken: options.remote ? options.personToken : undefined,
      pushContact: options.pushContact,
      publicOrigin: options.publicOrigin,
      pushFetch:
        options.pushFetch ??
        // Testing on one machine only: send every push to a fake push service.
        (process.env.SHOWBY_PUSH_TEST_TARGET
          ? redirectedPush(process.env.SHOWBY_PUSH_TEST_TARGET)
          : undefined),
      sha256: nativeSha256,
      assets: createAssets(await pageSource()),
      // A socket whose sign-in has ended, or lapsed, is closed here and does not count.
      lookers: () => {
        closeEnded();
        const now = Date.now();
        return [...sockets].flatMap((ws): Looking[] => {
          const looking = ws.readyState === 1 ? lookingNow(ws.data, now, limits) : null;
          return looking ? [looking] : [];
        });
      },
      // A notification was decided on: run the tick when it is due, often at once.
      schedule: () => schedule(),
    });

    let server: ReturnType<typeof Bun.serve<LiveData>>;
    try {
      server = Bun.serve<LiveData>({
        port: options.port,
        hostname: options.hostname,
        // Clips can be hundreds of megabytes.
        maxRequestBodySize: 64 * 1024 ** 3,
        // `wait` holds a request open for up to 55 seconds. Open mode is this
        // machine only, so it never times out.
        idleTimeout: options.remote ? REMOTE_IDLE_SECONDS : 0,
        // Never Bun's developer error page: it shows paths and source.
        development: false,
        error(error) {
          console.error(error);
          return plain(500, "Something went wrong inside Showby.");
        },
        fetch(request, self) {
          let url: URL;
          try {
            url = new URL(request.url);
          } catch {
            return plain(400, "The request's address or Host header is not valid.");
          }
          if (url.pathname !== PATHS.live || request.method !== "GET") return app.fetch(request);
          if (!sameOrigin(request)) {
            return refuse(403, "forbidden", "The live feed only opens from Showby's own page.");
          }
          // In open mode this also refuses a Host that is not a loopback name.
          const actor = app.authenticate(request);
          if (!actor) {
            return refuse(401, "unauthorized", "Sign in with a token to follow live changes.");
          }
          const data: LiveData = {
            viewing: viewingScopes(request, actor),
            access: app.accessKey(actor),
            label: app.liveLabel(request, actor),
          };
          if (self.upgrade(request, { data })) {
            return undefined;
          }
          return refuse(400, "invalid", "Open /api/live as a WebSocket.");
        },
        websocket: {
          open(ws) {
            sockets.add(ws);
            ws.subscribe(LIVE_TOPIC);
            ws.send(JSON.stringify({ seq: core.lastSeq() }));
          },
          close(ws) {
            sockets.delete(ws);
            if (ws.data.presence) app.lookingChanged();
          },
          // The page's only message: whether the person is at it.
          message(ws, message) {
            const beat = readBeat(message);
            if (!beat || ws.data.viewing.length === 0) return;
            ws.data.presence = presenceAfter(beat, Date.now());
            app.heard(ws.data.viewing, beat);
          },
        },
      });
    } catch (error) {
      if ((error as { code?: string }).code === "EADDRINUSE") {
        throw new Error(
          `Port ${options.port} on ${options.hostname} is already in use. Pass --port with another number.`,
          { cause: error },
        );
      }
      throw error;
    }
    cleanup.push(() => server.stop(true));
    // Anything that came due while Showby was not running goes out now.
    app.tick().catch(logFailure).finally(schedule);

    // A lapsed session is noticed before every broadcast; it gets nothing more.
    const unsubscribe = app.onChange((seq) => {
      closeEnded();
      server.publish(LIVE_TOPIC, JSON.stringify({ seq }));
    });
    // A sign-out, a revoked token or a removed passkey closes its live sockets at once.
    cleanup.push(unsubscribe, app.onAccessEnded(closeEnded), () => {
      stopping = true;
      clearTimeout(timer);
    });

    let stopped: Promise<void> | null = null;
    return {
      url: `http://${urlHost(options.hostname)}:${server.port}`,
      stop: () => (stopped ??= undo()),
    };
  } catch (error) {
    await undo();
    throw error;
  }
}
