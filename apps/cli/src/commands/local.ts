// Commands about this machine: serve, waker, login, open.
import { join, resolve } from "node:path";
import { ShowbyError } from "@showby/protocol";
import { parse } from "../args.ts";
import { normalizeUrl, resolveServer, saveLogin, stateDir, tokenFor } from "../config.ts";
import { EXIT, Exit, line, type Context } from "../context.ts";
import { count } from "../print.ts";
import { connect, describeError } from "../session.ts";
import { runWaker } from "../waker/run.ts";
import pkg from "../../package.json" with { type: "json" };

/** scripts/build.ts defines this from package.json; from source it is read from the file. */
declare const SHOWBY_VERSION: string | undefined;
export const VERSION: string = typeof SHOWBY_VERSION === "string" ? SHOWBY_VERSION : pkg.version;

function waitForAbort(signal?: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (!signal) return; // runs until the process ends
    if (signal.aborted) return done();
    signal.addEventListener("abort", () => done(), { once: true });
  });
}

export async function serve(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("serve", argv, {
    port: { type: "string" },
    host: { type: "string" },
    remote: { type: "boolean" },
    data: { type: "string" },
  });
  const port = Number(values.port ?? 4747);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Exit(EXIT.error, `--port takes a port number, such as 4747; got "${values.port}".`);
  }
  const dir = stateDir(ctx);
  const personToken = ctx.env.SHOWBY_PERSON_TOKEN || undefined;
  // Loaded here so every other command works without the host's dependencies.
  const { startLocalHost } = await import("../host/index.ts");
  const host = await startLocalHost({
    port,
    hostname: values.host ?? "127.0.0.1",
    remote: values.remote ?? false,
    dataDir: values.data ? resolve(ctx.cwd, values.data) : join(dir, "data"),
    personToken,
    pushContact: ctx.env.SHOWBY_PUSH_CONTACT || undefined,
    publicOrigin: ctx.env.SHOWBY_ORIGIN || undefined,
    version: VERSION,
  });
  const own = normalizeUrl(host.url);
  line(ctx.stdout, `Showby is running at ${host.url}`);
  if (values.remote && values.host === undefined) {
    line(
      ctx.stderr,
      "Remote mode, but only this machine can reach it. To serve other machines, add --host with this machine's Tailscale or LAN address, or put tailscale serve in front of it.",
    );
  }

  const tokenOf = (server: string) => (server === own ? personToken : tokenFor(ctx, server));
  const wakes = ctx.makeClient ? startWaker(ctx, tokenOf) : Promise.resolve();
  await waitForAbort(ctx.signal);
  await host.stop();
  await wakes;
  return EXIT.done;
}

/** Runs the waker over the stored wakes, with each server's token from `tokenOf`. */
function startWaker(ctx: Context, tokenOf: (server: string) => string | undefined, once = false) {
  const makeClient = ctx.makeClient;
  if (!makeClient) throw new Exit(EXIT.error, "No way to reach a server was set up.");
  return runWaker({
    stateDir: stateDir(ctx),
    clientFor: (server) => makeClient({ baseUrl: server, token: tokenOf(server) }),
    tokenFor: tokenOf,
    once,
    signal: ctx.signal,
    log: ctx.stderr,
    env: ctx.env,
  });
}

export async function waker(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("waker", argv, { once: { type: "boolean" } });
  if (!ctx.makeClient) throw new Exit(EXIT.error, "No way to reach a server was set up.");
  const dir = stateDir(ctx);
  if (!values.once) line(ctx.stderr, `waker: following stored wakes in ${join(dir, "wakes")}`);
  const result = await startWaker(ctx, (server) => tokenFor(ctx, server), values.once);
  if (values.once) {
    line(ctx.stdout, `ran ${count(result.ran, "wake")}; gave up on ${result.failed}`);
  }
  return EXIT.done;
}

export async function login(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("login", argv, { token: { type: "string" } });
  const raw = positionals[0];
  if (!raw || !/^https?:\/\//.test(raw)) {
    throw new Exit(
      EXIT.error,
      "showby login needs the Showby address, such as: showby login https://showby.example.com --token sby_…",
    );
  }
  const url = normalizeUrl(raw);
  const path = saveLogin(stateDir(ctx), { url, token: values.token });
  line(ctx.stdout, `saved the login for ${url} in ${path}`);
  if (ctx.makeClient) {
    try {
      const me = await ctx.makeClient({ baseUrl: url, token: values.token }).me();
      const where = me.host === "cloudflare" ? "on Cloudflare" : "served by the showby command";
      const may = me.open
        ? "it is in open mode, so every request may do everything"
        : `this token has the scopes ${me.scopes.join(", ") || "(none)"}${limits(me)}`;
      line(ctx.stdout, `checked: Showby answers there, ${where}; ${may}`);
    } catch (error) {
      const why = error instanceof ShowbyError ? describeError(error) : String(error);
      line(ctx.stderr, `warning: the login is saved, but checking it failed: ${why}`);
    }
  }
  return EXIT.done;
}

export async function open(argv: string[], ctx: Context): Promise<number> {
  parse("open", argv, {});
  const server = resolveServer(ctx);
  await connect(ctx);
  if (!ctx.openUrl) throw new Exit(EXIT.error, `Open ${server.url} in a browser.`);
  await ctx.openUrl(server.url);
  line(ctx.stdout, `opened ${server.url}`);
  return EXIT.done;
}

/** ", limited to projects matching "game"", or nothing for an unlimited token. */
function limits(me: { project?: string; lane?: string }): string {
  const parts = [
    me.project === undefined ? undefined : `projects matching "${me.project}"`,
    me.lane === undefined ? undefined : `lanes matching "${me.lane}"`,
  ].filter(Boolean);
  return parts.length > 0 ? `, limited to ${parts.join(" and ")}` : "";
}
