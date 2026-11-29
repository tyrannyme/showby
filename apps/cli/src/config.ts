// Where state lives, which server and token to use, and which project and lane asks go to.
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DEFAULT_PROJECT, ProjectName } from "@showby/protocol";
import { EXIT, Exit, type Context } from "./context.ts";

/** The local server: protocol's DEFAULT_PORT on loopback. */
export const DEFAULT_PORT = 4747;
export const DEFAULT_SERVER = `http://127.0.0.1:${DEFAULT_PORT}`;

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
  /**
   * The port to start Showby on when nothing answers (U1): set when the server
   * is a plain http address on this machine and no token is used.
   */
  startPort?: number;
}

/** The port of an http://127.0.0.1 or http://localhost address, or undefined. */
export function loopbackPort(url: string): number | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" || parsed.pathname.replace(/\/+$/, "") !== "") return undefined;
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") return undefined;
  return parsed.port ? Number(parsed.port) : 80;
}

/** SHOWBY_URL, then the saved login, then the local default. */
export function resolveServer(ctx: Pick<Context, "env" | "platform">): Server {
  const login = readLogin(stateDir(ctx));
  const url = ctx.env.SHOWBY_URL
    ? normalizeUrl(ctx.env.SHOWBY_URL)
    : login
      ? normalizeUrl(login.url)
      : DEFAULT_SERVER;
  const token = tokenFor(ctx, url);
  const port = token ? undefined : loopbackPort(url);
  return port === undefined ? { url, token } : { url, token, startPort: port };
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

/** Where an ask goes: a project and a lane within it. */
export interface Where {
  project: string;
  lane: string;
}

/** "<project>/<lane>", as every command prints the pair. */
export function where(w: Where): string {
  return `${w.project}/${w.lane}`;
}

/**
 * --project, then SHOWBY_PROJECT, then the main repository's folder name inside
 * a git checkout (for a linked worktree, the repository it belongs to), then
 * the current folder's name.
 */
export function resolveProject(ctx: Pick<Context, "env" | "cwd">, flag?: string): string {
  const chosen = flag?.trim() || ctx.env.SHOWBY_PROJECT?.trim();
  if (chosen) return checkProject(chosen, flag?.trim() ? "--project" : "SHOWBY_PROJECT");
  const found = findGit(ctx.cwd)?.project ?? basename(resolve(ctx.cwd));
  // A folder name is used as it is, less anything a project name cannot hold.
  const cleaned = found.replace(/[/*]/g, "-").trim().slice(0, 100);
  return cleaned || DEFAULT_PROJECT;
}

/** --lane, then SHOWBY_LANE, then the branch inside a git checkout, then "main". */
export function resolveLane(ctx: Pick<Context, "env" | "cwd">, flag?: string): string {
  if (flag?.trim()) return flag.trim();
  if (ctx.env.SHOWBY_LANE?.trim()) return ctx.env.SHOWBY_LANE.trim();
  return findGit(ctx.cwd)?.branch ?? "main";
}

/** The project and the lane, each from its own flag, variable or the checkout. */
export function resolveWhere(
  ctx: Pick<Context, "env" | "cwd">,
  flags: { project?: string; lane?: string } = {},
): Where {
  return { project: resolveProject(ctx, flags.project), lane: resolveLane(ctx, flags.lane) };
}

function checkProject(name: string, from: string): string {
  if (ProjectName.safeParse(name).success) return name.trim();
  throw new Exit(
    EXIT.error,
    `${from} is "${name}", which is not a project name. A project name has 1 to 100 characters and no "/" or "*"; try "${name.replace(/[/*]/g, "-").slice(0, 100)}".`,
  );
}

interface GitCheckout {
  /** The folder name of the main repository. */
  project: string;
  branch?: string;
}

/** Finds the checkout holding `cwd`, reading git's files as `git rev-parse` would. */
function findGit(cwd: string): GitCheckout | undefined {
  let dir = resolve(cwd);
  for (;;) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) return readCheckout(dir, dotGit);
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The checkout at `dir`, or undefined when its ".git" is not one (it has no HEAD). */
function readCheckout(dir: string, dotGit: string): GitCheckout | undefined {
  let gitDir = dotGit;
  let project = basename(dir);
  try {
    if (statSync(dotGit).isFile()) {
      // A linked worktree or a submodule: ".git" is a file naming the real folder.
      const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
      if (!match?.[1]) return undefined;
      const target = match[1].trim();
      gitDir = isAbsolute(target) ? target : resolve(dirname(dotGit), target);
      // A linked worktree's folder names the repository it belongs to in
      // "commondir", which is what `git rev-parse --git-common-dir` prints. A
      // submodule has none and is a repository of its own.
      const common = readOptional(join(gitDir, "commondir"));
      if (common) project = repositoryName(resolve(gitDir, common));
    }
  } catch {
    return undefined;
  }
  const head = readOptional(join(gitDir, "HEAD"));
  return head === undefined ? undefined : { project, branch: branchOf(head) };
}

/** The folder of a repository from its git folder: "game/.git" is "game", "game.git" too. */
function repositoryName(commonDir: string): string {
  const name = basename(commonDir);
  if (name === ".git") return basename(dirname(commonDir));
  return name.endsWith(".git") ? name.slice(0, -".git".length) : name;
}

function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The branch HEAD names, or the short commit when it names none. */
function branchOf(head: string): string | undefined {
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
  if (ref?.[1]) return ref[1];
  return /^[0-9a-f]{7,}$/.test(head) ? head.slice(0, 7) : undefined;
}
