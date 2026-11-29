// Connecting to a server: resolve it, build a client, start the local one if needed (U1).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ShowbyClient } from "@showby/protocol";
import { DEFAULT_PORT, resolveServer, stateDir, type Server } from "./config.ts";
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
  if (server.startPort !== undefined && ctx.background) {
    await ensureLocal(ctx, client, dir, server.startPort);
  }
  return { client, server, stateDir: dir };
}

async function ensureLocal(
  ctx: Context,
  client: ShowbyClient,
  dir: string,
  port: number,
): Promise<void> {
  const first = await probe(client);
  if (first === "up") return;
  if (first !== "down") {
    throw new Exit(
      EXIT.error,
      [
        `Something answers at port ${port} on this machine, but not as a Showby that needs no token (it said: ${first.message.replace(/\.$/, "")}).`,
        `If another program holds port ${port}, use another port: showby login http://127.0.0.1:${port + 10}, then run this again.`,
        "If it is a Showby that needs a token, give it with SHOWBY_TOKEN or showby login.",
      ].join("\n"),
    );
  }
  const log = join(dir, "serve.log");
  ctx.background?.(port === DEFAULT_PORT ? ["serve"] : ["serve", "--port", String(port)], log);
  line(
    ctx.stderr,
    `Showby was not running, so it was started in the background on port ${port}; its log is ${log}`,
  );
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await Bun.sleep(150);
    if ((await probe(client)) !== "down") return;
  }
  throw new Exit(
    EXIT.error,
    [
      `Showby did not start within 15 seconds. The end of its log (${log}):`,
      ...tail(log).map((each) => `  ${each}`),
      `If another program holds port ${port}, use another port: showby login http://127.0.0.1:${port + 10}, then run this again.`,
      "If this runs in a sandbox, it may block servers on 127.0.0.1; run showby serve outside it.",
    ].join("\n"),
  );
}

/** The last few lines of a log, or a note that it is empty. */
function tail(path: string, lines = 5): string[] {
  try {
    const text = readFileSync(path, "utf8").trimEnd();
    if (text) return text.split(/\r?\n/).slice(-lines);
  } catch {
    // no log yet
  }
  return ["(empty)"];
}

/**
 * "up" when Showby answers, "down" when nothing does, or the error when
 * something answers but refuses: with no token, a Showby on this machine
 * answers `me`, so that is another program or a Showby that wants a token.
 */
async function probe(client: ShowbyClient): Promise<"up" | "down" | ShowbyErrorLike> {
  try {
    await client.me();
    return "up";
  } catch (error) {
    if (isShowbyError(error) && error.code !== "unreachable") return error;
    return "down";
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
