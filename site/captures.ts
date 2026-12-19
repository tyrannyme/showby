// Captures the real page on a sample Showby for the site, with
// headless Chrome, and encodes each capture as WebP (full and half size) with
// a PNG fallback. Then renders the Open Graph card from the queue capture.
//
//   bun run site/captures.ts
//
// Needs Chrome (or Chromium) and ImageMagick (`magick`). The build does not
// need either: the captures it writes are committed.
import { join } from "node:path";
import {
  createClient,
  type AskInput,
  type ShowbyClient,
  type Verdict,
} from "../packages/protocol/src/index.ts";
import type { Page } from "./cdp.ts";
import {
  INTRO,
  box,
  click,
  frame,
  key,
  notNow,
  run,
  shoot,
  shows,
  takeClips,
  toAsk,
} from "./shots.ts";

const out = join(import.meta.dir, "src", "captures");
const sample = join(import.meta.dir, "..", "packages", "web", "sample");

/** Puts a sample file in Showby and gives its address. */
async function put(client: ShowbyClient, file: string): Promise<string> {
  const bytes = await Bun.file(join(sample, file)).bytes();
  const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  await client.putBlob(sha, bytes);
  return sha;
}

/**
 * The newer things, seeded on the remote sample once its queue is answered: an ask that takes
 * several picks, one a friend gave a view on, quick asks, one in the hall of fame, and a map.
 * Returns the ids the captures open.
 */
async function seedMore(client: ShowbyClient, url: string) {
  for (const { id } of (await client.held()).asks) await client.return({ id, reason: "Not now." });
  const open = (await client.listAsks({ state: "open" })).asks.toReversed();
  for (const each of open) {
    const verdict: Verdict["answer"] = each.question.startsWith(INTRO)
      ? { kind: "choice", choice: 1, text: "Calm, and it holds on the logo." }
      : each.choices.length > 0
        ? { kind: "choice", choice: 0 }
        : { kind: "text", text: "Looks right to me." };
    await client.answer({ id: each.id, verdict });
  }
  const intro = open.find((each) => each.question.startsWith(INTRO) && each.files.length === 3)!;
  await client.putInHall({
    id: intro.id,
    why: "Three real takes, each with one line on what it is. I chose in ten seconds.",
  });
  await client.writeHow({
    id: intro.id,
    project: "game",
    lane: "ui-polish",
    how: "Rendered each intro at full size, labelled them by what they do, and said in one line each what sets it apart.",
  });

  const clip = async (name: string) => ({
    blob: await put(client, `${name}.webm`),
    poster: await put(client, `${name}-poster.jpg`),
  });
  const [a, b, c] = [await clip("clip-a"), await clip("clip-b"), await clip("clip-c")];
  await client.ask({
    project: "game",
    lane: "demo",
    question: "Which intros go in the start-up shuffle?",
    note: "Each start of the game plays one of them at random.",
    thing: "intro-shuffle",
    multi: true,
    again: true,
    files: [
      {
        name: "intro-bars.webm",
        label: "Bars",
        mime: "video/webm",
        kind: "clip",
        duration: 6,
        ...a,
      },
      {
        name: "intro-fractal.webm",
        label: "Fractal",
        mime: "video/webm",
        kind: "clip",
        duration: 6,
        ...b,
      },
      {
        name: "intro-sweep.webm",
        label: "Sweep",
        mime: "video/webm",
        kind: "clip",
        duration: 6,
        ...c,
      },
    ],
    choices: [
      { label: "Bars", description: "Colour bars wipe across, then the logo; 3 s", file: 0 },
      { label: "Fractal", description: "The logo grows out of a slow zoom; 5 s", file: 1 },
      { label: "Sweep", description: "One light sweeps over the logo; 2 s", file: 2 },
    ],
  });

  const picture = await put(client, "picture.jpg");
  const { ask: shared } = await client.ask({
    project: "game",
    lane: "backgrounds",
    question: "Is the cave backdrop dark enough for level 4?",
    note: "Behind the parallax layers, lit only by the player's torch.",
    thing: "cave-backdrop",
    again: true,
    files: [{ name: "cave-backdrop.jpg", mime: "image/jpeg", kind: "picture", blob: picture }],
    choices: [{ label: "Ship it" }, { label: "Darker still" }],
  });
  const link = await client.shareAsk({ id: shared.id, label: "Sam" });
  const friend = guest(url);
  await friend.openShare(link.url.split("#")[1]!);
  await friend.giveOpinion({
    choice: 1,
    text: "The far wall still reads as daylight. A stop darker and it is a cave.",
  });

  // Three quick asks: a picture, a sound and a clip.
  const sky = await put(client, "backdrop.png");
  const quick: [string, AskInput["files"][number]][] = [
    [
      "Does this sky read as dusk on another planet?",
      { name: "sky.png", mime: "image/png", kind: "picture", blob: sky },
    ],
    [
      "Keep the coin sound for the shop too?",
      {
        name: "coin.ogg",
        mime: "audio/ogg",
        kind: "sound",
        duration: 8,
        blob: await put(client, "sound.ogg"),
      },
    ],
    [
      "Is the pause fade fast enough?",
      { name: "pause-fade.webm", mime: "video/webm", kind: "clip", duration: 6, ...c },
    ],
  ];
  for (const [question, file] of quick) {
    await client.ask({
      project: "game",
      lane: "ui-polish",
      kind: "quick",
      question,
      files: [file],
      again: true,
    });
  }

  const { ids: phases } = await client.editMap({
    project: "game",
    map: "boss-fight",
    edits: [
      { op: "frame", ref: "phases", title: "Phases", x: 0, y: 0 },
      {
        op: "add",
        ref: "p1",
        frame: "phases",
        text: "**Phase 1.** The boss circles the arena and throws rocks; the player hides behind pillars.",
      },
      {
        op: "add",
        ref: "p2",
        below: "p1",
        link: ["p1"],
        text: "**Phase 2.** At half health the floor cracks, and only the platforms are safe.",
      },
      {
        op: "add",
        ref: "p3",
        below: "p2",
        link: ["p2"],
        text: "**Phase 3.** The torches go out. The boss is lit only when it attacks.",
      },
    ],
  });
  await client.editMap({
    project: "game",
    map: "boss-fight",
    lane: "boss",
    edits: [
      { op: "frame", ref: "look", title: "Look", x: 560, y: 0 },
      {
        op: "add",
        ref: "sky",
        frame: "look",
        file: { name: "arena-sky.png", blob: sky, width: 320, height: 180 },
        caption: "The arena's sky, first pass",
        w: 416,
      },
      {
        op: "add",
        ref: "fog",
        below: "sky",
        file: { name: "fog-test.webm", width: 640, height: 360, ...b },
        caption: "Fog over the cracked floor",
        w: 416,
      },
      {
        op: "add",
        ref: "q",
        near: phases[3]!,
        text: "Does phase 3 need a checkpoint? Ten minutes is a lot to replay.",
      },
    ],
  });
}

/** A friend's browser: it keeps the guest cookie its link gives it. */
function guest(url: string) {
  let cookie = "";
  return createClient({
    baseUrl: url,
    fetch: (async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (cookie) headers.set("cookie", cookie);
      const response = await fetch(input, { ...init, headers });
      cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return response;
    }) as typeof fetch,
  });
}

/** The menu's region from the top of one part to the bottom of another, across its width. */
async function menuPart(page: Page, from: string, to: string) {
  const top = await box(page, from);
  const bottom = await box(page, to);
  const x = Math.floor(top.x);
  const y = Math.floor(top.y);
  const width = Math.ceil(top.x + top.width) - x;
  return { x, y, width, height: Math.ceil(bottom.y + bottom.height) - y };
}

await shoot(["magick"], async ({ open, base, work, remote }) => {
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

  // The desk: the three clips of the intro ask side by side (\\), the question and the
  // answers in the column beside them.
  const desk = await open({ width: 1440, height: 900, scale: 2 });
  await toAsk(desk, INTRO, 3);
  await key(desk, "\\");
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

  // The newer things, on the remote sample with its queue answered.
  const { client, url } = await remote();
  await seedMore(client, url);
  // The column of an ask on the desk, from under its bar to its last answer, Not now.
  const wide = { width: 1440, height: 800, scale: 2 };
  const column = async (page: Page) => {
    const last = await box(
      page,
      `[...document.querySelectorAll("button")].find((b) => b.innerText.trim().endsWith("Not now"))`,
    );
    return {
      x: wide.width - 400,
      y: 44,
      width: 400,
      height: Math.ceil(last.y + last.height + 12 - 44),
    };
  };
  const look = await open(wide, "/", "remote");
  // Two of the three intros picked, the clips side by side.
  await toAsk(look, "Which intros go in the start-up shuffle?", 3);
  await key(look, "\\");
  await frame(look);
  await key(look, "a");
  await key(look, "c");
  await look.eval(`document.activeElement?.blur()`);
  await Bun.sleep(500);
  await save("multi", await look.shot(await column(look)));
  // A friend's view under the question, and their pick marked on its choice, on a shorter
  // screen so the answers sit close under them.
  await look.send("Emulation.setDeviceMetricsOverride", {
    width: wide.width,
    height: 660,
    deviceScaleFactor: wide.scale,
    mobile: false,
  });
  await toAsk(look, "Is the cave backdrop");
  await look.until(`document.body.innerText.includes("Sam picked")`);
  await Bun.sleep(500);
  await save("friend", await look.shot(await column(look)));
  // The map, its notes, a picture and a clip, with what the agent changed marked.
  await look.goto(`${url}/maps/game/boss-fight`);
  await look.until(`document.querySelectorAll("img").length > 0`);
  await Bun.sleep(1500);
  await save("map", await look.shot());
  await look.close();
  // The hall of fame's one entry.
  const hall = await open({ width: 1100, height: 700, scale: 2 }, "/hall", "remote");
  await hall.until(`document.querySelector("article")`);
  await Bun.sleep(1500);
  const entry = await box(hall, `document.querySelector("article")`);
  await save(
    "hall",
    await hall.shot({
      x: Math.floor(entry.x),
      y: Math.floor(entry.y),
      width: Math.ceil(entry.width),
      height: Math.ceil(entry.height),
    }),
  );
  await hall.close();
  // The same entry on a phone, where it stacks, for narrow screens.
  const small = await open({ width: 390, height: 1200, scale: 3, mobile: true }, "/hall", "remote");
  await small.until(`document.querySelector("article")`);
  await Bun.sleep(1500);
  const stacked = await box(small, `document.querySelector("article")`);
  await save(
    "hall-phone",
    await small.shot({
      x: Math.floor(stacked.x),
      y: Math.floor(stacked.y),
      width: Math.ceil(stacked.width),
      height: Math.ceil(stacked.height),
    }),
  );
  await small.close();
  // The quick page on a phone, on the first of three.
  const thumb = await open({ width: 390, height: 844, scale: 3, mobile: true }, "/quick", "remote");
  await thumb.until(`document.body.innerText.includes("Does this sky read")`);
  await Bun.sleep(1500);
  await notNow(thumb);
  await save("quick", await thumb.shot());
  await thumb.close();

  // The Open Graph card, from the queue capture in the page's own look.
  const card = await open({ width: 1200, height: 630, scale: 1 }, "/site/src/og.html");
  await card.until(`document.fonts.status === "loaded" && document.images[0].complete`);
  const og = join(out, "og.png");
  await Bun.write(og, await card.shot());
  await run`magick ${og} -strip -define png:compression-level=9 ${og}`;
  console.log("captured og");
  await card.close();
});
