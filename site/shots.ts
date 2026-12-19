// What the picture scripts share: the real page built and served by a sample
// Showby (packages/web/scripts/sample.ts), and the few moves that drive it.
// site/captures.ts makes the site's stills, site/readme.ts the README's
// pictures and site/recording.ts the hero recordings, all in headless Chrome.
import { $ } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSample } from "../packages/web/scripts/sample.ts";
import { FROM_APP, root } from "./assets.ts";
import { launch, type Page, type Viewport } from "./cdp.ts";

export const INTRO = "Which intro reads best";

/** Runs a command, written as a Bun shell template, and throws with its error output if it fails. */
export async function run(
  command: TemplateStringsArray,
  ...values: Parameters<typeof $>[1][]
): Promise<string> {
  const result = await $(command, ...values)
    .cwd(root)
    .nothrow()
    .quiet();
  if (result.exitCode !== 0) {
    throw new Error(`${String.raw(command, ...values)} failed:\n${result.stderr}${result.stdout}`);
  }
  return result.text();
}

/**
 * Builds the page, starts the sample Showby at `base` and Chrome, and runs
 * `make` with a way to open a page at a path and a scratch folder; then stops
 * them all and removes the folder. `as` "remote" opens a remote Showby signed
 * in, and "signed-out" the same one signed out. `again` starts the sample over
 * at the same address, so pages keep what they stored. `remote` gives the remote one, to seed
 * more on it through its client. /site/ serves the site's
 * folder, /work/ the scratch folder, and the app's fonts and icon are at their
 * site paths, for pages the scripts render themselves, such as the Open Graph card.
 */
export async function shoot(
  tools: string[],
  make: (on: {
    open: (viewport: Viewport, path?: string, as?: "remote" | "signed-out") => Promise<Page>;
    base: string;
    work: string;
    again: () => Promise<void>;
    remote: () => ReturnType<typeof startSample>;
  }) => Promise<void>,
): Promise<void> {
  for (const tool of tools) {
    if (!Bun.which(tool)) throw new Error(`${tool} is needed to make the captures.`);
  }
  const work = mkdtempSync(join(tmpdir(), "showby-pictures-"));
  await run`bun run --filter @showby/web build`;
  const files = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      if (path.includes("..")) return new Response("No.", { status: 400 });
      const file = path.startsWith("/site/")
        ? join(import.meta.dir, path.slice(6))
        : path.startsWith("/work/")
          ? join(work, path.slice(6))
          : FROM_APP[path.slice(1)];
      return file ? new Response(Bun.file(file)) : new Response("Not here.", { status: 404 });
    },
  });
  let local = await startSample();
  let started: ReturnType<typeof startSample> | undefined;
  const remote = () => (started ??= startSample("remote"));
  const browser = await launch();
  try {
    const open = async (viewport: Viewport, path = "/", as?: "remote" | "signed-out") => {
      const page = await browser.open(viewport);
      let base = local.url;
      if (/^\/(site|work)\//.test(path)) base = files.url.origin;
      else if (as) {
        const { url, cookie } = await remote();
        const [name, value] = cookie!.split("=") as [string, string];
        await page.send("Network.clearBrowserCookies");
        if (as === "remote") await page.send("Network.setCookie", { name, value, url });
        base = url;
      }
      await page.goto(base + path);
      return page;
    };
    const again = async () => {
      await local.stop();
      local = await startSample("open", Number(new URL(local.url).port));
    };
    await make({ open, base: local.url, work, again, remote });
  } finally {
    await browser.close();
    files.stop(true);
    await local.stop();
    await (await started)?.stop();
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Where the first visible button, link or tab whose label is this, or whose
 * text or label starts with it, sits in CSS pixels.
 */
export async function find(page: Page, text: string) {
  const at = await page.eval<{ x: number; y: number } | null>(`(() => {
    const want = ${JSON.stringify(text)};
    const all = [...document.querySelectorAll("button, a, [role=tab]")]
      .filter((el) => el.getClientRects().length > 0);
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

/**
 * Moves through the asks in front with Next until the one with this question
 * is on screen, and with `clips`, until the take shows that many clips (the
 * answer rows show small ones of their own).
 */
export async function toAsk(page: Page, question: string, clips?: number): Promise<void> {
  await page.until(`document.querySelector('[aria-label="Next"]')`);
  for (let tries = 0; tries < 8 && !(await shows(page, question)); tries++) {
    await click(page, "Next", 400);
  }
  if (!(await shows(page, question))) throw new Error(`No ask in front asks "${question}".`);
  if (clips) await takeClips(page, clips);
}

export function takeClips(page: Page, count: number): Promise<void> {
  return page.until(
    `document.querySelectorAll('[aria-label="The take"] video').length === ${count}`,
  );
}

/** Puts the notifications offer away if it shows, and waits out the notice that an ask was put back. */
export async function notNow(page: Page): Promise<void> {
  if (await shows(page, "Turn on notifications")) await click(page, "Not now", 800);
  await page.until(`!document.body.innerText.includes("Bring back")`, 30000);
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
export async function frame(page: Page, ms = 2600): Promise<void> {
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
    "\\": ["Backslash", 220],
  };
  const [code, keyCode] = named[name] ?? [
    /^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : `Digit${name}`,
    name.toUpperCase().charCodeAt(0),
  ];
  const common = { key: name, code, windowsVirtualKeyCode: keyCode, modifiers: alt ? 1 : 0 };
  const text = name.length === 1 && !alt ? { text: name } : {};
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...common, ...text });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
}

/** Where an element sits, in CSS pixels, found by an expression that gives it. */
export async function box(page: Page, expression: string) {
  const rect = await page.eval<{ x: number; y: number; width: number; height: number } | null>(
    `(() => { const el = ${expression}; if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
  );
  if (!rect) throw new Error(`Nothing on the page matches ${expression}.`);
  return rect;
}
