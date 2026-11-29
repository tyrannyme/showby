// The one Durable Object. It owns the queue: the SQLite record, the server
// over it, and the live sockets the page listens on.
import { DurableObject } from "cloudflare:workers";
import { type Core, createCore } from "@showby/core";
import { PATHS, ShowbyError } from "@showby/protocol";
import { type App, createApp, viewingScopes } from "@showby/server";
import pkg from "../package.json" with { type: "json" };
import { createBlobs } from "./blobs.ts";
import { accessTag, endedSockets, looking, viewingTag } from "./live.ts";
import { sameOrigin } from "./origin.ts";
import { createSql } from "./sql.ts";

export type ShowbyEnv = Env & {
  SHOWBY_PERSON_TOKEN?: string;
  SHOWBY_PUSH_CONTACT?: string;
  /** The address the page is opened at, such as https://showby.example. */
  SHOWBY_ORIGIN?: string;
};

/** The close code for a socket whose sign-in has ended. */
const SIGNED_OUT = 4001;

export class Queue extends DurableObject<ShowbyEnv> {
  private readonly core: Core;
  private readonly app: App;

  constructor(ctx: DurableObjectState, env: ShowbyEnv) {
    super(ctx, env);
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
      // crypto.DigestStream only gives its digest as a promise, and the
      // server's Hasher is synchronous, so the default hasher is used.
      assets: (request) => env.ASSETS.fetch(request),
      pushContact: env.SHOWBY_PUSH_CONTACT,
      publicOrigin: env.SHOWBY_ORIGIN || undefined,
      // A hibernating socket is still open; getWebSockets leaves out closed ones,
      // and a phone that puts the page away drops its socket. One whose
      // sign-in has ended does not count, even before it is closed.
      watching: (scope) => {
        this.closeEnded();
        return looking(
          ctx.getWebSockets(viewingTag(scope)),
          (socket) => ctx.getTags(socket),
          (socket) => socket.readyState === WebSocket.OPEN,
          (key) => this.app.accessValid(key),
        );
      },
      background: (work) => ctx.waitUntil(work.finally(() => this.schedule())),
    });
    this.app.onChange((seq) => this.broadcast(seq));
    this.app.onAccessEnded(() => this.closeEnded());
    // Sockets that hibernated through a restart, such as a new person token.
    this.closeEnded();
  }

  /** Close every live socket whose session or token no longer works. */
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

  /** Set the alarm for when the notifier next has something due, or clear it. */
  private async schedule(): Promise<void> {
    const at = this.app.nextTick();
    if (at) await this.ctx.storage.setAlarm(at);
    else await this.ctx.storage.deleteAlarm();
  }

  override async alarm(): Promise<void> {
    await this.app.tick();
    await this.schedule();
  }

  override async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === PATHS.live) return this.live(request);
    return this.app.fetch(request);
  }

  private live(request: Request): Response {
    if (!sameOrigin(request)) {
      const refused = new ShowbyError(
        "forbidden",
        "The live feed only opens from Showby's own page.",
      );
      return Response.json(refused.toBody(), { status: refused.status });
    }
    const actor = this.app.authenticate(request);
    if (!actor) {
      // The app refuses in its own words, including the `closed` state.
      const refused = new ShowbyError("unauthorized", "Sign in with a token to follow changes.", {
        hint: "Send `Authorization: Bearer <token>`, or sign in on the page first.",
      });
      return Response.json(refused.toBody(), { status: refused.status });
    }
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      const wrong = new ShowbyError("invalid", "This address only takes a WebSocket upgrade.");
      return Response.json(wrong.toBody(), { status: wrong.status });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [
      ...viewingScopes(request, actor).map(viewingTag),
      accessTag(this.app.accessKey(actor)),
    ]);
    server.send(JSON.stringify({ seq: this.core.lastSeq() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  private broadcast(seq: number) {
    // A session that lapsed is noticed here; its socket gets nothing more.
    this.closeEnded();
    const message = JSON.stringify({ seq });
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(message);
      } catch {
        // The socket is closing; webSocketClose tidies up.
      }
    }
  }

  override async webSocketMessage(): Promise<void> {
    // The page has nothing to say on this socket.
  }

  override async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    try {
      socket.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      // Already closed.
    }
  }
}
