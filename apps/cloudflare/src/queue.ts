// The one Durable Object. It owns the queue: the SQLite record, the server
// over it, and the live sockets the page listens on.
import { DurableObject } from "cloudflare:workers";
import { type Core, createCore } from "@showby/core";
import { PATHS, ShowbyError } from "@showby/protocol";
import { type App, createApp } from "@showby/server";
import pkg from "../package.json" with { type: "json" };
import { createBlobs } from "./blobs.ts";
import { sameOrigin } from "./origin.ts";
import { createSql } from "./sql.ts";

export type ShowbyEnv = Env & { SHOWBY_PERSON_TOKEN?: string };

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
    });
    this.app.onChange((seq) => this.broadcast(seq));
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
    if (!this.app.authenticate(request)) {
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
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ seq: this.core.lastSeq() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  private broadcast(seq: number) {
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
