// The site's promises to an agent that fetches it: the setup pointer and the
// first commands come early in the page, and /setup.md is SETUP.md itself.
import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const dist = join(import.meta.dir, "dist");
const POINTER = "read https://showby.tyranny.me/setup.md and follow it";

beforeAll(() => {
  const build = Bun.spawnSync([process.execPath, join(import.meta.dir, "build.ts")], {
    cwd: root,
    env: { ...process.env, SHOWBY_SETUP_MD: "" },
    stderr: "pipe",
  });
  if (build.exitCode !== 0) throw new Error(`The site did not build:\n${build.stderr}`);
});

/** The page as a text-only fetcher sees it: tags stripped, spaces collapsed. */
function asText(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/, "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

test("the page points agents to /setup.md in its first part", () => {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  expect(html.slice(0, 3000)).toContain(POINTER);
  const text = asText(html).slice(0, 2000);
  expect(text).toContain(POINTER);
  expect(text).toContain("Set this up https://showby.tyranny.me");
  expect(text).toContain("curl -fsSL https://showby.tyranny.me/install.sh | sh");
  expect(text).toContain("irm https://showby.tyranny.me/install.ps1 | iex");
});

test("/setup.md is the repository's SETUP.md, and the page shows its steps", () => {
  const setup = readFileSync(join(root, "SETUP.md"), "utf8");
  expect(readFileSync(join(dist, "setup.md"), "utf8")).toBe(setup);
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const firstCommand = /```[^\n]*\n([^\n]+)/.exec(setup)?.[1];
  if (firstCommand) expect(asText(html)).toContain(firstCommand.trim());
});

test("the install scripts are the repository's", () => {
  for (const file of ["install.sh", "install.ps1"]) {
    expect(readFileSync(join(dist, file))).toEqual(readFileSync(join(root, "scripts", file)));
  }
});

test("the site's scripts type-check", () => {
  const check = Bun.spawnSync(
    [process.execPath, "run", "tsc", "--noEmit", "-p", join(import.meta.dir, "tsconfig.json")],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  expect(`${check.stdout}${check.stderr}`).toBe("");
  expect(check.exitCode).toBe(0);
}, 60_000);

test("only a client that prefers Markdown to HTML gets the guide at /", async () => {
  const { prefersMarkdown } = await import("./worker.ts");
  expect(prefersMarkdown("text/markdown")).toBe(true);
  expect(prefersMarkdown("text/markdown, text/html;q=0.9, */*;q=0.8")).toBe(true);
  expect(prefersMarkdown("text/html,application/xhtml+xml,*/*;q=0.8")).toBe(false);
  expect(prefersMarkdown("text/html, text/markdown")).toBe(false);
  expect(prefersMarkdown("*/*")).toBe(false);
  expect(prefersMarkdown(null)).toBe(false);
});
