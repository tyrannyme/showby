// Captures the real page on its sample data (`?mock`) for the site, with
// headless Chrome, and encodes each capture as WebP (full and half size) with
// a PNG fallback. Then renders the Open Graph card from the queue capture.
//
//   bun run site/captures.ts
//
// Needs Chrome (or Chromium) and ImageMagick (`magick`). The build does not
// need either: the captures it writes are committed.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { FROM_APP, root } from "./assets.ts";
import { launch, type Clip, type Page, type Viewport } from "./cdp.ts";

const dist = join(root, "packages", "web", "dist");
const out = join(import.meta.dir, "src", "captures");
const work = join(import.meta.dir, ".captures");

const DESK: Viewport = { width: 1440, height: 900, scale: 2 };
const PHONE: Viewport = { width: 390, height: 844, scale: 3, mobile: true };

function run(command: string[], cwd = root): void {
  const result = Bun.spawnSync(command, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${command.join(" ")} failed.`);
}

if (!Bun.which("magick")) throw new Error("ImageMagick's `magick` is needed to encode WebP.");

run(["bun", "run", "--filter", "@showby/web", "build"]);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
mkdirSync(out, { recursive: true });

// The page is a single-page app: every path that is not a file gets index.html.
// /site/ serves this folder, and the app's fonts and icon are at their site
// paths, for the Open Graph card.
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (path.includes("..")) return new Response("No.", { status: 400 });
    if (path.startsWith("/site/"))
      return new Response(Bun.file(join(import.meta.dir, path.slice(6))));
    const fromApp = FROM_APP[path.slice(1)];
    if (fromApp) return new Response(Bun.file(fromApp));
    const file = Bun.file(join(dist, path));
    if (path !== "/" && (await file.exists())) return new Response(file);
    return new Response(Bun.file(join(dist, "index.html")));
  },
});
const base = `http://127.0.0.1:${server.port}`;

/** Clicks the first button or link whose text or label matches. */
async function click(page: Page, text: string): Promise<void> {
  const found = await page.eval<boolean>(`(() => {
    const want = ${JSON.stringify(text)};
    const all = [...document.querySelectorAll("button, a")];
    const hit = all.find((el) => el.getAttribute("aria-label") === want)
      ?? all.find((el) => el.innerText.replace(/\\s+/g, " ").trim().startsWith(want));
    if (hit) hit.click();
    return Boolean(hit);
  })()`);
  if (!found) throw new Error(`Nothing to click named "${text}".`);
  await Bun.sleep(600);
}

/**
 * Plays the clips with the page's own play button for a moment and pauses
 * them, so the takes show a picture and the play bar says where they are.
 */
async function frame(page: Page, ms: number): Promise<void> {
  await page.until(
    `[...document.querySelectorAll("video")].every((v) => v.readyState >= 2)`,
    15000,
  );
  await click(page, "Play");
  await Bun.sleep(ms);
  await click(page, "Pause");
  await Bun.sleep(400);
}

async function save(name: string, png: Uint8Array): Promise<void> {
  const source = join(work, `${name}.png`);
  await Bun.write(source, png);
  run(["magick", source, "-strip", "-quality", "82", join(out, `${name}.webp`)]);
  run([
    "magick",
    source,
    "-strip",
    "-resize",
    "50%",
    "-quality",
    "80",
    join(out, `${name}-half.webp`),
  ]);
  run([
    "magick",
    source,
    "-strip",
    "-resize",
    "50%",
    "-define",
    "png:compression-level=9",
    join(out, `${name}.png`),
  ]);
  console.log(`captured ${name}`);
}

const browser = await launch();
try {
  // The phone first, while the notifications prompt has not been put away
  // (the desk shares its storage): the prompt, then the deck on the three clips.
  const phone = await browser.open(PHONE);
  await phone.goto(`${base}/?mock`);
  await phone.until(`document.body.innerText.includes("Turn on notifications")`);
  await Bun.sleep(400);
  await save("phone-notify", await phone.shot());
  await click(phone, "Not now");
  await Bun.sleep(800);
  // A notice that an ask was put back fades on its own; wait it out for a clean capture.
  await phone.until(`!document.body.innerText.includes("Bring back")`, 30000);
  for (let tries = 0; tries < 6; tries++) {
    if (await phone.eval<boolean>(`document.body.innerText.includes("Which intro reads best")`))
      break;
    await click(phone, "Next");
  }
  await phone.until(`document.body.innerText.includes("Which intro reads best")`);
  await frame(phone, 2600);
  await save("phone-answer", await phone.shot());
  await phone.close();

  // The desk: three clips side by side, then the projects control over it.
  const desk = await browser.open(DESK);
  await desk.goto(`${base}/?mock`);
  await desk.until(`document.body.innerText.includes("#142")`);
  if (await desk.eval<boolean>(`document.body.innerText.includes("Dismiss")`)) {
    await click(desk, "Dismiss");
  }
  await click(desk, "#142");
  await desk.until(`document.querySelectorAll("video").length === 3`);
  await frame(desk, 2600);
  await save("queue", await desk.shot());
  await save("strip", await desk.shot({ clip: { x: 0, y: 856, width: 1440, height: 44 } }));

  await click(desk, "All projects");
  const projects: Clip = { x: 720, y: 0, width: 720, height: 250 };
  await save("projects", await desk.shot({ clip: projects }));

  // The second look.
  await desk.goto(`${base}/review`);
  await desk.until(`document.querySelectorAll("video").length === 2`);
  await frame(desk, 2600);
  await save("review", await desk.shot());
  await desk.close();

  // The Open Graph card, from the queue capture in the page's own look.
  const card = await browser.open({ width: 1200, height: 630, scale: 1 });
  await card.goto(`${base}/site/src/og.html`);
  await card.until(`document.fonts.status === "loaded" && document.images[0].complete`);
  await Bun.write(join(out, "og.png"), await card.shot());
  run([
    "magick",
    join(out, "og.png"),
    "-strip",
    "-define",
    "png:compression-level=9",
    join(out, "og.png"),
  ]);
  console.log("captured og");
  await card.close();
} finally {
  await browser.close();
  server.stop(true);
  rmSync(work, { recursive: true, force: true });
}
