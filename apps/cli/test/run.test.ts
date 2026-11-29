import { describe, expect, test } from "bun:test";
import { optionLabels } from "../src/commands/ask.ts";
import { cssTokens } from "../src/commands/admin.ts";
import { selfCommand } from "../src/platform.ts";
import { shellArgv } from "../src/waker/run.ts";
import { fakeClient, harness } from "./helpers.ts";

describe("arguments", () => {
  test("--help for the program and for each command", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["--help"])).toBe(0);
    expect(h.out()).toContain("Commands:");
    for (const name of ["ask", "answers", "wait", "waker", "token", "plugin", "theme", "serve"]) {
      const each = harness(fakeClient({}));
      expect(await each.run([name, "--help"])).toBe(0);
      expect(each.out()).toContain(`showby ${name}`);
    }
  });

  test("an unknown command or option exits 1 and says what to run", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["nope"])).toBe(1);
    expect(h.err()).toContain("showby --help");
    const h2 = harness(fakeClient({}));
    expect(await h2.run(["answers", "--bogus"])).toBe(1);
    expect(h2.err()).toContain("showby answers --help");
  });

  test("ask without files exits 1", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["ask", "Which?"])).toBe(1);
    expect(h.err()).toContain("at least one file");
  });

  test("ids must be numbers", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["show", "abc"])).toBe(1);
  });
});

describe("helpers", () => {
  test("--options labels: A, B, C, or --label values in order", () => {
    expect(optionLabels(3)).toEqual(["A", "B", "C"]);
    expect(optionLabels(3, ["warm", "cool"])).toEqual(["warm", "cool", "C"]);
  });

  test("CSS themes: custom properties under :root", () => {
    const css = `/* c */ :root { --background: #111; --accent: oklch(0.7 0.1 200); color: red }
      .x { --ignored: 1 }`;
    expect(cssTokens(css)).toEqual({ background: "#111", accent: "oklch(0.7 0.1 200)" });
  });

  test("the platform shell", () => {
    expect(shellArgv("echo hi", "linux")).toEqual(["sh", "-c", "echo hi"]);
    expect(shellArgv("echo hi", "win32", {})).toEqual(["cmd.exe", "/d", "/s", "/c", '"echo hi"']);
    expect(shellArgv('"C:\\a b\\x.exe" go', "win32", {}).at(-1)).toBe('""C:\\a b\\x.exe" go"');
  });

  test("re-running itself: script under bun, or a compiled binary", () => {
    expect(selfCommand("/repo/apps/cli/src/main.ts", "/usr/bin/bun")).toEqual([
      "/usr/bin/bun",
      "/repo/apps/cli/src/main.ts",
    ]);
    expect(selfCommand("/$bunfs/root/showby", "/usr/local/bin/showby")).toEqual([
      "/usr/local/bin/showby",
    ]);
    expect(selfCommand("B:\\~BUN\\root\\showby.exe", "C:\\showby.exe")).toEqual(["C:\\showby.exe"]);
  });
});
