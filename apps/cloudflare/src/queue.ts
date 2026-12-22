import { DurableObject } from "cloudflare:workers";
import { type Core, createCore } from "@showby/core";
import { PATHS, ShowbyError } from "@showby/protocol";
import {
  type App,
  createApp,
  type News,
  newsFor,
  presenceLimits,
  redirectedPush,
  viewingScopes,
} from "@showby/server";
import pkg from "../package.json" with { type: "json" };
import { createBlobs } from "./blobs.ts";
import {
  accessTag,
  type Attachment,
  attachmentOf,
  endedSockets,
  lookers,
  takeBeat,
  viewingTag,
} from "./live.ts";
import { digestSha256 } from "./sha256.ts";
import { createSql } from "./sql.ts";

export type ShowbyEnv = Env & {
  SHOWBY_PERSON_TOKEN?: string;
  SHOWBY_PUSH_CONTACT?: string;
  SHOWBY_ORIGIN?: string;
  /** Testing on one machine only: send every push here instead (see redirectedPush). */
  SHOWBY_PUSH_TEST_TARGET?: string;
  /** Testing only: the page's beat interval and idle limit, shortened (see presenceLimits). */
  SHOWBY_TEST_BEAT_SECONDS?: string;
  SHOWBY_TEST_IDLE_SECONDS?: string;
};

const SIGNED_OUT = 4001;
/** A live socket whose caller may hear what changed, not only that something did. */
const WATCH_TAG = "watch";

export class Queue extends DurableObject<ShowbyEnv> {
  private readonly core: Core;
  private readonly app: App;

  constructor(ctx: DurableObjectState, env: ShowbyEnv) {
    super(ctx, env);
    const limits = presenceLimits({
      beatSeconds: env.SHOWBY_TEST_BEAT_SECONDS,
      idleSeconds: env.SHOWBY_TEST_IDLE_SECONDS,
    });
    const core = createCore({ sql: createSql(ctx.storage), now: () => new Date() });
    // Synchronous, and the constructor finishes before any request is delivered.
    core.migrate();
    this.core = core;
    this.app = createApp({
      core,
      blobs: createBlobs(env.BLOBS),
      host: "cloudflare",
      version: pkg.version,
      open: false,
      personToken: env.SHOWBY_PERSON_TOKEN,
      sha256: digestSha256,
      pushContact: env.SHOWBY_PUSH_CONTACT,
      pushFetch: env.SHOWBY_PUSH_TEST_TARGET
        ? redirectedPush(env.SHOWBY_PUSH_TEST_TARGET)
        : undefined,
      publicOrigin: env.SHOWBY_ORIGIN || undefined,
      // A hibernating socket and its attachment survive; getWebSockets leaves out closed ones.
      // One whose sign-in has ended does not count, even before it is closed.
      lookers: () => {
        this.closeEnded();
        return lookers(
          ctx.getWebSockets(),
          (socket) => ctx.getTags(socket),
          (socket) => socket.readyState === WebSocket.OPEN,
          (key) => this.app.accessValid(key),
          Date.now(),
          limits,
        );
      },
      // The alarm write is held to the response like any storage write, so a decided
      // notification is never lost; the alarm sends and retries it.
      schedule: () => ctx.waitUntil(this.schedule()),
    });
    this.app.onChange((news) => this.broadcast(news));
    this.app.onAccessEnded(() => this.closeEnded());
    // Sockets that hibernated through a restart, such as a new person token.
    this.closeEnded();
  }

  private closeEnded() {
    const sockets = endedSockets(
      this.ctx.getWebSockets(),
      (socket) => this.ctx.getTags(socket),
      (key) => this.app.accessValid(key),
    );
    for (const socket of sockets) {
      try {
        socket.close(SIGNED_OUT, "Signed out.");
      } catch {
        // Already closing.
      }
    }
  }

  /** Worked out from the stored state every time, so setting it for one reason never loses another. */
  private schedule(): Promise<void> {
    // Issued with nothing awaited first, so the response waits for it like any storage write.
    const at = this.app.nextTick();
    return at ? this.ctx.storage.setAlarm(at) : this.ctx.storage.deleteAlarm();
  }

  override async alarm(): Promise<void> {
    try {
      await this.app.tick();
    } finally {
      await this.schedule();
    }
  }

  override async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === PATHS.live) return this.live(request);
    return this.app.fetch(request);
  }

  private live(request: Request): Response {
    const actor = this.app.liveActor(request);
    if (actor instanceof Response) return actor;
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return refuse(new ShowbyError("invalid", "This address only takes a WebSocket upgrade."));
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [
      ...viewingScopes(request, actor).map(viewingTag),
      accessTag(this.app.accessKey(actor)),
      ...(actor.scopes.includes("watch") ? [WATCH_TAG] : []),
    ]);
    server.serializeAttachment({ label: this.app.liveLabel(request, actor) } satisfies Attachment);
    server.send(JSON.stringify({ seq: this.core.lastSeq() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  private broadcast(news: News) {
    // A session that lapsed is noticed here; its socket gets nothing more.
    this.closeEnded();
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(newsFor(news, this.ctx.getTags(socket).includes(WATCH_TAG)));
      } catch {
        // The socket is closing; webSocketClose tidies up.
      }
    }
  }

  /** Each beat wakes this object, so the page sends them only while someone is there. */
  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const heard = takeBeat(socket, message, (each) => this.ctx.getTags(each), Date.now());
    if (heard) this.app.heard(heard.scopes, heard.beat);
  }

  override async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    if (attachmentOf(socket).presence) this.app.lookingChanged();
    try {
      socket.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      // Already closed.
    }
  }
}

function refuse(error: ShowbyError): Response {
  return Response.json(error.toBody(), { status: error.status });
}
