// The site's promises to an agent that fetches it: the setup pointer and the
// line to give an agent come early in the page, the install commands are on
// it, and /setup.md is SETUP.md itself.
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

const page = () => readFileSync(join(dist, "index.html"), "utf8");

test("the page points agents to /setup.md in its first part", () => {
  const html = page();
  expect(html.slice(0, 3000)).toContain(POINTER);
  const text = asText(html);
  expect(text.slice(0, 600)).toContain(POINTER);
  expect(text.slice(0, 1500)).toContain("Set this up https://showby.tyranny.me");
});

test("the page's headline is the one chosen", () => {
  expect(/<h1 id="title">([\s\S]*?)<\/h1>/.exec(page())?.[1]).toBe(
    "Five agents, five chat windows, and only one of you.",
  );
});

test("the install commands are in Set it up, after How it works", () => {
  const text = asText(page());
  const install = text.indexOf("Install it yourself");
  expect(install).toBeGreaterThan(text.indexOf("How it works", 200));
  expect(text.indexOf("curl -fsSL https://showby.tyranny.me/install.sh | sh")).toBeGreaterThan(
    install,
  );
  expect(text.indexOf("irm https://showby.tyranny.me/install.ps1 | iex")).toBeGreaterThan(install);
});

test("every recording and poster the page names is in the site", () => {
  const files = [...page().matchAll(/\/captures\/(hero-[\w.-]+)\?v=/g)].map(([, file]) => file!);
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) expect(Bun.file(join(dist, "captures", file)).size).toBeGreaterThan(0);
});

test("/setup.md is the repository's SETUP.md, and the page shows its steps", () => {
  const setup = readFileSync(join(root, "SETUP.md"), "utf8");
  expect(readFileSync(join(dist, "setup.md"), "utf8")).toBe(setup);
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const firstCommand = /```[^\n]*\n([^\n]+)/.exec(setup)?.[1];
  if (firstCommand) expect(asText(html)).toContain(firstCommand.trim());
});

test("/llms.txt is served as written", () => {
  const llms = readFileSync(join(import.meta.dir, "src", "llms.txt"), "utf8");
  expect(readFileSync(join(dist, "llms.txt"), "utf8")).toBe(llms);
  expect(llms).toContain("setup.md");
});

test("/themes.md is the repository's docs/themes.md, and llms.txt lists it", () => {
  const guide = readFileSync(join(root, "docs", "themes.md"), "utf8");
  expect(readFileSync(join(dist, "themes.md"), "utf8")).toBe(guide);
  expect(guide).toContain("showby theme new");
  expect(readFileSync(join(dist, "llms.txt"), "utf8")).toContain("/themes.md");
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
