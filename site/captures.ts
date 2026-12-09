// Captures the real page on its sample data (`?mock`) for the site, with
// headless Chrome, and encodes each capture as WebP (full and half size) with
// a PNG fallback. Then renders the Open Graph card from the queue capture.
//
//   bun run site/captures.ts
//
// Needs Chrome (or Chromium) and ImageMagick (`magick`). The build does not
// need either: the captures it writes are committed.
import { join } from "node:path";
import type { Page } from "./cdp.ts";
import { INTRO, box, click, frame, notNow, run, shoot, shows, takeClips, toAsk } from "./shots.ts";

const out = join(import.meta.dir, "src", "captures");

/** The menu's region from the top of one part to the bottom of another, across its width. */
async function menuPart(page: Page, from: string, to: string) {
  const top = await box(page, from);
  const bottom = await box(page, to);
  const x = Math.floor(top.x);
  const y = Math.floor(top.y);
  const width = Math.ceil(top.x + top.width) - x;
  return { x, y, width, height: Math.ceil(bottom.y + bottom.height) - y };
}

await shoot(["magick"], async ({ open, base, work }) => {
  async function save(name: string, png: Uint8Array): Promise<void> {
    const source = join(work, `${name}.png`);
    await Bun.write(source, png);
    await run`magick ${source} -strip -quality 82 ${join(out, `${name}.webp`)}`;
    await run`magick ${source} -strip -resize 50% -quality 80 ${join(out, `${name}-half.webp`)}`;
    await run`magick ${source} -strip -resize 50% -define png:compression-level=9 ${join(out, `${name}.png`)}`;
    console.log(`captured ${name}`);
  }

  // The phone first, while the notifications prompt has not been put away
  // (the desk shares its storage): the prompt, then the deck on the three clips.
  const phone = await open({ width: 390, height: 844, scale: 3, mobile: true });
  await phone.until(`document.body.innerText.includes("Turn on notifications")`);
  await Bun.sleep(400);
  await save("phone-notify", await phone.shot());
  await notNow(phone);
  await toAsk(phone, INTRO);
  await frame(phone);
  await save("phone-answer", await phone.shot());
  await phone.close();

  // The desk: the three clips of ask #142 side by side, the question and the
  // answers in the column beside them.
  const desk = await open({ width: 1440, height: 900, scale: 2 });
  await toAsk(desk, INTRO, 3);
  await frame(desk);
  await save("queue", await desk.shot());

  // The menu over it: the counts and the asks in front with their prices,
  // then the projects with their icons, pause and focus.
  await click(desk, "Menu");
  if (await shows(desk, "Dismiss")) await click(desk, "Dismiss");
  const inFront = `document.querySelector('section[aria-label="In front"]')`;
  await save(
    "pace",
    await desk.shot(await menuPart(desk, `${inFront}.previousElementSibling`, inFront)),
  );
  const projects = `document.querySelector('section[aria-label="Projects"]')`;
  await save("projects", await desk.shot(await menuPart(desk, projects, projects)));

  // The second look.
  await desk.goto(`${base}/review`);
  await takeClips(desk, 2);
  await frame(desk);
  await save("review", await desk.shot());
  await desk.close();

  // The Open Graph card, from the queue capture in the page's own look.
  const card = await open({ width: 1200, height: 630, scale: 1 }, "/site/src/og.html");
  await card.until(`document.fonts.status === "loaded" && document.images[0].complete`);
  const og = join(out, "og.png");
  await Bun.write(og, await card.shot());
  await run`magick ${og} -strip -define png:compression-level=9 ${og}`;
  console.log("captured og");
  await card.close();
});
