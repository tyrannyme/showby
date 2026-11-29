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
import { launch, type Clip, type Page, type Viewport } from "./cdp.ts";
import { box, click, frame, run, needs, scratch, servePage, shows, toAsk } from "./shots.ts";

const out = join(import.meta.dir, "src", "captures");

const DESK: Viewport = { width: 1440, height: 900, scale: 2 };
const PHONE: Viewport = { width: 390, height: 844, scale: 3, mobile: true };

needs("magick");
const work = scratch("captures");
mkdirSync(out, { recursive: true });
const { base, stop } = servePage();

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

/** The menu's region from the top of one part to the bottom of another, across its width. */
async function menuPart(page: Page, from: string, to: string): Promise<Clip> {
  const top = await box(page, from);
  const bottom = await box(page, to);
  const x = Math.floor(top.x);
  const y = Math.floor(top.y);
  const width = Math.ceil(top.x + top.width) - x;
  return { x, y, width, height: Math.ceil(bottom.y + bottom.height) - y };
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
  await click(phone, "Not now", 800);
  // A notice that an ask was put back fades on its own; wait it out for a clean capture.
  await phone.until(`!document.body.innerText.includes("Bring back")`, 30000);
  await toAsk(phone, "Which intro reads best");
  await frame(phone, 2600);
  await save("phone-answer", await phone.shot());
  await phone.close();

  // The desk: the three clips of ask #142 side by side, the question and the
  // answers in the column beside them.
  const desk = await browser.open(DESK);
  await desk.goto(`${base}/?mock`);
  await toAsk(desk, "Which intro reads best");
  await desk.until(`document.querySelectorAll('[aria-label="The take"] video').length === 3`);
  await frame(desk, 2600);
  await save("queue", await desk.shot());

  // The menu over it: the counts and the asks in front with their prices,
  // then the projects with their icons, pause and focus.
  await click(desk, "Menu");
  if (await shows(desk, "Dismiss")) await click(desk, "Dismiss");
  const inFront = `document.querySelector('section[aria-label="In front"]')`;
  const pace = await menuPart(desk, `${inFront}.previousElementSibling`, inFront);
  await save("pace", await desk.shot({ clip: pace }));
  const projects = `document.querySelector('section[aria-label="Projects"]')`;
  await save("projects", await desk.shot({ clip: await menuPart(desk, projects, projects) }));

  // The second look.
  await desk.goto(`${base}/review`);
  await desk.until(`document.querySelectorAll('[aria-label="The take"] video').length === 2`);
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
  stop();
  rmSync(work, { recursive: true, force: true });
}
