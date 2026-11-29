// The local host: Showby on a person's own machine, with bun:sqlite, the disk
// and Bun.serve.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createCore, type Hasher } from "@showby/core";
import { PATHS } from "@showby/protocol";
import { createApp } from "@showby/server";
import { createAssets, pageSource } from "./assets.ts";
import { diskBlobs } from "./blobs.ts";
import { acquireLock, checkBinding, urlHost } from "./lock.ts";
import { openSql } from "./sql.ts";

export interface LocalHostOptions {
  port: number;
  hostname: string;
  /** Serve other machines; every request then needs a token. */
  remote: boolean;
  dataDir: string;
  /** Remote mode's person token, from SHOWBY_PERSON_TOKEN. */
  personToken?: string;
  version: string;
}

export interface LocalHost {
  url: string;
  stop(): Promise<void>;
}

const LIVE_TOPIC = "live";

function nativeSha256(): Hasher {
  const hasher = new Bun.CryptoHasher("sha256");
  return {
    update: (chunk) => void hasher.update(chunk),
    digest: () => hasher.digest("hex"),
  };
}

function refuse(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

/** A browser may only open the live socket from the page's own origin. */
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
  mkdirSync(options.dataDir, { recursive: true });
  const lock = acquireLock(options.dataDir);
  const cleanup: (() => void)[] = [() => lock.release()];
  const undo = () => {
    for (const step of cleanup.toReversed()) step();
  };

  try {
    const sql = openSql(join(options.dataDir, "showby.db"));
    cleanup.push(() => sql.close());
    const core = createCore({ sql, now: () => new Date() });
    core.migrate();

    const app = createApp({
      core,
      blobs: diskBlobs(join(options.dataDir, "blobs")),
      host: "local",
      version: options.version,
      open: !options.remote,
      personToken: options.remote ? options.personToken : undefined,
      sha256: nativeSha256,
      assets: createAssets(await pageSource()),
    });

    let server: ReturnType<typeof Bun.serve<undefined>>;
    try {
      server = Bun.serve<undefined>({
        port: options.port,
        hostname: options.hostname,
        // Clips can be hundreds of megabytes.
        maxRequestBodySize: 64 * 1024 ** 3,
        // `wait` holds a request open for up to 55 seconds.
        idleTimeout: 0,
        fetch(request, self) {
          const url = new URL(request.url);
          if (url.pathname !== PATHS.live || request.method !== "GET") return app.fetch(request);
          if (!sameOrigin(request)) {
            return refuse(403, "forbidden", "The live feed only opens from Showby's own page.");
          }
          // In open mode this also refuses a Host that is not a loopback name.
          if (!app.authenticate(request)) {
            return refuse(401, "unauthorized", "Sign in with a token to follow live changes.");
          }
          if (self.upgrade(request)) return undefined;
          return refuse(400, "invalid", "Open /api/live as a WebSocket.");
        },
        websocket: {
          open(ws) {
            ws.subscribe(LIVE_TOPIC);
            ws.send(JSON.stringify({ seq: core.lastSeq() }));
          },
          message() {
            // The feed only goes one way.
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
    cleanup.push(() => void server.stop(true));

    const unsubscribe = app.onChange((seq) => {
      server.publish(LIVE_TOPIC, JSON.stringify({ seq }));
    });

    let stopped: Promise<void> | null = null;
    return {
      url: `http://${urlHost(options.hostname)}:${server.port}`,
      stop() {
        stopped ??= (async () => {
          unsubscribe();
          await server.stop(true);
          sql.close();
          lock.release();
        })();
        return stopped;
      },
    };
  } catch (error) {
    undo();
    throw error;
  }
}
