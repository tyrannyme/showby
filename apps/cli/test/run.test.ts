import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { cssTokens } from "../src/commands/theme.ts";
import { backgroundOptions, selfCommand } from "../src/platform.ts";
import { shellArgv } from "../src/waker/run.ts";
import { fakeClient, harness } from "./helpers.ts";

describe("arguments", () => {
  test("--help for the program and each command; a wrong command, option, file or id exits 1 and says what to run", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["--help"])).toBe(0);
    expect(h.out()).toContain("Commands:");
    for (const name of ["ask", "answers", "wait", "waker", "token", "plugin", "theme", "serve"]) {
      const each = harness(fakeClient({}));
      expect(await each.run([name, "--help"])).toBe(0);
      expect(each.out()).toContain(`showby ${name}`);
    }
    const project = harness(fakeClient({}));
    expect(await project.run(["project", "--help"])).toBe(0);
    expect(project.out()).toContain("square, simple and readable at 20 pixels");

    const bad = (argv: string[], says: string) => async () => {
      const each = harness(fakeClient({}));
      expect(await each.run(argv)).toBe(1);
      expect(each.err()).toContain(says);
    };
    await bad(["nope"], "showby --help")();
    await bad(["answers", "--bogus"], "showby answers --help")();
    await bad(["ask", "Which?"], "at least one file")();
    await bad(["show", "abc"], 'such as "showby show 12"')();
  });
});

describe("helpers", () => {
  test("CSS themes: custom properties under :root", () => {
    const css = `/* c */ :root { --background: #111; --accent: oklch(0.7 0.1 200); color: red }
      .x { --ignored: 1 }`;
    expect(cssTokens(css)).toEqual({ background: "#111", accent: "oklch(0.7 0.1 200)" });
  });

  test("the platform shell, and re-running itself as a script under bun or a compiled binary", () => {
    expect(shellArgv("echo hi", "linux")).toEqual(["sh", "-c", "echo hi"]);
    expect(shellArgv("echo hi", "win32", {})).toEqual(["cmd.exe", "/d", "/s", "/c", '"echo hi"']);
    expect(shellArgv('"C:\\a b\\x.exe" go', "win32", {}).at(-1)).toBe('""C:\\a b\\x.exe" go"');
    expect(selfCommand("/repo/apps/cli/src/main.ts", "/usr/bin/bun")).toEqual([
      "/usr/bin/bun",
      "/repo/apps/cli/src/main.ts",
    ]);
    expect(selfCommand("/$bunfs/root/showby", "/usr/local/bin/showby")).toEqual([
      "/usr/local/bin/showby",
    ]);
    expect(selfCommand("B:\\~BUN\\root\\showby.exe", "C:\\showby.exe")).toEqual(["C:\\showby.exe"]);
  });

  test("a background waker or server runs in the state directory, without the agent's token", () => {
    const options = backgroundOptions(join("state", "waker.log"), {
      SHOWBY_TOKEN: "agent-token",
      SHOWBY_HOME: "state",
      PATH: "/bin",
    });
    expect(options.cwd).toBe(resolve("state"));
    expect(options.env).toEqual({ SHOWBY_HOME: resolve("state"), PATH: "/bin" });
  });
});
