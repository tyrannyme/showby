// A real Showby in a scratch folder, seeded through the protocol client with
// the asks, files, projects, devices and settings the page's pictures show.
//
//   bun run --filter @showby/web sample [remote|empty]
//
// serves it on port 4747, where `bun run --filter @showby/web dev` reaches it,
// until stopped. The page is the one in packages/web/dist, when built.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient, type AskInput, type Verdict } from "@showby/protocol";
import { startLocalHost } from "../../../apps/cli/src/host/index.ts";

export type Sample = "open" | "remote" | "empty";

const folder = join(import.meta.dir, "..", "sample");

/** Each sample file: its name in the folder, its type, its kind and its length. */
export const MEDIA = {
  "clip-a": ["clip-a.webm", "video/webm", "clip", 6],
  "clip-b": ["clip-b.webm", "video/webm", "clip", 6],
  "clip-c": ["clip-c.webm", "video/webm", "clip", 6],
  sound: ["sound.ogg", "audio/ogg", "sound", 8],
  picture: ["picture.jpg", "image/jpeg", "picture"],
  page: ["page.html", "text/html", "page"],
  notes: ["page.html", "text/plain", "file"],
} as const;

type Rest = Partial<Pick<AskInput, "note" | "thing">> & {
  fyi?: "seen" | "unseen";
  /** A label, or a label and its description. */
  choices?: (string | readonly [label: string, description: string])[];
  /** Each choice is shown by the file of the same index. */
  choiceFiles?: true;
  files?: (readonly [media: keyof typeof MEDIA, name: string, label?: string])[];
  answer?: Verdict["answer"];
  returned?: string;
};

const yes = { kind: "choice", choice: 0 } as const;
const intro = { thing: "title-intro", choiceFiles: true } as const;
const pages = (lane: string, count: number) =>
  Array.from({ length: count }, (_, i) => ["page", `${lane}-${i + 1}.html`] as const);

/** Starts an empty Showby on loopback; remote mode gets a person token made for it. */
export async function startShowby(remote: boolean, port = 0) {
  const dataDir = mkdtempSync(join(tmpdir(), "showby-sample-"));
  const token = remote ? crypto.randomUUID().replaceAll("-", "") : undefined;
  const host = await startLocalHost({
    port,
    hostname: "127.0.0.1",
    remote,
    dataDir,
    personToken: token,
    // A push service that takes every message, so notifications are logged as sent.
    pushFetch: async () => new Response(null, { status: 201 }),
    version: "0.0.0-sample",
  });
  // Passkeys take a host name, never an address.
  const url = host.url.replace("127.0.0.1", "localhost");
  return {
    url,
    token,
    client: createClient({ baseUrl: url, token }),
    async stop() {
      await host.stop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** A client that keeps its session cookie, as a browser would. */
function device(url: string) {
  let cookie = "";
  const client = createClient({
    baseUrl: url,
    fetch: (async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (cookie) headers.set("cookie", cookie);
      const response = await fetch(input, { ...init, headers });
      cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return response;
    }) as typeof fetch,
  });
  return { client, cookie: () => cookie };
}

/**
 * Starts a Showby with the sample in it. With `remote`, `cookie` signs a
 * browser in as "Chrome on Mac"; without it, the page shows sign-in.
 */
export async function startSample(mode: Sample = "open", port = 0) {
  const showby = await startShowby(mode === "remote", port);
  const { client, url } = showby;
  const blob: Record<string, string> = {};
  for (const name of readdirSync(folder)) {
    const bytes = await Bun.file(join(folder, name)).bytes();
    blob[name] = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    await client.putBlob(blob[name], bytes);
  }

  // Another of the person's devices, told about every arrival.
  await client.subscribePush({
    endpoint: "https://push.example/laptop",
    keys: {
      p256dh:
        "BIIW4sZbCpiz0pAVA3PpqaY-g195jTgJPm-9ZBx536gYATlIguL7IpcyBDqwNFeVYbDKPzVy9mBqTrlPC_ONe1A",
      auth: "vWLZz31vvUfImqCsACHvxQ",
    },
    label: "Firefox on Linux",
  });
  // A three-minute window, so some wait behind it.
  await client.putSettings({ heldLanes: ["game/levels", "game/icons"], windowSeconds: 180 });
  let seen = 0;
  // Oldest first. Those with an answer are answered as they arrive.
  const ask = async (where: string, question: string, rest: Rest) => {
    const [project, lane] = where.split("/") as [string, string];
    const { fyi, choices, choiceFiles, files = [], answer, returned, ...more } = rest;
    const { ask: made } = await client.ask({
      project,
      lane,
      question,
      kind: fyi ? "fyi" : "ask",
      // The sample shows the same few files in many asks.
      again: true,
      ...more,
      choices: choices?.map((choice, file) => {
        const [label, description] = typeof choice === "string" ? [choice] : choice;
        return { label, description, file: choiceFiles && file };
      }),
      files: files.map(([media, name, label]) => {
        const [file, mime, kind, duration] = MEDIA[media];
        // A clip's still, as `showby ask` sends one when ffmpeg is installed.
        const poster = kind === "clip" ? blob[file.replace(".webm", "-poster.jpg")] : undefined;
        return { name, label, mime, kind, duration, blob: blob[file]!, poster };
      }),
    });
    if (fyi === "seen") seen = made.id;
    if (answer && made.state === "held") await client.release({ id: made.id });
    if (answer) await client.answer({ id: made.id, verdict: answer });
    if (returned) await client.return({ id: made.id, reason: returned });
  };
  await ask("site/blog", "Does the header image crop well on phones?", {
    choices: ["Looks right", "Crop is off"],
    files: [["picture", "header.jpg"]],
    answer: { kind: "choice", choice: 1 },
  });
  await ask("game/icons", "Is the map icon distinct from the quest icon?", {
    choices: ["Yes", "Not yet"],
    files: [["picture", "map-icon.jpg"]],
    answer: yes,
  });
  await ask("game/levels", "Is the fog density in level 2 right?", {
    files: [["clip-b", "level2-fog.webm"]],
    answer: { kind: "text", text: "A touch thinner, so the far wall shows." },
  });
  await ask("tools/export", "Is the new export summary clear?", {
    choices: ["Clear", "Confusing"],
    files: [["notes", "summary.txt"]],
    answer: yes,
  });
  await ask("game/sfx", "Does the coin pickup sound too sharp?", {
    files: [["sound", "coin.ogg"]],
    answer: { kind: "text", text: "A little. Take 2 dB off the top end and try again." },
  });
  await ask("site/landing", "Which pricing table layout?", {
    choices: [
      ["A", "Three columns, the free plan first"],
      ["B", "One table with a toggle for yearly"],
    ],
    choiceFiles: true,
    files: [
      ["page", "pricing-a.html"],
      ["page", "pricing-b.html"],
    ],
    answer: { kind: "none", text: "Both bury the free plan." },
  });
  await ask("game/ui-polish", "Is the inventory open animation too slow?", {
    choices: ["Ship it", "Not yet"],
    files: [["clip-a", "inventory-open.webm"]],
    answer: { kind: "choice", choice: 1, text: "Halve the ease-in." },
  });
  await ask("game/backgrounds", "Does the dusk sky read as evening, not night?", {
    choices: ["Yes", "Not yet"],
    files: [["picture", "dusk-sky.jpg"]],
    answer: yes,
  });
  await ask(
    "game/levels",
    "Level 2 lighting fixed: the cave no longer goes black past the second torch.",
    { fyi: "seen" },
  );
  await ask("game/ui-polish", "Settings screen merged: the old one is gone.", { fyi: "seen" });
  await ask("game/ui-polish", "Does the pause menu fade feel right?", {
    thing: "pause-menu-fade",
    choices: ["Yes", "Too slow"],
    files: [["clip-c", "pause-fade.webm"]],
  });
  await ask("site/deploy", "Docs deployed: production has the new install page.", {
    fyi: "unseen",
    thing: "docs-deploy",
  });
  await ask("game/ui-polish", "Which intro reads best on the title screen?", {
    ...intro,
    choices: ["Bars", "Fractal"],
    files: [
      ["clip-a", "intro-bars.webm"],
      ["clip-b", "intro-fractal.webm"],
    ],
  });
  await ask("game/icons", "Is the save icon readable at 16 px?", {
    thing: "save-icon",
    files: [["picture", "save-16.jpg"]],
    returned: "The icon is blurred at 16 px; export it at 1x.",
  });
  await ask("game/levels", "Merged the level 2 lighting fix into main.", { fyi: "unseen" });
  await ask("game/levels", "Level 3 blocked out: playtesting it next.", {
    fyi: "unseen",
    files: [
      ["picture", "level-3.jpg"],
      ["picture", "level-3-top.jpg"],
    ],
  });
  await ask("game/ui-polish", "Which intro reads best on the title screen?", {
    ...intro,
    note: "Plays once when the game starts. It should feel calm, not busy.",
    choices: [
      ["Bars", "Colour bars wipe across, then the logo; 3 s"],
      ["Fractal", "The logo grows out of a slow zoom; 5 s"],
      ["Sweep", "One light sweeps over the logo; 2 s"],
    ],
    files: [
      ["clip-a", "intro-bars.webm", "Bars"],
      ["clip-b", "intro-fractal.webm", "Fractal"],
      ["clip-c", "intro-sweep.webm", "Sweep"],
    ],
  });
  await ask("game/backgrounds", "Is this forest backdrop ready to ship?", {
    note: "Level 2, behind the parallax layers.",
    thing: "forest-backdrop",
    choices: ["Ship it", "Needs another pass"],
    files: [["picture", "forest-backdrop.jpg"]],
  });
  await ask("game/sfx", "Does this chime fit the menu confirm?", {
    thing: "menu-confirm-chime",
    files: [["sound", "confirm-chime.ogg"]],
  });
  await ask("site/landing", "Does the hero look right on a desktop screen?", {
    thing: "landing-hero",
    choices: ["Looks right", "Spacing is off", "Wrong colours"],
    files: [["page", "index.html"]],
  });
  // Behind the window, as on a busy day.
  await ask("site/blog", "Does the new post layout read well?", { files: pages("blog", 1) });
  await ask("site/docs", "Which install page is clearer?", {
    choices: ["A", "B"],
    choiceFiles: true,
    files: pages("docs", 2),
  });
  await ask("site/landing", "Does the footer hold up on a phone?", { files: pages("landing", 1) });
  await ask("site/blog", "Which header for the launch post?", {
    choices: ["A", "B"],
    choiceFiles: true,
    files: pages("blog", 2),
  });
  await ask("game/levels", "Pick the lighting for level 3", {
    note: "Both renders use the same camera path.",
    thing: "level-3-lighting",
    choices: [
      ["Warm", "Torchlight, long shadows; the exit glows"],
      ["Cold", "Moonlight through the roof; the exit is darker"],
    ],
    choiceFiles: true,
    files: [
      ["clip-b", "level3-warm.webm", "Warm"],
      ["clip-c", "level3-cold.webm", "Cold"],
    ],
  });
  await ask("game/icons", "Is the new save icon readable at 16 px?", {
    thing: "save-icon",
    files: [["picture", "save-16-v2.jpg"]],
  });
  await ask("tools/export", "Is this export log what you expected?", {
    thing: "export-log",
    files: [["notes", "export.log"]],
  });
  await client.seeFyis({ through: seen });
  await client.setProject({ name: "tools", paused: true });
  await client.setProjectIcon({
    project: "game",
    blob: blob["icon-game.svg"]!,
    by: "agent",
  });
  await client.setProjectIcon({ project: "site", blob: blob["icon-site.svg"]! });
  await client.setBackdrop({ scheme: "dark", blob: blob["backdrop.png"]! });
  await client.putTheme({
    id: "slate",
    name: "Slate",
    scheme: "dark",
    tokens: { background: "#202226", surface: "#26282d", accent: "#7cc4fa" },
  });

  if (mode === "empty") {
    for (const { id } of (await client.held()).asks) {
      await client.return({ id, reason: "Not this one." });
    }
    for (const each of (await client.listAsks({ state: "open" })).asks.toReversed()) {
      const verdict = each.choices.length > 0 ? yes : { kind: "text", text: "Looks right to me." };
      await client.answer({ id: each.id, verdict: verdict as Verdict["answer"] });
    }
  }

  let cookie: string | undefined;
  if (mode === "remote") {
    const token = showby.token!;
    // A laptop that paired a phone, then signed itself out; the phone stays in.
    const laptop = device(url).client;
    await laptop.signIn(token, "Firefox on Linux");
    const { code } = await laptop.startPairing({ label: "Safari on iPhone" });
    await device(url).client.pair({ code });
    await laptop.signOut();
    const made = await client.createToken({ name: "orchestrator", scopes: ["review", "watch"] });
    await client.createToken({ name: "ui agents", scopes: ["ask"], project: "game", lane: "ui-*" });
    await device(url).client.signIn(made.secret, "Review laptop");
    const mac = device(url);
    await mac.client.signIn(token, "Chrome on Mac");
    cookie = mac.cookie();
  }
  return { ...showby, cookie };
}

if (import.meta.main) {
  const mode = (process.argv[2] ?? "open") as Sample;
  const sample = await startSample(mode, 4747);
  console.log(`The sample Showby is at ${sample.url}`);
  if (sample.token) console.log(`Its person token: ${sample.token}`);
  process.on("SIGINT", () => void sample.stop().then(() => process.exit(0)));
}
