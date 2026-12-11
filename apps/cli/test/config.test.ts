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
  test("--project wins over SHOWBY_PROJECT, and --lane over SHOWBY_LANE; a bad name is refused", () => {
    const env = { SHOWBY_PROJECT: "envp", SHOWBY_LANE: "envl" };
    expect(resolveWhere({ env, cwd: tempDir() }, { project: "flagp", lane: "flagl" })).toEqual({
      project: "flagp",
      lane: "flagl",
    });
    expect(resolveWhere({ env, cwd: tempDir() })).toEqual({ project: "envp", lane: "envl" });
    // A project name with a slash or star is refused with what to use instead.
    expect(() => resolveProject({ env: {}, cwd: tempDir() }, "a/b")).toThrow(/try "a-b"/);
    expect(() => resolveProject({ env: { SHOWBY_PROJECT: "x*" }, cwd: tempDir() })).toThrow(
      /SHOWBY_PROJECT/,
    );
  });

  test("inside a git checkout the project is the repository's folder and the lane its branch, and outside it the folder and main", () => {
    const root = join(tempDir(), "myrepo");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, "src", "deep"), { recursive: true });
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/feature/x\n");
    expect(resolveWhere({ env: {}, cwd: join(root, "src", "deep") })).toEqual({
      project: "myrepo",
      lane: "feature/x",
    });

    // A linked worktree's project is the repository it belongs to, not its own folder.
    const base = tempDir();
    const gitDir = join(base, "game", ".git", "worktrees", "wt");
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/topic\n");
    writeFileSync(join(gitDir, "commondir"), "../..\n");
    const wt = join(base, "elsewhere", "wt");
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, ".git"), `gitdir: ${gitDir}\n`);
    expect(resolveWhere({ env: {}, cwd: wt })).toEqual({ project: "game", lane: "topic" });

    // A submodule is a project of its own.
    const sub = join(base, "super", ".git", "modules", "lib");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, "HEAD"), "ref: refs/heads/main\n");
    const lib = join(base, "super", "lib");
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, ".git"), `gitdir: ${sub}\n`);
    expect(resolveWhere({ env: {}, cwd: lib })).toEqual({ project: "lib", lane: "main" });

    const plain = join(tempDir(), "plainfolder");
    mkdirSync(plain);
    expect(resolveWhere({ env: {}, cwd: plain })).toEqual({ project: "plainfolder", lane: "main" });
  });

  test.skipIf(!Bun.which("git"))(
    "in a worktree made by git, the project matches git rev-parse --git-common-dir",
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
});

const reftable = (() => {
  if (!Bun.which("git")) return false;
  const done = Bun.spawnSync(["git", "init", "-q", "--ref-format=reftable", tempDir()]);
  return done.exitCode === 0;
})();

describe.skipIf(!reftable)("a reftable repository", () => {
  test("the lane is the branch git reports, in the repository and in a linked worktree", () => {
    const base = tempDir();
    const repo = join(base, "rt");
    git(base, "init", "-q", "--ref-format=reftable", "-b", "feature/x", repo);
    expect(resolveWhere({ env: {}, cwd: repo })).toEqual({ project: "rt", lane: "feature/x" });
    git(repo, "worktree", "add", "-q", "--orphan", "-b", "art/sky", join(base, "wt"));
    expect(resolveWhere({ env: {}, cwd: join(base, "wt") })).toEqual({
      project: "rt",
      lane: "art/sky",
    });
    // Detached, the lane is the short commit, as in an ordinary repository.
    git(
      repo,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "x",
    );
    git(repo, "checkout", "-q", "--detach");
    const commit = git(repo, "rev-parse", "--short=7", "HEAD");
    expect(resolveWhere({ env: {}, cwd: repo }).lane).toBe(commit);
  });
});

describe("server and token", () => {
  test("SHOWBY_URL, then the saved login, then the local server, which alone may be started", () => {
    const server = resolveServer({ env: { SHOWBY_HOME: tempDir() } });
    expect(server).toEqual({ url: DEFAULT_SERVER, token: undefined, startPort: 4747 });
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
    // A loopback SHOWBY_URL with no token may be started on its own port.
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
