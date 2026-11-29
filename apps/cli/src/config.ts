// Where state lives, which server and token to use, and which lane asks go to.
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Context } from "./context.ts";

/** The local server: protocol's DEFAULT_PORT on loopback. */
export const DEFAULT_SERVER = "http://127.0.0.1:4747";

export function stateDir(ctx: Pick<Context, "env" | "platform">): string {
  const env = ctx.env;
  if (env.SHOWBY_HOME) return resolve(env.SHOWBY_HOME);
  const platform = ctx.platform ?? process.platform;
  const home = env.HOME || env.USERPROFILE || homedir();
  if (platform === "win32") {
    return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "showby");
  }
  if (platform === "darwin") return join(home, "Library", "Application Support", "showby");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "showby");
}

export interface Login {
  url: string;
  token?: string;
}

const LOGIN_FILE = "login.json";

export function readLogin(dir: string): Login | undefined {
  try {
    const value = JSON.parse(readFileSync(join(dir, LOGIN_FILE), "utf8")) as Login;
    return typeof value.url === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function saveLogin(dir: string, login: Login): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, LOGIN_FILE);
  writeFileSync(path, `${JSON.stringify(login, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows has no file modes; the file lives in the user's own folder.
  }
  return path;
}

export function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export interface Server {
  url: string;
  token?: string;
  /** True when nothing chose a server, so the local one may be started (U1). */
  isDefault: boolean;
}

/** SHOWBY_URL, then the saved login, then the local default. */
export function resolveServer(ctx: Pick<Context, "env" | "platform">): Server {
  const login = readLogin(stateDir(ctx));
  const url = ctx.env.SHOWBY_URL
    ? normalizeUrl(ctx.env.SHOWBY_URL)
    : login
      ? normalizeUrl(login.url)
      : DEFAULT_SERVER;
  return { url, token: tokenFor(ctx, url), isDefault: !ctx.env.SHOWBY_URL && !login };
}

/**
 * SHOWBY_TOKEN, then the saved login. The saved token is only sent to the
 * server it was saved for, so pointing SHOWBY_URL elsewhere never leaks it.
 */
export function tokenFor(ctx: Pick<Context, "env" | "platform">, url: string): string | undefined {
  const env = ctx.env;
  if (env.SHOWBY_TOKEN && (!env.SHOWBY_URL || normalizeUrl(env.SHOWBY_URL) === url)) {
    return env.SHOWBY_TOKEN;
  }
  const login = readLogin(stateDir(ctx));
  if (login && normalizeUrl(login.url) === url) return login.token;
  return undefined;
}

/** --lane, then SHOWBY_LANE, then <repository folder>/<branch>, then the folder's name. */
export function resolveLane(ctx: Pick<Context, "env" | "cwd">, flag?: string): string {
  if (flag?.trim()) return flag.trim();
  if (ctx.env.SHOWBY_LANE?.trim()) return ctx.env.SHOWBY_LANE.trim();
  const git = gitLane(ctx.cwd);
  if (git) return git;
  return basename(resolve(ctx.cwd)) || "default";
}

function gitLane(cwd: string): string | undefined {
  let dir = resolve(cwd);
  for (;;) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) {
      const branch = gitBranch(dotGit);
      return branch ? `${basename(dir)}/${branch}` : undefined;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function gitBranch(dotGit: string): string | undefined {
  try {
    let gitDir = dotGit;
    if (statSync(dotGit).isFile()) {
      // A worktree or submodule: ".git" is a file naming the real folder.
      const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
      if (!match?.[1]) return undefined;
      const target = match[1].trim();
      gitDir = isAbsolute(target) ? target : resolve(dirname(dotGit), target);
    }
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    if (ref?.[1]) return ref[1];
    return /^[0-9a-f]{7,}$/.test(head) ? head.slice(0, 7) : undefined;
  } catch {
    return undefined;
  }
}
