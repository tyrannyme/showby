import { describe, expect, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  DEFAULT_SERVER,
  resolveProject,
  resolveServer,
  resolveWhere,
  saveLogin,
  stateDir,
} from "../src/config.ts";
import { tempDir } from "./helpers.ts";

function git(cwd: string, ...args: string[]): string {
  const done = Bun.spawnSync(["git", ...args], { cwd, stderr: "pipe" });
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
  return done.stdout.toString().trim();
}

describe("project and lane", () => {
  test("J1: --project wins over SHOWBY_PROJECT, and --lane over SHOWBY_LANE", () => {
    const env = { SHOWBY_PROJECT: "envp", SHOWBY_LANE: "envl" };
    expect(resolveWhere({ env, cwd: tempDir() }, { project: "flagp", lane: "flagl" })).toEqual({
      project: "flagp",
      lane: "flagl",
    });
    expect(resolveWhere({ env, cwd: tempDir() })).toEqual({ project: "envp", lane: "envl" });
  });

  test("J1: a project name with a slash or star is refused with what to use instead", () => {
    expect(() => resolveProject({ env: {}, cwd: tempDir() }, "a/b")).toThrow(/try "a-b"/);
    expect(() => resolveProject({ env: { SHOWBY_PROJECT: "x*" }, cwd: tempDir() })).toThrow(
      /SHOWBY_PROJECT/,
    );
  });

  test("J1: inside a git checkout the project is the repository's folder and the lane its branch", () => {
    const root = join(tempDir(), "myrepo");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, "src", "deep"), { recursive: true });
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/feature/x\n");
    expect(resolveWhere({ env: {}, cwd: join(root, "src", "deep") })).toEqual({
      project: "myrepo",
      lane: "feature/x",
    });
  });

  test("J1: a linked worktree's project is the repository it belongs to, not its own folder", () => {
    const base = tempDir();
    const gitDir = join(base, "game", ".git", "worktrees", "wt");
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/topic\n");
    writeFileSync(join(gitDir, "commondir"), "../..\n");
    const wt = join(base, "elsewhere", "wt");
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, ".git"), `gitdir: ${gitDir}\n`);
    expect(resolveWhere({ env: {}, cwd: wt })).toEqual({ project: "game", lane: "topic" });
  });

  test.skipIf(!Bun.which("git"))(
    "J1: in a worktree made by git, the project matches git rev-parse --git-common-dir",
    () => {
      const base = tempDir();
      const repo = join(base, "game");
      mkdirSync(repo);
      git(repo, "init", "-q", "-b", "main");
      git(repo, "worktree", "add", "-q", "--orphan", "-b", "art/sky", join(base, "wt-sky"));
      const wt = join(base, "wt-sky");
      const common = git(wt, "rev-parse", "--path-format=absolute", "--git-common-dir");
      expect(basename(dirname(common))).toBe("game");
      expect(resolveWhere({ env: {}, cwd: wt })).toEqual({ project: "game", lane: "art/sky" });
      expect(resolveWhere({ env: {}, cwd: repo })).toEqual({ project: "game", lane: "main" });
    },
  );

  test("J1: a submodule is a project of its own", () => {
    const base = tempDir();
    const gitDir = join(base, "super", ".git", "modules", "lib");
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
    const lib = join(base, "super", "lib");
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, ".git"), `gitdir: ${gitDir}\n`);
    expect(resolveWhere({ env: {}, cwd: lib })).toEqual({ project: "lib", lane: "main" });
  });

  test("J1: outside git the project is the folder's name and the lane is main", () => {
    const dir = join(tempDir(), "plainfolder");
    mkdirSync(dir);
    expect(resolveWhere({ env: {}, cwd: dir })).toEqual({ project: "plainfolder", lane: "main" });
  });
});

describe("server and token", () => {
  test("default is the local server, and only then may it be started", () => {
    const server = resolveServer({ env: { SHOWBY_HOME: tempDir() } });
    expect(server).toEqual({ url: DEFAULT_SERVER, token: undefined, startPort: 4747 });
  });

  test("SHOWBY_URL, then the saved login", () => {
    const home = tempDir();
    saveLogin(home, { url: "https://saved.example/", token: "sby_saved" });
    expect(resolveServer({ env: { SHOWBY_HOME: home } })).toEqual({
      url: "https://saved.example",
      token: "sby_saved",
    });
    const env = { SHOWBY_HOME: home, SHOWBY_URL: "https://env.example", SHOWBY_TOKEN: "sby_env" };
    expect(resolveServer({ env })).toEqual({
      url: "https://env.example",
      token: "sby_env",
    });
  });

  test("U1: a loopback SHOWBY_URL with no token may be started on its own port", () => {
    const home = tempDir();
    const at = (url: string, token?: string) =>
      resolveServer({ env: { SHOWBY_HOME: home, SHOWBY_URL: url, SHOWBY_TOKEN: token } }).startPort;
    expect(at("http://127.0.0.1:4848")).toBe(4848);
    expect(at("http://localhost:5000/")).toBe(5000);
    expect(at("http://127.0.0.1:4848", "sby_x")).toBeUndefined();
    expect(at("https://127.0.0.1:4848")).toBeUndefined();
    expect(at("http://100.101.102.103:4747")).toBeUndefined();
    expect(at("http://127.0.0.1:4848/showby")).toBeUndefined();
  });

  test("the saved token is never sent to a different server", () => {
    const home = tempDir();
    saveLogin(home, { url: "https://saved.example", token: "sby_saved" });
    const server = resolveServer({
      env: { SHOWBY_HOME: home, SHOWBY_URL: "https://other.example" },
    });
    expect(server.token).toBeUndefined();
  });

  test.skipIf(process.platform === "win32")("the login file is private (0600)", () => {
    const path = saveLogin(tempDir(), { url: "https://x.example", token: "sby_x" });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe("state directory", () => {
  test("SHOWBY_HOME, else the platform's data directory", () => {
    expect(stateDir({ env: { SHOWBY_HOME: "/x/y" } })).toMatch(/y$/);
    expect(stateDir({ env: { HOME: "/h" }, platform: "linux" })).toBe(
      join("/h", ".local", "share", "showby"),
    );
    expect(stateDir({ env: { HOME: "/h" }, platform: "darwin" })).toBe(
      join("/h", "Library", "Application Support", "showby"),
    );
    expect(stateDir({ env: { LOCALAPPDATA: "C:\\L" }, platform: "win32" })).toBe(
      join("C:\\L", "showby"),
    );
  });
});
