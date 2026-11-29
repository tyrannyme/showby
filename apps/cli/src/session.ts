// Connecting to a server: resolve it, build a client, start the local one if needed (U1).
import { join } from "node:path";
import type { ShowbyClient } from "@showby/protocol";
import { resolveServer, stateDir, type Server } from "./config.ts";
import { EXIT, Exit, line, type Context } from "./context.ts";

export interface Session {
  client: ShowbyClient;
  server: Server;
  stateDir: string;
}

const START_TIMEOUT_MS = 15_000;

export async function connect(ctx: Context): Promise<Session> {
  const server = resolveServer(ctx);
  const dir = stateDir(ctx);
  if (!ctx.makeClient) throw new Exit(EXIT.error, "No way to reach a server was set up.");
  const client = ctx.makeClient({ baseUrl: server.url, token: server.token });
  if (server.isDefault && ctx.background) await ensureLocal(ctx, client, dir);
  return { client, server, stateDir: dir };
}

async function ensureLocal(ctx: Context, client: ShowbyClient, dir: string): Promise<void> {
  if (await isUp(client)) return;
  const log = join(dir, "serve.log");
  ctx.background?.(["serve"], log);
  line(
    ctx.stderr,
    `Showby was not running, so it was started in the background; its log is ${log}`,
  );
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await Bun.sleep(150);
    if (await isUp(client)) return;
  }
  throw new Exit(EXIT.error, `Showby did not start within 15 seconds. Read ${log} to see why.`);
}

/** Anything that answers, even with an error, is a running server. */
async function isUp(client: ShowbyClient): Promise<boolean> {
  try {
    await client.me();
    return true;
  } catch (error) {
    return isShowbyError(error) && error.code !== "unreachable";
  }
}

export interface ShowbyErrorLike extends Error {
  code: string;
  hint?: string;
  replacedBy?: number;
}

export function isShowbyError(error: unknown): error is ShowbyErrorLike {
  return (
    error instanceof Error &&
    error.name === "ShowbyError" &&
    typeof (error as { code?: unknown }).code === "string"
  );
}

/** Codes where the server understood and said no. Everything else is an error. */
const REFUSALS = new Set([
  "lane_full",
  "conflict",
  "superseded",
  "forbidden",
  "unauthorized",
  "missing_blob",
  "closed",
]);

export function exitCodeFor(error: ShowbyErrorLike): number {
  return REFUSALS.has(error.code) ? EXIT.refused : EXIT.error;
}

export function describeError(error: ShowbyErrorLike): string {
  const lines = [error.message];
  if (error.replacedBy !== undefined) lines.push(`It was replaced by ask ${error.replacedBy}.`);
  if (error.hint) lines.push(error.hint);
  return lines.join("\n");
}
