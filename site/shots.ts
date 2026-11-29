// What the capture scripts share: the real page built and served on its
// sample data, and the few moves that drive it. site/captures.ts makes the
// site's stills, site/readme.ts the README's pictures and site/recording.ts the
// hero recordings, all from the same page in headless Chrome.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FROM_APP, root } from "./assets.ts";
import type { Page } from "./cdp.ts";

export const dist = join(root, "packages", "web", "dist");

/** Runs a command, and throws with its error output if it fails. */
export function run(command: string[], cwd = root): string {
  const result = Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`${command.join(" ")} failed:\n${result.stderr}${result.stdout}`);
  }
  return result.stdout.toString();
}

/** Throws unless every tool is on PATH. */
export function needs(...tools: string[]): void {
  for (const tool of tools) {
    if (!Bun.which(tool)) throw new Error(`${tool} is needed to make the captures.`);
  }
}

/** A scratch folder in the system's temp folder, for frames and sources. */
export function scratch(name: string): string {
  return mkdtempSync(join(tmpdir(), `showby-${name}-`));
}

/**
 * Builds the page and serves it. The page is a single-page app: every path
 * that is not a file gets index.html. /site/ serves the site's folder, and the
 * app's fonts and icon are at their site paths, for pages the scripts render
 * themselves, such as the Open Graph card; `files` adds more, by path.
 */
export function servePage(files: Record<string, string> = {}): { base: string; stop: () => void } {
  run(["bun", "run", "--filter", "@showby/web", "build"]);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      if (path.includes("..")) return new Response("No.", { status: 400 });
      if (path.startsWith("/site/")) {
        return new Response(Bun.file(join(import.meta.dir, path.slice(6))));
      }
      const fromApp = files[path] ?? FROM_APP[path.slice(1)];
      if (fromApp) return new Response(Bun.file(fromApp));
      const file = Bun.file(join(dist, path));
      if (path !== "/" && (await file.exists())) return new Response(file);
      return new Response(Bun.file(join(dist, "index.html")));
    },
  });
  return { base: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

/**
 * Where the first visible button, link or tab whose label is this, or whose
 * text or label starts with it, sits in CSS pixels; with `lowest`, the one
 * lowest on the screen, such as an answer row under a tab of the same name.
 */
export async function find(
  page: Page,
  text: string,
  lowest = false,
): Promise<{ x: number; y: number }> {
  const at = await page.eval<{ x: number; y: number } | null>(`(() => {
    const want = ${JSON.stringify(text)};
    const all = [...document.querySelectorAll("button, a, [role=tab]")]
      .filter((el) => el.getClientRects().length > 0);
    if (${lowest}) all.reverse();
    const hit = all.find((el) => el.getAttribute("aria-label") === want)
      ?? all.find((el) => el.innerText.replace(/\\s+/g, " ").trim().startsWith(want))
      ?? all.find((el) => (el.getAttribute("aria-label") ?? "").startsWith(want));
    if (!hit) return null;
    const r = hit.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (!at) throw new Error(`Nothing to press named "${text}".`);
  return at;
}

/** A real mouse click on the button, as a person's would be. */
export async function click(page: Page, text: string, settle = 600): Promise<void> {
  const { x, y } = await find(page, text);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
  // Out of the way, so no hover look stays in the capture.
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
  await Bun.sleep(settle);
}

/** Whether the page shows this text. */
export function shows(page: Page, text: string): Promise<boolean> {
  return page.eval<boolean>(`document.body.innerText.includes(${JSON.stringify(text)})`);
}

/** Moves through the asks in front with Next until the one with this question is on screen. */
export async function toAsk(page: Page, question: string): Promise<void> {
  for (let tries = 0; tries < 8; tries++) {
    if (await shows(page, question)) return;
    await click(page, "Next", 400);
  }
  if (!(await shows(page, question))) throw new Error(`No ask in front asks "${question}".`);
}

/** Waits until every clip of the take on screen can show a picture. */
export async function clipsReady(page: Page): Promise<void> {
  await page.until(
    `[...document.querySelectorAll("video")].every((v) => v.readyState >= 2)`,
    15000,
  );
}

/**
 * Plays the clips with the page's own play button for a moment and pauses
 * them, so the takes show a picture and the play bar says where they are.
 */
export async function frame(page: Page, ms: number): Promise<void> {
  await clipsReady(page);
  await click(page, "Play");
  await Bun.sleep(ms);
  await click(page, "Pause", 400);
}

/** One key, as the keyboard sends it; `alt` holds Alt. */
export async function key(page: Page, name: string, alt = false): Promise<void> {
  const named: Record<string, [string, number]> = {
    Enter: ["Enter", 13],
    Escape: ["Escape", 27],
    " ": ["Space", 32],
    "/": ["Slash", 191],
    "?": ["Slash", 191],
    "+": ["Equal", 187],
    "-": ["Minus", 189],
  };
  const [code, keyCode] = named[name] ?? [
    /^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : `Digit${name}`,
    name.toUpperCase().charCodeAt(0),
  ];
  const common = {
    key: name,
    code,
    windowsVirtualKeyCode: keyCode,
    modifiers: (alt ? 1 : 0) | (name === "?" || name === "+" ? 8 : 0),
  };
  const text = name.length === 1 && !alt ? { text: name } : {};
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...common, ...text });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
}

/** Where an element sits, in CSS pixels, found by a selector or by a heading's text. */
export async function box(
  page: Page,
  expression: string,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const rect = await page.eval<{ x: number; y: number; width: number; height: number } | null>(
    `(() => { const el = ${expression}; if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
  );
  if (!rect) throw new Error(`Nothing on the page matches ${expression}.`);
  return rect;
}
