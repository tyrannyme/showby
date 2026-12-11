import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeClient, harness, tempDir } from "./helpers.ts";

describe("messages that say what to do next", () => {
  test("a question that starts with - is told to go after --, and an unknown flag is named", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["ask", "-1 or +1?", "a.png"])).toBe(1);
    expect(h.err()).toBe(
      'A question that starts with "-" reads as an option. Put it after --, with any options before the --, as in: showby ask -- "-1 or +1?" <files…>\n',
    );

    const flag = harness(fakeClient({}));
    expect(await flag.run(["ask", "q", "a.png", "--bogus"])).toBe(1);
    expect(flag.err()).toContain(
      '"--bogus" is not an option of showby ask. Run "showby ask --help" to see its options.',
    );
    // A known option's value is not mistaken for an unknown one.
    const value = harness(fakeClient({}));
    expect(await value.run(["ask", "q", "--note", "x", "-z"])).toBe(1);
    expect(value.err()).toContain('"-z" is not an option of showby ask.');
  });

  test("a folder or an unreadable file given to ask says which, and what to do", async () => {
    const cwd = tempDir();
    mkdirSync(join(cwd, "d"));
    const h = harness(fakeClient({}), { cwd });
    expect(await h.run(["ask", "q", "d", "--choice", "x"])).toBe(1);
    expect(h.err()).toContain("d is a folder, not a file. Name the files in it one by one");
    // A readable file gets past the check, to the upload.
    writeFileSync(join(cwd, "ok.png"), "x");
    const ok = harness(fakeClient({}), { cwd });
    await ok.run(["ask", "q", "ok.png"]);
    expect(ok.err()).toContain("unexpected call");

    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      writeFileSync(join(cwd, "locked.png"), "x");
      chmodSync(join(cwd, "locked.png"), 0o000);
      const locked = harness(fakeClient({}), { cwd });
      expect(await locked.run(["ask", "q", "locked.png"])).toBe(1);
      expect(locked.err()).toContain("The file locked.png cannot be read");
      expect(locked.err()).not.toContain("EACCES");
    }
  });

  test("token new warns when a project or lane limit meets a scope it does not cover", async () => {
    const made = { secret: "sby_x", token: { id: 1, name: "reviewer" } };
    const h = harness(fakeClient({ createToken: () => made }));
    expect(
      await h.run(["token", "new", "reviewer", "--scope", "review", "--project", "game"]),
    ).toBe(0);
    expect(h.err()).toContain(
      "warning: --project and --lane limit only asking, withdrawing and reading answers. The review scope reaches every project and lane.",
    );

    const agent = harness(fakeClient({ createToken: () => made }));
    expect(await agent.run(["token", "new", "agent", "--scope", "ask", "--project", "game"])).toBe(
      0,
    );
    expect(agent.err()).not.toContain("warning");
  });
});
