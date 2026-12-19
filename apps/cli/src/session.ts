import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ShowbyError, type ShowbyClient } from "@showby/protocol";
import { DEFAULT_PORT, resolveServer, stateDir, type Server, type Where } from "./config.ts";
import { EXIT, Exit, line, type Context } from "./context.ts";
import { count } from "./print.ts";
import { askingSession } from "./waker/asker.ts";
import { readerLanes, readerOf } from "./waker/store.ts";

export interface Session {
  client: ShowbyClient;
  server: Server;
  stateDir: string;
}

/** A lane an agent reads its answers in, with the client that reads it. */
export interface Reading extends Where {
  client: ShowbyClient;
}

/**
 * Where an agent reads: outside a session, the lane given. In one, that lane and every lane the
 * session reads answers in, each with the token its ask was made with, if that was its own.
 * `reader` names the session that reads an ask's answer, if one is known; `mine` says whether this
 * one does: in the lane given (`first`), an ask whose reader is not known is read as before;
 * elsewhere, only this session's own.
 */
export function reading(ctx: Context, { client, server, stateDir }: Session, at: Where) {
  const session = askingSession(ctx.env, ctx.platform)?.id;
  const lanes: Reading[] = [{ project: at.project, lane: at.lane, client }];
  for (const each of session ? readerLanes(stateDir, server.url, session) : []) {
    const own = each.token && each.token !== server.token;
    const reader = own ? ctx.makeClient!({ baseUrl: server.url, token: each.token }) : client;
    if (!lanes.some((l) => l.project === each.project && l.lane === each.lane && !own))
      lanes.push({ project: each.project, lane: each.lane, client: reader });
  }
  const reader = (askId: number) => (session ? readerOf(stateDir, server.url, askId) : undefined);
  const mine = (askId: number, first: boolean) => {
    const who = reader(askId);
    return who === session || (first && who === undefined);
  };
  return { session, lanes, reader, mine };
}

const START_TIMEOUT_MS = 15_000;
const CHECK_TIMEOUT_MS = 10_000;

export async function connect(ctx: Context): Promise<Session> {
  const server = resolveServer(ctx);
  const dir = stateDir(ctx);
  if (!ctx.makeClient) throw new Exit(EXIT.error, "No way to reach a server was set up.");
  const client = ctx.makeClient({ baseUrl: server.url, token: server.token });
  if (server.startPort !== undefined && ctx.background) {
    await ensureLocal(ctx, client, dir, server.url, server.startPort);
  }
  return { client, server, stateDir: dir };
}

async function ensureLocal(
  ctx: Context,
  client: ShowbyClient,
  dir: string,
  url: string,
  port: number,
): Promise<void> {
  const check = () => probe(client, url, port, ctx.checkTimeoutMs ?? CHECK_TIMEOUT_MS);
  const first = await check();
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
  // The log is appended to; only what this start writes is shown if it fails.
  const logStart = sizeOf(log);
  const child = { exited: false };
  const started = ctx.background?.(
    port === DEFAULT_PORT ? ["serve"] : ["serve", "--port", String(port)],
    log,
  );
  void started?.then(() => (child.exited = true));
  line(
    ctx.stderr,
    `Showby was not running, so it was started in the background on port ${port}; its log is ${log}`,
  );
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline && !child.exited) {
    await Bun.sleep(150);
    if ((await check()) !== "down") return;
  }
  // It may have stopped because another Showby took the port first.
  if (child.exited && (await check()) !== "down") return;
  throw new Exit(
    EXIT.error,
    [
      child.exited
        ? `Showby stopped right after it was started. What it wrote to its log (${log}):`
        : `Showby did not start within 15 seconds. What it wrote to its log (${log}):`,
      ...tail(log, logStart).map((each) => `  ${each}`),
      `If another program holds port ${port}, use another port: showby login http://127.0.0.1:${port + 10}, then run this again.`,
      "If this runs in a sandbox, it may block servers on 127.0.0.1; run showby serve outside it.",
    ].join("\n"),
  );
}

function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** The last lines of the log written after byte `from`. */
function tail(path: string, from: number, lines = 5): string[] {
  try {
    const text = readFileSync(path).subarray(from).toString("utf8").trimEnd();
    if (text) return text.split(/\r?\n/).slice(-lines);
  } catch {
    // no log yet
  }
  return ["(nothing)"];
}

/**
 * "up" when Showby answers, "down" when nothing does, or the error when
 * something answers but refuses: with no token, a Showby on this machine
 * answers `me`, so that is another program or a Showby that wants a token.
 * Something that takes the connection and never answers is an error at once.
 */
async function probe(
  client: ShowbyClient,
  url: string,
  port: number,
  timeoutMs: number,
): Promise<"up" | "down" | ShowbyError> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silent = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ShowbyError(
            "unreachable",
            `Showby at ${url} did not answer within ${count(timeoutMs / 1000, "second")}.`,
            {
              hint: `Something at that address accepted the connection but did not answer. If another program holds port ${port}, stop it or use another port: showby login http://127.0.0.1:${port + 10}, then run this again.`,
            },
          ),
        ),
      timeoutMs,
    );
  });
  const answer = client.me().then(
    () => "up" as const,
    (error) => (error instanceof ShowbyError && error.code !== "unreachable" ? error : "down"),
  );
  try {
    return await Promise.race([answer, silent]);
  } finally {
    clearTimeout(timer);
  }
}

export function ifForbidden(message: string) {
  return (error: unknown): never => {
    if (error instanceof ShowbyError && error.code === "forbidden") {
      throw new Exit(EXIT.refused, message);
    }
    throw error;
  };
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

export function exitCodeFor(error: ShowbyError): number {
  return REFUSALS.has(error.code) ? EXIT.refused : EXIT.error;
}

/** With `ctx`, a refused token says where it came from and how to replace it. */
export function describeError(error: ShowbyError, ctx?: Context): string {
  const server = ctx && error.code === "unauthorized" ? resolveServer(ctx) : undefined;
  if (ctx && server?.token) {
    const fromEnv = server.token === ctx.env.SHOWBY_TOKEN;
    const from = fromEnv
      ? "SHOWBY_TOKEN"
      : `the saved login (${join(stateDir(ctx), "login.json")})`;
    return [
      `Showby at ${server.url} did not accept the token from ${from}.`,
      `It may be mistyped, cut short or revoked. ${fromEnv ? "Fix or unset SHOWBY_TOKEN, or save" : "Save"} a working one with: showby login ${server.url} --token <token>`,
      "A new token comes from showby token new <name> --scope ask, run where you have admin.",
    ].join("\n");
  }
  const lines = [error.message];
  if (error.replacedBy !== undefined) lines.push(`It was replaced by ask ${error.replacedBy}.`);
  if (error.hint) lines.push(error.hint);
  return lines.join("\n");
}
