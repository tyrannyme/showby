// The site's promises to an agent that fetches it: the setup pointer and the
// line to give an agent come early in the page, the install commands are on
// it, and /setup.md is SETUP.md itself.
import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prefersMarkdown } from "./worker.ts";

const root = join(import.meta.dir, "..");
const dist = join(import.meta.dir, "dist");
const POINTER = "read https://showby.tyranny.me/setup.md and follow it";
const read = (...path: string[]) => readFileSync(join(...path), "utf8");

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
  const html = read(dist, "index.html");
  expect(html.slice(0, 3000)).toContain(POINTER);
  const text = asText(html);
  expect(text.slice(0, 600)).toContain(POINTER);
  expect(text.slice(0, 1500)).toContain("Set this up https://showby.tyranny.me");
});

test("tabbing follows the screen, and the skip link says where it goes", () => {
  const html = read(dist, "index.html");
  // The agents' line is first in the source but last on screen, so its link is not tabbed to.
  const agents = /<p class="agents"[\s\S]*?<\/p>/.exec(html)?.[0] ?? "";
  expect(agents).toContain(POINTER.split(" ")[1]!);
  for (const [link] of agents.matchAll(/<a [^>]*>/g)) expect(link).toContain('tabindex="-1"');
  const skip = /<a class="skip" href="#([\w-]+)">([^<]+)<\/a>/.exec(html);
  expect(skip?.slice(1)).toEqual(["start", "Skip to the line for your agent"]);
  expect(html).toMatch(/id="start">\s*<h2 class="give-label">Give your agent this one line/);
});

test("the install commands are in Set it up, after How it works", () => {
  const text = asText(read(dist, "index.html"));
  const install = text.indexOf("Install it yourself");
  expect(install).toBeGreaterThan(text.indexOf("How it works", 200));
  expect(text.indexOf("curl -fsSL https://showby.tyranny.me/install.sh | sh")).toBeGreaterThan(
    install,
  );
  expect(text.indexOf("irm https://showby.tyranny.me/install.ps1 | iex")).toBeGreaterThan(install);
});

test("every capture, recording and poster the page names is in the site", () => {
  const files = [...read(dist, "index.html").matchAll(/\/captures\/([\w.-]+)\?v=/g)];
  expect(files.some(([, file]) => file!.startsWith("hero-"))).toBe(true);
  for (const [, file] of files)
    expect(Bun.file(join(dist, "captures", file!)).size).toBeGreaterThan(0);
});

test("what agents and installers fetch is copied from its one source", () => {
  const setup = read(root, "SETUP.md");
  expect(read(dist, "setup.md")).toBe(setup);
  const firstCommand = /```[^\n]*\n([^\n]+)/.exec(setup)?.[1];
  if (firstCommand) expect(asText(read(dist, "index.html"))).toContain(firstCommand.trim());

  const llms = read(dist, "llms.txt");
  expect(llms).toBe(read(import.meta.dir, "src", "llms.txt"));
  expect(llms).toContain("setup.md");
  expect(llms).toContain("/themes.md");
  expect(read(dist, "themes.md")).toBe(read(root, "docs", "themes.md"));
  for (const file of ["install.sh", "install.ps1"]) {
    expect(readFileSync(join(dist, file))).toEqual(readFileSync(join(root, "scripts", file)));
  }
});

test("only a client that prefers Markdown to HTML gets the guide at /", () => {
  expect(prefersMarkdown("text/markdown")).toBe(true);
  expect(prefersMarkdown("text/markdown, text/html;q=0.9, */*;q=0.8")).toBe(true);
  expect(prefersMarkdown("text/html,application/xhtml+xml,*/*;q=0.8")).toBe(false);
  expect(prefersMarkdown("text/html, text/markdown")).toBe(false);
  expect(prefersMarkdown("*/*")).toBe(false);
  expect(prefersMarkdown(null)).toBe(false);
});
