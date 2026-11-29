// SETUP.md and the recipes give an agent the same paragraph; these fail if they drift.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** Every quoted line ("> …") of a Markdown file, without the "> ". */
function quotes(markdown: string): string[] {
  return markdown
    .split("\n")
    .filter((each) => each.startsWith("> "))
    .map((each) => each.slice(2));
}

const canonical = quotes(read("recipes/README.md"))[0] ?? "";
const WAKE = "If you have nothing left to do, stop instead";

describe("the paragraph", () => {
  test("U1: SETUP.md gives the canonical paragraph from recipes/README.md word for word", () => {
    expect(canonical).toStartWith("When you have made something a person must judge");
    expect(quotes(read("SETUP.md"))[0]).toBe(canonical);
  });

  for (const [tool, file] of [
    ["Claude Code", "recipes/claude-code.md"],
    ["Codex", "recipes/codex.md"],
  ] as const) {
    test(`U1: the ${tool} recipe is the canonical paragraph plus the wake sentence SETUP.md gives`, () => {
      const paragraph = quotes(read(file))[0] ?? "";
      expect(paragraph).toStartWith(`${canonical} ${WAKE}`);
      const wake = paragraph.slice(canonical.length + 1);
      expect(quotes(read("SETUP.md"))).toContain(wake);
    });
  }

  test("U1: SETUP.md stays short enough to be read whole", () => {
    expect(read("SETUP.md").split("\n").length).toBeLessThan(130);
  });
});
