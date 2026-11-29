import { describe, expect, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SERVER, resolveLane, resolveServer, saveLogin, stateDir } from "../src/config.ts";
import { tempDir } from "./helpers.ts";

describe("lane", () => {
  test("--lane wins over SHOWBY_LANE", () => {
    expect(resolveLane({ env: { SHOWBY_LANE: "env" }, cwd: tempDir() }, "flag")).toBe("flag");
    expect(resolveLane({ env: { SHOWBY_LANE: "env" }, cwd: tempDir() })).toBe("env");
  });

  test("inside a git checkout it is <repository folder>/<branch>", () => {
    const root = join(tempDir(), "myrepo");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, "src", "deep"), { recursive: true });
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/feature/x\n");
    expect(resolveLane({ env: {}, cwd: join(root, "src", "deep") })).toBe("myrepo/feature/x");
  });

  test("a worktree's .git file is followed", () => {
    const base = tempDir();
    const gitDir = join(base, "real-git", "worktrees", "wt");
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/topic\n");
    const wt = join(base, "wt");
    mkdirSync(wt);
    writeFileSync(join(wt, ".git"), `gitdir: ${gitDir}\n`);
    expect(resolveLane({ env: {}, cwd: wt })).toBe("wt/topic");
  });

  test("outside git it is the folder's name", () => {
    const dir = join(tempDir(), "plainfolder");
    mkdirSync(dir);
    expect(resolveLane({ env: {}, cwd: dir })).toBe("plainfolder");
  });
});

describe("server and token", () => {
  test("default is the local server, and only then may it be started", () => {
    const server = resolveServer({ env: { SHOWBY_HOME: tempDir() } });
    expect(server).toEqual({ url: DEFAULT_SERVER, token: undefined, isDefault: true });
  });

  test("SHOWBY_URL, then the saved login", () => {
    const home = tempDir();
    saveLogin(home, { url: "https://saved.example/", token: "sby_saved" });
    expect(resolveServer({ env: { SHOWBY_HOME: home } })).toEqual({
      url: "https://saved.example",
      token: "sby_saved",
      isDefault: false,
    });
    const env = { SHOWBY_HOME: home, SHOWBY_URL: "https://env.example", SHOWBY_TOKEN: "sby_env" };
    expect(resolveServer({ env })).toEqual({
      url: "https://env.example",
      token: "sby_env",
      isDefault: false,
    });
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
