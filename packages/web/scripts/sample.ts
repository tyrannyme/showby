// A real Showby in a scratch folder, seeded through the protocol client with
// the asks, files, projects, devices and settings the page's pictures show.
//
//   bun run --filter @showby/web sample [remote|empty]
//
// serves it on port 4747, where `bun run --filter @showby/web dev` reaches it,
// until stopped. The page is the one in packages/web/dist, when built.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient, type AskInput, type Verdict } from "@showby/protocol";
import { startLocalHost } from "../../../apps/cli/src/host/index.ts";

export type Sample = "open" | "remote" | "empty";

const folder = join(import.meta.dir, "..", "sample");

/** Each sample file: its name in the folder, its type, its kind and its length. */
const MEDIA = {
  "clip-a": ["clip-a.webm", "video/webm", "clip", 6],
  "clip-b": ["clip-b.webm", "video/webm", "clip", 6],
  "clip-c": ["clip-c.webm", "video/webm", "clip", 6],
  sound: ["sound.ogg", "audio/ogg", "sound", 8],
  picture: ["picture.jpg", "image/jpeg", "picture"],
  page: ["page.html", "text/html", "page"],
  notes: ["page.html", "text/plain", "file"],
} as const;

type Rest = Partial<Pick<AskInput, "note" | "thing">> & {
  fyi?: true;
  choices?: string[];
  /** Each choice is shown by the file of the same index. */
  choiceFiles?: true;
  files?: [media: keyof typeof MEDIA, name: string, label?: string][];
};

const INTRO = "Which intro reads best on the title screen?";
const yes = { kind: "choice", choice: 0 } as const;

/** Answered before the rest arrived, the latest answer first. */
const PAST: [string, string, Verdict["answer"], Rest][] = [
  [
    "game/backgrounds",
    "Does the dusk sky read as evening, not night?",
    yes,
    { choices: ["Yes", "Not yet"], files: [["picture", "dusk-sky.jpg"]] },
  ],
  [
    "game/ui-polish",
    "Is the inventory open animation too slow?",
    { kind: "choice", choice: 1, text: "Halve the ease-in." },
    { choices: ["Ship it", "Not yet"], files: [["clip-a", "inventory-open.webm"]] },
  ],
  [
    "site/landing",
    "Which pricing table layout?",
    { kind: "none", text: "Both bury the free plan." },
    {
      choices: ["A", "B"],
      choiceFiles: true,
      files: [
        ["page", "pricing-a.html"],
        ["page", "pricing-b.html"],
      ],
    },
  ],
  [
    "game/sfx",
    "Does the coin pickup sound too sharp?",
    { kind: "text", text: "A little. Take 2 dB off the top end and try again." },
    { files: [["sound", "coin.ogg"]] },
  ],
  [
    "tools/export",
    "Is the new export summary clear?",
    yes,
    { choices: ["Clear", "Confusing"], files: [["notes", "summary.txt"]] },
  ],
  [
    "game/levels",
    "Is the fog density in level 2 right?",
    { kind: "text", text: "A touch thinner, so the far wall shows." },
    { files: [["clip-b", "level2-fog.webm"]] },
  ],
  [
    "game/icons",
    "Is the map icon distinct from the quest icon?",
    yes,
    { choices: ["Yes", "Not yet"], files: [["picture", "map-icon.jpg"]] },
  ],
  [
    "site/blog",
    "Does the header image crop well on phones?",
    { kind: "choice", choice: 1 },
    { choices: ["Looks right", "Crop is off"], files: [["picture", "header.jpg"]] },
  ],
];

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
  const blobs = new Map<string, Promise<string>>();
  const upload = (name: string) => {
    const made =
      blobs.get(name) ??
      Bun.file(join(folder, name))
        .bytes()
        .then(async (bytes) => {
          const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
          await client.putBlob(sha256, bytes);
          return sha256;
        });
    blobs.set(name, made);
    return made;
  };
  const ask = async (where: string, question: string, rest: Rest = {}) => {
    const [project, lane] = where.split("/") as [string, string];
    const { fyi, choices, choiceFiles, files = [], ...more } = rest;
    const { ask: made } = await client.ask({
      project,
      lane,
      question,
      kind: fyi ? "fyi" : "ask",
      ...more,
      choices: choices?.map((label, file) => ({ label, file: choiceFiles && file })),
      files: await Promise.all(
        files.map(async ([media, name, label]) => {
          const [file, mime, kind, duration] = MEDIA[media];
          return { name, label, mime, kind, duration, blob: await upload(file) };
        }),
      ),
    });
    return made.id;
  };

  // Another of the person's devices, told about every arrival.
  const key = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  await client.subscribePush({
    endpoint: "https://push.example/laptop",
    keys: {
      p256dh: Buffer.from(await crypto.subtle.exportKey("raw", key.publicKey)).toBase64({
        alphabet: "base64url",
      }),
      auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toBase64({
        alphabet: "base64url",
      }),
    },
    label: "Firefox on Linux",
  });

  const past = [];
  for (const [where, question, , rest] of PAST) past.push(await ask(where, question, rest));
  for (let i = past.length - 1; i >= 0; i--) {
    await client.answer({ id: past[i]!, verdict: PAST[i]![2] });
  }
  await ask(
    "game/levels",
    "Level 2 lighting fixed: the cave no longer goes black past the second torch.",
    { fyi: true },
  );
  const seen = await ask("game/ui-polish", "Settings screen merged: the old one is gone.", {
    fyi: true,
  });
  await client.seeFyis({ through: seen });
  await ask("game/ui-polish", "Does the pause menu fade feel right?", {
    thing: "pause-menu-fade",
    choices: ["Yes", "Too slow"],
    files: [["clip-c", "pause-fade.webm"]],
  });
  await ask("site/deploy", "Docs deployed: production has the new install page.", {
    fyi: true,
    thing: "docs-deploy",
  });
  await ask("game/ui-polish", INTRO, {
    thing: "title-intro",
    choices: ["Bars", "Fractal"],
    choiceFiles: true,
    files: [
      ["clip-a", "intro-bars.webm"],
      ["clip-b", "intro-fractal.webm"],
    ],
  });
  // A three-minute window, so some wait behind it.
  await client.putSettings({ heldLanes: ["game/levels", "game/icons"], windowSeconds: 180 });
  const icon = await ask("game/icons", "Is the save icon readable at 16 px?", {
    thing: "save-icon",
    files: [["picture", "save-16.jpg"]],
  });
  await client.return({ id: icon, reason: "The icon is blurred at 16 px; export it at 1x." });
  await ask("game/levels", "Merged the level 2 lighting fix into main.", { fyi: true });
  await ask("game/levels", "Level 3 blocked out: playtesting it next.", {
    fyi: true,
    files: [
      ["picture", "level-3.jpg"],
      ["picture", "level-3-top.jpg"],
    ],
  });
  await ask("game/ui-polish", INTRO, {
    note: "Plays once when the game starts. It should feel calm, not busy.",
    thing: "title-intro",
    choices: ["Bars", "Fractal", "Sweep"],
    choiceFiles: true,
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
  for (const [lane, question, pages] of [
    ["blog", "Does the new post layout read well?", 1],
    ["docs", "Which install page is clearer?", 2],
    ["landing", "Does the footer hold up on a phone?", 1],
    ["blog", "Which header for the launch post?", 2],
  ] as const) {
    await ask(`site/${lane}`, question, {
      choices: pages > 1 ? ["A", "B"] : undefined,
      choiceFiles: pages > 1 || undefined,
      files: Array.from({ length: pages }, (_, i) => ["page", `${lane}-${i + 1}.html`] as const),
    });
  }
  await ask("game/levels", "Pick the lighting for level 3", {
    note: "Both renders use the same camera path.",
    thing: "level-3-lighting",
    choices: ["Warm", "Cold"],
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
  await client.setProject({ name: "tools", paused: true });
  await client.setProjectIcon({
    project: "game",
    blob: await upload("icon-game.svg"),
    by: "agent",
  });
  await client.setProjectIcon({ project: "site", blob: await upload("icon-site.svg") });
  await client.setBackdrop({ scheme: "dark", blob: await upload("backdrop.png") });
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
