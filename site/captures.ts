// Makes the site's pictures: the real page on a scratch Showby, holding asks about a made-up
// harbour game (site/harbour), in headless Chrome. Each is written as WebP at full and half
// size. Then the Open Graph card, from the desk's picture.
//
//   bun run site/captures.ts
//
// Needs Chrome (or Chromium) and ImageMagick (`magick`). The build does not
// need either: the captures it writes are committed.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AskInput } from "../packages/protocol/src/index.ts";
import { startShowby } from "../packages/web/scripts/sample.ts";
import { FROM_APP } from "./assets.ts";
import { launch, type Page, type Viewport } from "./cdp.ts";
import { notNow, run } from "./shots.ts";

const out = join(import.meta.dir, "src", "captures");
const harbour = join(import.meta.dir, "harbour");

if (!Bun.which("magick")) throw new Error("magick is needed to make the captures.");
await run`bun run --filter @showby/web build`;
const work = mkdtempSync(join(tmpdir(), "showby-captures-"));
const showby = await startShowby(false);
const { client, url } = showby;
/** The Open Graph card's page, with the files it names at their site paths. */
const files = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const path = new URL(request.url).pathname.slice(1);
    return new Response(Bun.file(FROM_APP[path] ?? join(import.meta.dir, "src", path)));
  },
});
const browser = await launch();

async function put(file: string): Promise<string> {
  const bytes = await Bun.file(join(harbour, file)).bytes();
  const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  await client.putBlob(sha, bytes);
  return sha;
}
const picture = async (file: string) =>
  ({ name: file, mime: "image/jpeg", kind: "picture", blob: await put(file) }) as const;

/** Asks and fyis from two projects, oldest first. */
async function seed() {
  const ask = (rest: Partial<AskInput> & Pick<AskInput, "question">) =>
    client.ask({
      project: "tidepost",
      lane: "harbour",
      kind: "ask",
      again: true,
      choices: [],
      files: [],
      ...rest,
    });
  await ask({
    question: "Which lighthouse should the harbour get?",
    note: "It's the first thing players see when they sail in.",
    thing: "lighthouse",
    choices: [
      { label: "Striped tower", description: "Tall and classic; seen from every island", file: 0 },
      { label: "Stone keep", description: "Low and old, with the light near the water", file: 1 },
      { label: "Lantern house", description: "On timber legs, like the jetties", file: 2 },
    ],
    files: [await picture("striped.jpg"), await picture("keep.jpg"), await picture("lantern.jpg")],
  });
  await ask({
    project: "website",
    lane: "shop",
    question: "Ship the new checkout today?",
    choices: [{ label: "Ship it" }, { label: "Wait" }],
  });
  await ask({
    lane: "letters",
    question: "How many letters should the boat carry?",
    choices: [{ label: "Six" }, { label: "Twelve" }],
  });
  await ask({
    kind: "quick",
    lane: "boat",
    question: "Is the mail boat easy to spot?",
    choices: [{ label: "Yes" }, { label: "No" }],
    files: [await picture("boat-tall.jpg")],
  });
  const fyi = (project: string, question: string, given: AskInput["files"] = []) =>
    ask({ project, lane: "main", kind: "fyi", question, files: given });
  await fyi("website", "Checkout is two steps shorter: the tests pass");
  await fyi("website", "Pictures load as you scroll: the home page opens sooner");
  await fyi("tidepost", "The pines sway in the wind: all six islands");
  await fyi("tidepost", "Letters stack up on deck: up to twelve");
  await fyi("tidepost", "The lighthouse beam turns: once every eight seconds");
  await fyi("tidepost", "The mail boat floats: it rocks with the waves", [
    await picture("boat.jpg"),
  ]);
  await client.setProjectIcon({ project: "tidepost", blob: await put("icon.png") });
}

async function open(viewport: Viewport, path: string, ready: string): Promise<Page> {
  const page = await browser.open(viewport);
  await page.goto(url + path);
  await page.until(`document.body.innerText.includes(${JSON.stringify(ready)})`, 20000);
  await Bun.sleep(1200);
  await notNow(page);
  await page.until(`[...document.images].every((i) => i.complete || i.loading === "lazy")`, 15000);
  await Bun.sleep(600);
  return page;
}

async function save(name: string, page: Page): Promise<void> {
  const source = join(work, `${name}.png`);
  await Bun.write(source, await page.shot());
  await run`magick ${source} -strip -alpha off -quality 84 ${join(out, `${name}.webp`)}`;
  await run`magick ${source} -strip -alpha off -resize 50% -quality 82 ${join(out, `${name}-half.webp`)}`;
  console.log(`captured ${name}`);
  await page.close();
}

try {
  await seed();
  const desk = { width: 1360, height: 850, scale: 2 };
  const phone = { width: 390, height: 800, scale: 2, mobile: true };
  await save("desk", await open(desk, "/", "Which lighthouse"));
  await save("phone", await open(phone, "/", "Which lighthouse"));
  await save("quick", await open(phone, "/quick", "Is the mail boat"));
  await save("fyi", await open({ width: 1040, height: 560, scale: 2 }, "/fyi", "The mail boat"));

  const card = await browser.open({ width: 1200, height: 630, scale: 1 });
  await card.goto(`${files.url.origin}/og.html`);
  await card.until(
    `document.fonts.status === "loaded" && [...document.images].every((i) => i.complete)`,
  );
  const og = join(out, "og.png");
  await Bun.write(og, await card.shot());
  await run`magick ${og} -strip -define png:compression-level=9 ${og}`;
  console.log("captured og");
} finally {
  await browser.close();
  files.stop(true);
  await showby.stop();
  rmSync(work, { recursive: true, force: true });
}
