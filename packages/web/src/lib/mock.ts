// A ShowbyClient over sample data held in memory, for demos, screenshots and
// tests. The page uses it when the address has `?mock`. Its media lives in
// /mock/ beside the page.
import {
  BACKDROP_DEFAULTS,
  BACKDROP_LIMITS,
  BACKDROP_MAX_BYTES,
  type EmptyPage,
  CODE_ALPHABET,
  DEFAULT_PROJECT,
  DEFAULT_SETTINGS,
  normalizeCode,
  PAIRING_MINUTES,
  ShowbyError,
  type Ask,
  type AskDetail,
  type AskState,
  type InstalledPlugin,
  type Input,
  type Me,
  type Passkey,
  type ProjectSummary,
  type PushDevice,
  type PushLogEntry,
  type Session,
  type Settings,
  type ShowbyClient,
  type ShowbyEvent,
  type TakeFile,
  type Theme,
  type Token,
  type Verdict,
} from "@showby/protocol";

const MEDIA: Record<string, { url: string; mime: string; duration?: number }> = {
  "clip-a": { url: "/mock/clip-a.webm", mime: "video/webm", duration: 6 },
  "clip-b": { url: "/mock/clip-b.webm", mime: "video/webm", duration: 6 },
  "clip-c": { url: "/mock/clip-c.webm", mime: "video/webm", duration: 6 },
  sound: { url: "/mock/sound.ogg", mime: "audio/ogg", duration: 8 },
  picture: { url: "/mock/picture.jpg", mime: "image/jpeg" },
  page: { url: "/mock/page.html", mime: "text/html" },
  notes: { url: "/mock/page.html", mime: "text/plain" },
};

type Spec = {
  id: number;
  kind?: "fyi";
  project: string;
  lane: string;
  question: string;
  note?: string;
  thing?: string;
  choices?: string[];
  /** Each choice is shown by the file of the same index. */
  choiceFiles?: boolean;
  files: { media: keyof typeof MEDIA; name: string; kind: string; label?: string }[];
  state: AskState;
  minutesAgo: number;
};

const PRICE = DEFAULT_SETTINGS.price;

const copy = <T>(value: T): T => structuredClone(value);

function priceOf(kind: string, duration?: number): number {
  if (kind === "clip") return duration === undefined ? PRICE.unknown : duration + PRICE.clipExtra;
  if (kind === "sound") return duration === undefined ? PRICE.unknown : duration + PRICE.soundExtra;
  if (kind === "picture") return PRICE.picture;
  if (kind === "page") return PRICE.page;
  return PRICE.unknown;
}

const SPECS: Spec[] = [
  // Fyis (F1): what the agents did, to glance at.
  {
    id: 120,
    kind: "fyi",
    project: "game",
    lane: "ui-polish",
    question: "Settings screen merged: the old one is gone.",
    files: [],
    state: "seen",
    minutesAgo: 340,
  },
  {
    id: 133,
    kind: "fyi",
    project: "site",
    lane: "deploy",
    question: "Docs deployed: production has the new install page.",
    thing: "docs-deploy",
    files: [],
    state: "unseen",
    minutesAgo: 140,
  },
  {
    id: 110,
    kind: "fyi",
    project: "game",
    lane: "levels",
    question: "Level 2 lighting fixed: the cave no longer goes black past the second torch.",
    files: [],
    state: "seen",
    minutesAgo: 1600,
  },
  {
    id: 140,
    kind: "fyi",
    project: "game",
    lane: "levels",
    question: "Merged the level 2 lighting fix into main.",
    files: [],
    state: "unseen",
    minutesAgo: 50,
  },
  {
    id: 141,
    kind: "fyi",
    project: "game",
    lane: "levels",
    question: "Level 3 blocked out: playtesting it next.",
    files: [
      { media: "picture", name: "level-3.jpg", kind: "picture" },
      { media: "picture", name: "level-3-top.jpg", kind: "picture" },
    ],
    state: "unseen",
    minutesAgo: 35,
  },
  {
    id: 131,
    project: "game",
    lane: "ui-polish",
    question: "Does the pause menu fade feel right?",
    thing: "pause-menu-fade",
    choices: ["Yes", "Too slow"],
    files: [{ media: "clip-c", name: "pause-fade.webm", kind: "clip" }],
    state: "open",
    minutesAgo: 220,
  },
  {
    id: 136,
    project: "game",
    lane: "ui-polish",
    question: "Which intro reads best on the title screen?",
    thing: "title-intro",
    choices: ["Bars", "Fractal", "Sweep"],
    choiceFiles: true,
    files: [
      { media: "clip-a", name: "intro-bars.webm", kind: "clip" },
      { media: "clip-b", name: "intro-fractal.webm", kind: "clip" },
    ],
    state: "superseded",
    minutesAgo: 90,
  },
  {
    id: 139,
    project: "game",
    lane: "icons",
    question: "Is the save icon readable at 16 px?",
    thing: "save-icon",
    files: [{ media: "picture", name: "save-16.jpg", kind: "picture" }],
    state: "returned",
    minutesAgo: 70,
  },
  {
    id: 142,
    project: "game",
    lane: "ui-polish",
    question: "Which intro reads best on the title screen?",
    note: "Plays once when the game starts. It should feel calm, not busy.",
    thing: "title-intro",
    choices: ["Bars", "Fractal", "Sweep"],
    choiceFiles: true,
    files: [
      { media: "clip-a", name: "intro-bars.webm", kind: "clip", label: "Bars" },
      { media: "clip-b", name: "intro-fractal.webm", kind: "clip", label: "Fractal" },
      { media: "clip-c", name: "intro-sweep.webm", kind: "clip", label: "Sweep" },
    ],
    state: "open",
    minutesAgo: 34,
  },
  {
    id: 145,
    project: "game",
    lane: "backgrounds",
    question: "Is this forest backdrop ready to ship?",
    note: "Level 2, behind the parallax layers.",
    thing: "forest-backdrop",
    choices: ["Ship it", "Needs another pass"],
    files: [{ media: "picture", name: "forest-backdrop.jpg", kind: "picture" }],
    state: "open",
    minutesAgo: 21,
  },
  {
    id: 147,
    project: "game",
    lane: "sfx",
    question: "Does this chime fit the menu confirm?",
    thing: "menu-confirm-chime",
    files: [{ media: "sound", name: "confirm-chime.ogg", kind: "sound" }],
    state: "open",
    minutesAgo: 12,
  },
  {
    id: 150,
    project: "site",
    lane: "landing",
    question: "Does the hero look right on a desktop screen?",
    thing: "landing-hero",
    choices: ["Looks right", "Spacing is off", "Wrong colours"],
    files: [{ media: "page", name: "index.html", kind: "page" }],
    state: "open",
    minutesAgo: 6,
  },
  {
    id: 151,
    project: "game",
    lane: "levels",
    question: "Pick the lighting for level 3",
    note: "Both renders use the same camera path.",
    thing: "level-3-lighting",
    choices: ["Warm", "Cold"],
    choiceFiles: true,
    files: [
      { media: "clip-b", name: "level3-warm.webm", kind: "clip", label: "Warm" },
      { media: "clip-c", name: "level3-cold.webm", kind: "clip", label: "Cold" },
    ],
    state: "held",
    minutesAgo: 4,
  },
  {
    id: 152,
    project: "game",
    lane: "icons",
    question: "Is the new save icon readable at 16 px?",
    thing: "save-icon",
    files: [{ media: "picture", name: "save-16-v2.jpg", kind: "picture" }],
    state: "held",
    minutesAgo: 2,
  },
  {
    id: 153,
    project: "tools",
    lane: "export",
    question: "Is this export log what you expected?",
    thing: "export-log",
    files: [{ media: "notes", name: "export.log", kind: "file" }],
    state: "open",
    minutesAgo: 1,
  },
];

/** A new value for one of the empty queue's words, or the one kept when none was given. */
function keptOr(given: string | null | undefined, kept: string | undefined) {
  return given === undefined ? kept : given?.trim() || undefined;
}

/** Asks answered before the sample starts, with what was answered and when. */
const PAST: {
  spec: Omit<Spec, "id" | "state">;
  answer: Verdict["answer"];
  answeredMinutesAgo: number;
}[] = [
  {
    spec: {
      project: "game",
      lane: "backgrounds",
      question: "Does the dusk sky read as evening, not night?",
      choices: ["Yes", "Not yet"],
      files: [{ media: "picture", name: "dusk-sky.jpg", kind: "picture" }],
      minutesAgo: 70,
    },
    answer: { kind: "choice", choice: 0 },
    answeredMinutesAgo: 18,
  },
  {
    spec: {
      project: "game",
      lane: "ui-polish",
      question: "Is the inventory open animation too slow?",
      choices: ["Ship it", "Not yet"],
      files: [{ media: "clip-a", name: "inventory-open.webm", kind: "clip" }],
      minutesAgo: 95,
    },
    answer: { kind: "choice", choice: 1, text: "Halve the ease-in." },
    answeredMinutesAgo: 41,
  },
  {
    spec: {
      project: "site",
      lane: "landing",
      question: "Which pricing table layout?",
      choices: ["A", "B"],
      choiceFiles: true,
      files: [
        { media: "page", name: "pricing-a.html", kind: "page" },
        { media: "page", name: "pricing-b.html", kind: "page" },
      ],
      minutesAgo: 160,
    },
    answer: { kind: "none", text: "Both bury the free plan." },
    answeredMinutesAgo: 75,
  },
  {
    spec: {
      project: "game",
      lane: "sfx",
      question: "Does the coin pickup sound too sharp?",
      files: [{ media: "sound", name: "coin.ogg", kind: "sound" }],
      minutesAgo: 200,
    },
    answer: { kind: "text", text: "A little. Take 2 dB off the top end and try again." },
    answeredMinutesAgo: 110,
  },
  {
    spec: {
      project: "tools",
      lane: "export",
      question: "Is the new export summary clear?",
      choices: ["Clear", "Confusing"],
      files: [{ media: "notes", name: "summary.txt", kind: "file" }],
      minutesAgo: 300,
    },
    answer: { kind: "choice", choice: 0 },
    answeredMinutesAgo: 190,
  },
  {
    spec: {
      project: "game",
      lane: "levels",
      question: "Rate the fog density in level 2",
      files: [{ media: "clip-b", name: "level2-fog.webm", kind: "clip" }],
      minutesAgo: 420,
    },
    answer: { kind: "custom", control: "rating/stars", value: 4 },
    answeredMinutesAgo: 260,
  },
  {
    spec: {
      project: "game",
      lane: "icons",
      question: "Is the map icon distinct from the quest icon?",
      choices: ["Yes", "Not yet"],
      files: [{ media: "picture", name: "map-icon.jpg", kind: "picture" }],
      minutesAgo: 600,
    },
    answer: { kind: "choice", choice: 0 },
    answeredMinutesAgo: 380,
  },
  {
    spec: {
      project: "site",
      lane: "blog",
      question: "Does the header image crop well on phones?",
      choices: ["Looks right", "Crop is off"],
      files: [{ media: "picture", name: "header.jpg", kind: "picture" }],
      minutesAgo: 900,
    },
    answer: { kind: "choice", choice: 1 },
    answeredMinutesAgo: 600,
  },
];

function build(spec: Spec, now: number): Ask {
  const at = new Date(now - spec.minutesAgo * 60_000).toISOString();
  const files: TakeFile[] = spec.files.map((file, index) => {
    const media = MEDIA[file.media]!;
    return {
      index,
      name: file.name,
      label: file.label,
      blob: index.toString(16).padStart(64, "a"),
      size: 120_000 + index * 4_000,
      mime: media.mime,
      kind: file.kind,
      duration: media.duration,
      price: priceOf(file.kind, media.duration),
    };
  });
  return {
    id: spec.id,
    kind: spec.kind ?? "ask",
    project: spec.project,
    lane: spec.lane,
    question: spec.question,
    note: spec.note,
    thing: spec.thing,
    choices: (spec.choices ?? []).map((label, index) => ({
      label,
      file: spec.choiceFiles ? index : undefined,
    })),
    files,
    state: spec.state,
    place: spec.state === "open" ? "window" : undefined,
    price: spec.kind === "fyi" ? 0 : files.reduce((sum, file) => sum + file.price, 0),
    createdAt: at,
    queuedAt: at,
  };
}

/**
 * open: the person's own machine, nothing to sign in to. remote: signed in on
 * a remote Showby, with devices and passkeys. signed-out: at the sign-in
 * screen of a remote Showby.
 */
export type MockMode = "open" | "remote" | "signed-out" | "empty";

/** Where a sample device, passkey, token or plugin came from. */
type Parent = { kind: "person" } | { kind: "session" | "passkey" | "token"; id: number };

/**
 * Sessions and passkeys as the sample keeps them: each with its maker, and
 * a session that left or lapsed kept while what it made is live, as the
 * server lists them. `madeBy` and `descendants` are worked out on listing.
 */
type MockSession = Omit<Session, "madeBy" | "descendants" | "current" | "state"> & {
  parent: Parent;
  state: "live" | "left" | "lapsed" | "ended";
};
type MockPasskey = Omit<Passkey, "madeBy" | "descendants"> & { parent: Parent; ended?: boolean };
type MockToken = Omit<Token, "madeBy" | "descendants"> & { parent: Parent; ended?: boolean };
type Node = "session" | "passkey" | "token";

/** Whether a sample row was made by the session, passkey or token named. */
const madeFrom = (parent: Parent, kind: Node, id: number) =>
  parent.kind === kind && "id" in parent && parent.id === id;

/** A code the sample sign-in screen takes, besides one made on a sample device. */
export const MOCK_CODE = "K7MW-3QXP";

const unusableCode = () =>
  new ShowbyError("unauthorized", "That code or link did not work.", {
    hint: "Make a new one on a device that is signed in (showby signin, or Settings → Devices), and use it within 10 minutes.",
  });

const unusablePasskey = () =>
  new ShowbyError("unauthorized", "That passkey did not sign you in.", {
    hint: "Try again, or sign in with a code from a device that is already signed in.",
  });

function randomCode(): string {
  let code = "";
  for (let i = 0; i < 8; i++)
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function randomId(bytes = 16): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A client over sample data, plus a way to follow its events and to stage R7. */
export function createMockClient(now = Date.now(), asked: MockMode = "open") {
  // "empty" is the person's own machine with everything in front answered (T3).
  const mode: Exclude<MockMode, "empty"> = asked === "empty" ? "open" : asked;
  const asks = new Map<number, Ask>();
  const media = new Map<string, string>();
  const verdicts: Verdict[] = [];
  const history = new Map<number, { seq: number; at: string; type: string; data?: unknown }[]>();
  const events: ShowbyEvent[] = [];
  const listeners = new Set<(event: ShowbyEvent) => void>();
  let settings: Settings = structuredClone({
    ...DEFAULT_SETTINGS,
    heldLanes: ["game/levels", "game/icons"],
  });
  let themes: Theme[] = [
    { id: "room", name: "Room", scheme: "dark", tokens: {}, builtin: true },
    { id: "paper", name: "Paper", scheme: "light", tokens: {}, builtin: true },
    {
      id: "slate",
      name: "Slate",
      scheme: "dark",
      tokens: { background: "#202226", surface: "#26282d", accent: "#7cc4fa" },
    },
  ];
  let plugins: InstalledPlugin[] = [
    {
      manifest: {
        id: "frame-compare",
        name: "Frame compare",
        version: "0.2.0",
        description: "A wipe between two clips, for spotting small differences.",
        controls: [{ id: "wipe", name: "Wipe", kinds: ["clip"] }],
      },
      enabled: true,
      files: [],
      installedAt: new Date(now - 86_400_000 * 3).toISOString(),
    },
    {
      manifest: {
        id: "tilemap",
        name: "Tile map",
        version: "0.4.0",
        description: "Shows a level's tile map with its layers.",
        kinds: [{ kind: "tilemap", name: "Tile map", match: { ext: [".tmj"] }, price: 15 }],
      },
      enabled: true,
      files: [],
      installedAt: new Date(now - 86_400_000 * 100).toISOString(),
    },
    {
      manifest: {
        id: "gltf",
        name: "glTF viewer",
        version: "1.0.1",
        description: "Shows .glb models you can turn.",
        kinds: [{ kind: "model", name: "3D model", match: { ext: [".glb"] }, price: 20 }],
      },
      enabled: false,
      files: [],
      installedAt: new Date(now - 86_400_000).toISOString(),
    },
  ];
  // Who installed or last changed each plugin: the tile map came from the
  // Android phone, so throwing that phone out switches it off.
  const pluginMakers = new Map<string, Parent>([
    ["frame-compare", { kind: "session", id: 3 }],
    ["tilemap", { kind: "session", id: 2 }],
    ["gltf", { kind: "person" }],
  ]);
  const tokens: MockToken[] = [
    {
      id: 1,
      name: "orchestrator",
      scopes: ["review", "watch"],
      createdAt: new Date(now - 86_400_000 * 2).toISOString(),
      lastUsedAt: new Date(now - 600_000).toISOString(),
      parent: { kind: "person" },
    },
    {
      id: 2,
      name: "ui agents",
      scopes: ["ask"],
      project: "game",
      lane: "ui-*",
      createdAt: new Date(now - 86_400_000).toISOString(),
      parent: { kind: "person" },
    },
    {
      id: 3,
      name: "phone shortcuts",
      scopes: ["answer"],
      createdAt: new Date(now - 86_400_000 * 110).toISOString(),
      lastUsedAt: new Date(now - 86_400_000 * 2).toISOString(),
      parent: { kind: "session", id: 2 },
    },
  ];
  // Push devices by endpoint: another of the sample person's, and this one
  // once the pretend subscribe flow runs.
  const devices = new Map<string, PushDevice>([
    [
      "https://push.example/mock/laptop",
      {
        id: 1,
        label: "Firefox on Linux",
        scopes: ["answer", "review"],
        createdAt: new Date(now - 86_400_000 * 4).toISOString(),
        lastSentAt: new Date(now - 3_600_000).toISOString(),
      },
    ],
  ]);
  // The notification log, newest first: why each notification went or did not.
  const laptop = { id: 1, label: "Firefox on Linux" };
  const SERVICE = "push.example";
  const logAt = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const pushLog: PushLogEntry[] = [
    { kind: "queue", outcome: "nothing", attempt: 1, asks: 1, at: logAt(12) },
    { kind: "queue", outcome: "gap", asks: 1, at: logAt(14), next: logAt(12) },
    { kind: "queue", outcome: "looking", asks: 2, at: logAt(41) },
    {
      kind: "queue",
      outcome: "sent",
      device: laptop,
      attempt: 2,
      service: SERVICE,
      status: 201,
      ms: 288,
      asks: 3,
      at: logAt(60),
    },
    {
      kind: "queue",
      outcome: "failed",
      device: laptop,
      attempt: 1,
      service: SERVICE,
      status: 503,
      ms: 1204,
      asks: 3,
      at: logAt(61),
      next: logAt(60),
    },
    {
      kind: "held",
      outcome: "sent",
      device: laptop,
      attempt: 1,
      service: SERVICE,
      status: 201,
      ms: 342,
      asks: 1,
      at: logAt(95),
    },
    { kind: "queue", outcome: "looking", asks: 1, at: logAt(130) },
    {
      kind: "queue",
      outcome: "sent",
      device: laptop,
      attempt: 1,
      service: SERVICE,
      status: 201,
      ms: 251,
      asks: 2,
      at: logAt(60 * 20),
    },
    { kind: "queue", outcome: "gap", asks: 1, at: logAt(60 * 20 + 3), next: logAt(60 * 20) },
    {
      kind: "test",
      outcome: "sent",
      device: laptop,
      attempt: 1,
      service: SERVICE,
      status: 201,
      ms: 410,
      at: logAt(60 * 26),
    },
    { kind: "queue", outcome: "off", asks: 1, at: logAt(60 * 30) },
    { kind: "queue", outcome: "no_devices", asks: 2, at: logAt(60 * 96) },
    // Older days: a sent one and a held-back one, twice a day.
    ...Array.from({ length: 12 }, (_, day) => [
      {
        kind: "queue",
        outcome: "sent",
        device: laptop,
        attempt: 1,
        service: SERVICE,
        status: 201,
        ms: 230 + day * 7,
        asks: 1 + (day % 3),
        at: logAt(60 * (100 + day * 24)),
      },
      { kind: "queue", outcome: "looking", asks: 1, at: logAt(60 * (104 + day * 24)) },
    ]).flat(),
  ].map((entry, index, all) => ({ id: all.length - index, ...entry }) as PushLogEntry);
  // Three projects: the game, its web site, and its tools, paused.
  const paused = new Set<string>(["tools"]);
  // Project icons (J9): the game's set by an agent, the site's chosen by the
  // person, the tools' none. Uploaded pictures are kept as object addresses.
  const projectIcons = new Map<
    string,
    { url: string; setBy: "person" | "agent"; at: string } | null
  >([
    [
      "game",
      {
        url: "/mock/icon-game.svg",
        setBy: "agent",
        at: new Date(now - 3 * 86_400_000).toISOString(),
      },
    ],
    [
      "site",
      { url: "/mock/icon-site.svg", setBy: "person", at: new Date(now - 86_400_000).toISOString() },
    ],
  ]);
  const removedAt = new Map<string, string>();
  const blobs = new Map<string, Blob>();
  let focus: string | null = null;
  let nextId = 160;
  let seq = 0;

  // Signed-in devices and passkeys, for a remote Showby. This browser is
  // session 3, signed in with the person token, with a passkey of its own.
  // The Linux laptop signed itself out but the phone it paired is still in;
  // an Android phone lapsed, and its passkey still works.
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const ALL: Session["scopes"] = ["review", "answer", "watch", "admin"];
  let signedIn = mode === "remote";
  let current = 3;
  const sessions: MockSession[] = [
    {
      id: 1,
      label: "Firefox on Linux",
      scopes: ALL,
      via: "token",
      createdAt: ago(60 * 24 * 6),
      lastUsedAt: ago(60 * 24 * 2),
      parent: { kind: "person" },
      state: "left",
    },
    {
      id: 2,
      label: "Chrome on Android",
      scopes: ALL,
      via: "pairing",
      createdAt: ago(60 * 24 * 130),
      lastUsedAt: ago(60 * 24 * 95),
      parent: { kind: "person" },
      state: "lapsed",
    },
    {
      id: 3,
      label: "Chrome on Mac",
      scopes: ALL,
      via: "token",
      createdAt: ago(60 * 26),
      lastUsedAt: ago(0),
      parent: { kind: "person" },
      state: "live",
    },
    {
      id: 4,
      label: "Safari on iPhone",
      scopes: ["review", "answer", "watch"],
      via: "pairing",
      createdAt: ago(60 * 24 * 3),
      lastUsedAt: ago(12),
      parent: { kind: "session", id: 1 },
      state: "live",
    },
    {
      id: 5,
      label: "Review laptop",
      scopes: ["review"],
      project: "game",
      via: "token",
      createdAt: ago(60 * 24 * 2),
      lastUsedAt: ago(60 * 5),
      parent: { kind: "token", id: 1 },
      state: "live",
    },
  ];
  const passkeys: MockPasskey[] = [
    {
      id: 1,
      label: "Chrome on Mac",
      scopes: ALL,
      createdAt: ago(60 * 25),
      lastUsedAt: ago(60 * 24),
      parent: { kind: "session", id: 3 },
    },
    {
      id: 2,
      label: "Chrome on Android",
      scopes: ALL,
      createdAt: ago(60 * 24 * 120),
      parent: { kind: "session", id: 2 },
    },
  ];
  /** Credential ids the fake authenticator holds, by passkey id. */
  const credentials = new Map<number, string>([[1, "bW9jay1wYXNza2V5LTE"]]);
  let pairing: {
    code: string;
    secret: string;
    expiresAt: number;
    label?: string;
    scopes: Session["scopes"];
  } | null = null;
  let pairingTimer: ReturnType<typeof setTimeout> | undefined;

  /** Live sessions, passkeys and tokens under one, however deep, through ones that left. */
  function descendants(kind: Node, id: number): number {
    let count = 0;
    for (const each of sessions) {
      if (each.state === "ended" || !madeFrom(each.parent, kind, id)) continue;
      count += (each.state === "live" ? 1 : 0) + descendants("session", each.id);
    }
    for (const each of passkeys) {
      if (each.ended || !madeFrom(each.parent, kind, id)) continue;
      count += 1 + descendants("passkey", each.id);
    }
    for (const each of tokens) {
      if (each.ended || !madeFrom(each.parent, kind, id)) continue;
      count += 1 + descendants("token", each.id);
    }
    return count;
  }

  /**
   * Throw out everything under one, and switch off the plugins any of them
   * installed or changed; returns how many live ones ended and plugins went off.
   */
  function throwOut(top: Node, topId: number): { ended: number; pluginsOff: number } {
    let pluginsOff = 0;
    const under = (kind: Node, id: number): number => {
      for (const plugin of plugins) {
        const maker = pluginMakers.get(plugin.manifest.id);
        if (plugin.enabled && maker && madeFrom(maker, kind, id)) {
          plugin.enabled = false;
          pluginsOff++;
        }
      }
      let count = 0;
      for (const each of sessions) {
        if (each.state === "ended" || !madeFrom(each.parent, kind, id)) continue;
        count += each.state === "live" ? 1 : 0;
        each.state = "ended";
        count += under("session", each.id);
      }
      for (const each of passkeys) {
        if (each.ended || !madeFrom(each.parent, kind, id)) continue;
        each.ended = true;
        credentials.delete(each.id);
        count += 1 + under("passkey", each.id);
      }
      for (const each of tokens) {
        if (each.ended || !madeFrom(each.parent, kind, id)) continue;
        each.ended = true;
        count += 1 + under("token", each.id);
      }
      return count;
    };
    const ended = under(top, topId);
    if (pluginsOff > 0) emit("plugin.changed");
    if (sessions.find((each) => each.id === current)?.state === "ended") signedIn = false;
    return { ended, pluginsOff };
  }

  /** As the server names a maker: a thrown-out device keeps its name and loses its state. */
  function madeByOf(parent: Parent): Session["madeBy"] {
    if (parent.kind === "person") return { kind: "person" };
    if (parent.kind === "token") {
      return { kind: "token", id: parent.id, label: tokens.find((t) => t.id === parent.id)?.name };
    }
    if (parent.kind === "passkey") {
      const passkey = passkeys.find((each) => each.id === parent.id && !each.ended);
      return { kind: "passkey", id: parent.id, label: passkey?.label };
    }
    const session = sessions.find((each) => each.id === parent.id);
    return {
      kind: "session",
      id: parent.id,
      label: session?.label,
      ...(session && session.state !== "ended" ? { state: session.state } : {}),
    };
  }

  function listed(session: MockSession): Session {
    const { parent, state, ...rest } = session;
    return {
      ...copy(rest),
      state: state === "ended" ? "left" : state,
      current: signedIn && session.id === current,
      madeBy: madeByOf(parent),
      descendants: descendants("session", session.id),
    };
  }

  function listedToken(token: MockToken): Token {
    const { parent, ended: _ended, ...rest } = token;
    return {
      ...copy(rest),
      madeBy: madeByOf(parent),
      descendants: descendants("token", token.id),
    };
  }

  function listedPlugin(plugin: InstalledPlugin): InstalledPlugin {
    const maker = pluginMakers.get(plugin.manifest.id);
    return { ...copy(plugin), ...(maker ? { madeBy: madeByOf(maker) } : {}) };
  }

  /** Who is asking, as a maker: this device when signed in, else the person token. */
  function caller(): Parent {
    return mode === "remote" && signedIn ? { kind: "session", id: current } : { kind: "person" };
  }

  function listedPasskey(passkey: MockPasskey): Passkey {
    const { parent, ended: _ended, ...rest } = passkey;
    return {
      ...copy(rest),
      madeBy: madeByOf(parent),
      descendants: descendants("passkey", passkey.id),
    };
  }

  for (const spec of SPECS) {
    const ask = build(spec, now);
    asks.set(ask.id, ask);
    spec.files.forEach((file, index) => media.set(`${ask.id}/${index}`, MEDIA[file.media]!.url));
    history.set(ask.id, [{ seq: ++seq, at: ask.createdAt, type: "ask.created" }]);
  }
  link(136, 142);
  asks.get(139)!.returnReason = "The icon is blurred at 16 px; export it at 1x.";
  link(139, 152);

  // A believable record of answers, for "Your last answers" beside the empty queue (T3).
  for (const [i, past] of PAST.entries()) {
    const ask = build({ ...past.spec, id: 100 + i, state: "open" }, now);
    asks.set(ask.id, ask);
    past.spec.files.forEach((file, index) =>
      media.set(`${ask.id}/${index}`, MEDIA[file.media]!.url),
    );
    history.set(ask.id, [{ seq: ++seq, at: ask.createdAt, type: "ask.created" }]);
    answerAsk(ask, past.answer, false);
    ask.verdict!.at = new Date(now - past.answeredMinutesAgo * 60_000).toISOString();
  }
  if (asked === "empty") {
    let minutes = 3;
    for (const ask of asks.values()) {
      if (ask.state === "held") ask.state = "returned";
      if (ask.state !== "open") continue;
      answerAsk(
        ask,
        ask.choices.length > 0
          ? { kind: "choice", choice: 0 }
          : { kind: "text", text: "Looks right to me." },
        false,
      );
      ask.verdict!.at = new Date(now - minutes * 60_000).toISOString();
      minutes += 4;
    }
  }

  // The empty queue: a backdrop for the dark scheme, none for the light one (T3).
  let emptyPage: EmptyPage = {
    dark: {
      url: "/mock/backdrop.png",
      mime: "image/png",
      size: 3511,
      ...BACKDROP_DEFAULTS,
      at: new Date(now - 86_400_000).toISOString(),
    },
  };
  let backdropVersion = 1;

  function link(old: number, next: number) {
    asks.get(old)!.replacedBy = next;
    asks.get(next)!.replaces = old;
  }

  function emit(type: ShowbyEvent["type"], ask?: Ask, data?: unknown, about?: string) {
    const event: ShowbyEvent = {
      seq: ++seq,
      at: new Date().toISOString(),
      type,
      askId: ask?.id,
      project: ask?.project ?? about,
      lane: ask?.lane,
      data,
    };
    events.push(event);
    if (ask) history.get(ask.id)?.push({ seq: event.seq, at: event.at, type, data });
    // Let the caller's promise settle first, as a server would.
    setTimeout(() => listeners.forEach((listener) => listener(event)), 0);
  }

  function answerAsk(ask: Ask, answer: Verdict["answer"], announce = true) {
    const verdict: Verdict = {
      id: verdicts.length + 1,
      askId: ask.id,
      at: new Date().toISOString(),
      answer,
    };
    verdicts.push(verdict);
    ask.state = "answered";
    ask.place = undefined;
    ask.verdict = verdict;
    if (announce) emit("ask.answered", ask, { verdict });
  }

  function get(id: number): Ask {
    const ask = asks.get(id);
    if (!ask) throw new ShowbyError("not_found", `There is no ask ${id}.`);
    return ask;
  }

  function sorted(filter: (ask: Ask) => boolean) {
    return [...asks.values()].filter(filter).toSorted((a, b) => a.id - b.id);
  }

  /** Held back by a pause or by another project's focus. */
  function heldBack(ask: Ask) {
    return paused.has(ask.project) || (focus !== null && ask.project !== focus);
  }

  function project(name: string) {
    const mine = [...asks.values()].filter((ask) => ask.project === name);
    if (mine.length === 0) throw new ShowbyError("not_found", `There is no project ${name}.`);
    return mine;
  }

  async function summaries(): Promise<ProjectSummary[]> {
    const view = await client.queue();
    const names = [...new Set([...asks.values()].map((ask) => ask.project))].toSorted();
    return names.map((name) => {
      const mine = project(name);
      const times = mine.map((ask) => ask.createdAt).toSorted();
      return {
        name,
        paused: paused.has(name),
        focused: focus === name,
        open: mine.filter((ask) => ask.state === "open").length,
        inWindow: view.window.filter((ask) => ask.project === name).length,
        held: mine.filter((ask) => ask.state === "held").length,
        createdAt: times[0]!,
        lastAskAt: times.at(-1),
        ...(projectIcons.get(name)
          ? { icon: { ...projectIcons.get(name)! } }
          : removedAt.has(name)
            ? { iconRemovedAt: removedAt.get(name) }
            : {}),
      };
    });
  }

  function meNow(): Me {
    if (mode === "open") {
      return {
        scopes: ["ask", "review", "answer", "watch", "admin"],
        host: "local",
        open: true,
        version: "0.0.0-demo",
      };
    }
    if (!signedIn) {
      throw new ShowbyError("unauthorized", "This Showby needs a token.", {
        hint: "Send it as `Authorization: Bearer <token>`, or sign in on the page.",
      });
    }
    const session = sessions.find((each) => each.id === current)!;
    return {
      scopes: session.scopes,
      host: "cloudflare",
      open: false,
      version: "0.0.0-demo",
      session: { id: session.id, label: session.label },
    };
  }

  /** A new session for this browser, made from `parent`. */
  function signInAs(
    via: Session["via"],
    label: string | undefined,
    parent: Parent,
    scopes: Session["scopes"] = ALL,
  ) {
    const id = Math.max(0, ...sessions.map((each) => each.id)) + 1;
    const at = new Date().toISOString();
    sessions.push({
      id,
      label: label ?? "Chrome on Android",
      scopes,
      via,
      createdAt: at,
      lastUsedAt: at,
      parent,
      state: "live",
    });
    current = id;
    signedIn = true;
    return meNow();
  }

  function needSignedIn() {
    if (mode !== "open" && !signedIn) meNow();
    if (mode === "open") {
      throw new ShowbyError(
        "invalid",
        "This Showby is in open mode, so nothing needs signing in.",
        {
          hint: "Run it with --remote and SHOWBY_PERSON_TOKEN set to sign in other devices.",
        },
      );
    }
  }

  const client: ShowbyClient = {
    async me() {
      return meNow();
    },
    async ask(input: Input<"ask">) {
      const id = nextId++;
      const fyi = input.kind === "fyi";
      const ask: Ask = {
        id,
        kind: fyi ? "fyi" : "ask",
        project: input.project ?? DEFAULT_PROJECT,
        lane: input.lane,
        question: input.question,
        note: input.note,
        thing: input.thing,
        choices: input.choices ?? [],
        files: [],
        state: fyi ? "unseen" : "open",
        place: fyi ? undefined : "window",
        price: 0,
        createdAt: new Date().toISOString(),
        queuedAt: new Date().toISOString(),
      };
      asks.set(id, ask);
      history.set(id, []);
      emit("ask.created", ask);
      return { ask: copy(ask), replaced: [], warnings: [] };
    },
    async withdraw({ id }) {
      const ask = get(id);
      ask.state = "withdrawn";
      emit("ask.withdrawn", ask);
      return copy(ask);
    },
    async inbox() {
      return { letters: [] };
    },
    async ack({ ids }) {
      return { acked: ids.length };
    },
    async queue() {
      const open = sorted((ask) => ask.state === "open");
      const awake = open.filter(
        (ask) => !ask.snoozedUntil || Date.parse(ask.snoozedUntil) < Date.now(),
      );
      const back = awake.filter(heldBack);
      const window: Ask[] = [];
      let price = 0;
      for (const ask of awake.filter((each) => !heldBack(each))) {
        if (window.length > 0 && price + ask.price > settings.windowSeconds) break;
        window.push(ask);
        price += ask.price;
      }
      for (const ask of open) {
        if (window.includes(ask)) ask.place = "window";
        else if (back.includes(ask)) ask.place = "paused";
        else if (ask.snoozedUntil && Date.parse(ask.snoozedUntil) >= Date.now())
          ask.place = "snoozed";
        else ask.place = "queued";
      }
      const waiting = awake.length - window.length - back.length;
      // A few more stand behind the window, as on a busy day, unless a focus narrows it.
      const behind = focus === null ? 4 : 0;
      return {
        window: copy(window),
        windowPrice: price,
        waiting: { count: waiting + behind, price: waiting * 60 + behind * 95 },
        snoozed: open.length - awake.length,
        paused: back.length,
        held: sorted((ask) => ask.state === "held").length,
        fyi: sorted((ask) => ask.state === "unseen").length,
        focus,
      };
    },
    async seeFyis(input = {}) {
      const rows = sorted(
        (ask) => ask.state === "unseen" && (input.through === undefined || ask.id <= input.through),
      );
      for (const ask of rows) {
        ask.state = "seen";
        emit("ask.seen", ask);
      }
      return { seen: rows.length };
    },
    async answer({ id, verdict }) {
      const ask = get(id);
      if (ask.state === "superseded") {
        throw new ShowbyError("superseded", `Ask ${id} was replaced by ask ${ask.replacedBy}.`, {
          replacedBy: ask.replacedBy,
          hint: "Answer the ask that replaced it.",
        });
      }
      if (ask.state !== "open")
        throw new ShowbyError("conflict", `Ask ${id} is ${ask.state}, not open.`);
      if (verdict.kind === "not_now") {
        const minutes = verdict.minutes ?? settings.notNowMinutes;
        ask.snoozedUntil = new Date(Date.now() + minutes * 60_000).toISOString();
        ask.place = "snoozed";
        emit("ask.snoozed", ask);
      } else {
        answerAsk(ask, verdict);
      }
      return copy(ask);
    },
    async unsnooze({ id }) {
      const ask = get(id);
      ask.snoozedUntil = undefined;
      ask.place = "window";
      emit("ask.unsnoozed", ask);
      return copy(ask);
    },
    async setDuration({ id, index, duration }) {
      const ask = get(id);
      const file = ask.files[index];
      if (file) file.duration = duration;
      return copy(ask);
    },
    async held() {
      return { asks: copy(sorted((ask) => ask.state === "held")) };
    },
    async release({ id, question }) {
      const ask = get(id);
      if (ask.state !== "held") throw new ShowbyError("conflict", `Ask ${id} is not held.`);
      ask.state = "open";
      ask.place = "window";
      if (question) ask.question = question;
      ask.queuedAt = new Date().toISOString();
      emit("ask.released", ask, question ? { question } : undefined);
      return copy(ask);
    },
    async return({ id, reason }) {
      const ask = get(id);
      if (ask.state !== "held") throw new ShowbyError("conflict", `Ask ${id} is not held.`);
      ask.state = "returned";
      ask.returnReason = reason;
      emit("ask.returned", ask, { reason });
      return copy(ask);
    },
    async getAsk({ id }): Promise<AskDetail> {
      const ask = get(id);
      const chain = sorted(
        (other) =>
          !!ask.thing &&
          other.thing === ask.thing &&
          other.project === ask.project &&
          other.lane === ask.lane,
      );
      return {
        ask: copy(ask),
        verdicts: copy(verdicts.filter((verdict) => verdict.askId === id)),
        history: copy(history.get(id) ?? []),
        takes: chain.length > 0 ? chain.map((other) => other.id) : [id],
      };
    },
    async listAsks(input = {}) {
      const limit = input.limit ?? 50;
      const all = sorted(
        (ask) =>
          (!input.project || ask.project === input.project) &&
          (!input.lane || ask.lane === input.lane) &&
          (!input.state || ask.state === input.state) &&
          (!input.kind || ask.kind === input.kind) &&
          (!input.thing || ask.thing === input.thing) &&
          (input.before === undefined || ask.id < input.before),
      ).toReversed();
      const page = all.slice(0, limit);
      return {
        asks: copy(page),
        next: all.length > limit ? page[page.length - 1]!.id : undefined,
      };
    },
    async events(input = {}) {
      const after = input.after ?? 0;
      const found = events.filter((event) => event.seq > after).slice(0, input.limit ?? 500);
      return { events: copy(found), next: found.at(-1)?.seq ?? after };
    },
    async listProjects() {
      return { projects: await summaries() };
    },
    async setProject({ name, paused: pause }) {
      project(name);
      if (paused.has(name) !== pause) {
        if (pause) paused.add(name);
        else paused.delete(name);
        emit(pause ? "project.paused" : "project.resumed", undefined, undefined, name);
        if (pause && focus === name) {
          focus = null;
          emit("focus.changed", undefined, { focus: null, was: name });
        }
      }
      return (await summaries()).find((each) => each.name === name)!;
    },
    async emptyPage() {
      return copy(emptyPage);
    },
    async setBackdrop(input) {
      const { scheme = "both", blob, ...changes } = input;
      const at = new Date().toISOString();
      if (blob !== undefined) {
        const bytes = blobs.get(blob);
        if (!bytes) {
          throw new ShowbyError("missing_blob", "The picture's bytes were never uploaded.");
        }
        const head = new Uint8Array(await bytes.slice(0, 32).arrayBuffer());
        const text = new TextDecoder("latin1").decode(head);
        const type =
          head[0] === 0x89 && head[1] === 0x50
            ? "image/png"
            : head[0] === 0xff && head[1] === 0xd8
              ? "image/jpeg"
              : text.startsWith("RIFF") && text.slice(8, 12) === "WEBP"
                ? "image/webp"
                : text.startsWith("GIF8")
                  ? "image/gif"
                  : text.slice(4, 8) === "ftyp" && /avi[fs]/.test(text.slice(8, 32))
                    ? "image/avif"
                    : null;
        if (!type || bytes.size > BACKDROP_MAX_BYTES) {
          const what = !type
            ? "That file is not a picture Showby takes as a backdrop."
            : `That file is ${(bytes.size / 1024 / 1024).toFixed(1)} MB.`;
          throw new ShowbyError("invalid", `${what} ${BACKDROP_LIMITS}`, {
            hint: "Export it as a PNG, JPEG or WebP, smaller if it is too large, and try again.",
          });
        }
        const picture = {
          url: URL.createObjectURL(new Blob([bytes], { type })),
          mime: type,
          size: bytes.size,
          ...BACKDROP_DEFAULTS,
          ...changes,
          at,
        };
        if (scheme === "light") emptyPage = { ...emptyPage, light: picture };
        else
          emptyPage = {
            ...emptyPage,
            dark: picture,
            ...(scheme === "both" ? { light: undefined } : {}),
          };
      } else {
        const which = scheme === "both" ? (["dark", "light"] as const) : [scheme];
        if (!which.some((each) => emptyPage[each])) {
          throw new ShowbyError("not_found", "There is no backdrop to change.", {
            hint: "Choose a picture first: showby backdrop set <file>",
          });
        }
        for (const each of which) {
          const was = emptyPage[each];
          if (was) emptyPage = { ...emptyPage, [each]: { ...was, ...changes, at } };
        }
      }
      backdropVersion++;
      emit("empty.changed", undefined, { version: backdropVersion });
      return copy(emptyPage);
    },
    async clearBackdrop(input) {
      const scheme = input?.scheme ?? "both";
      if (scheme !== "light") emptyPage = { ...emptyPage, dark: undefined };
      if (scheme !== "dark") emptyPage = { ...emptyPage, light: undefined };
      emit("empty.changed", undefined, { scheme });
      return copy(emptyPage);
    },
    async setEmptyWords(input) {
      emptyPage = {
        ...emptyPage,
        headline: keptOr(input.headline, emptyPage.headline),
        line: keptOr(input.line, emptyPage.line),
      };
      emit("empty.changed", undefined, { words: true });
      return copy(emptyPage);
    },
    async lastAnswers(input) {
      const answered = [...asks.values()]
        .filter((ask) => ask.state === "answered" && ask.verdict)
        .toSorted((a, b) => b.verdict!.at.localeCompare(a.verdict!.at));
      return { asks: copy(answered.slice(0, input?.limit ?? 8)) };
    },
    async setProjectIcon({ project: name, blob, by }) {
      project(name);
      const bytes = blobs.get(blob);
      if (!bytes) {
        throw new ShowbyError("missing_blob", "The icon's bytes were never uploaded.", {
          hint: "Upload the file first (PUT /api/blobs/<sha256>), or run: showby project icon <file>",
        });
      }
      const head = new Uint8Array(await bytes.slice(0, 512).arrayBuffer());
      const text = new TextDecoder().decode(head);
      const type =
        head[0] === 0x89 && head[1] === 0x50
          ? "image/png"
          : head[0] === 0xff && head[1] === 0xd8
            ? "image/jpeg"
            : text.startsWith("RIFF") && text.slice(8, 12) === "WEBP"
              ? "image/webp"
              : /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)
                ? "image/svg+xml"
                : null;
      if (!type || bytes.size > 256 * 1024) {
        const what = !type
          ? "That file is not a picture Showby takes as an icon."
          : `That file is ${Math.ceil(bytes.size / 1024)} KB.`;
        throw new ShowbyError(
          "invalid",
          `${what} An icon is a PNG, JPEG, WebP or SVG file of at most 256 KB.`,
          {
            hint: "Use the project's own icon, logo or favicon if it fits, or draw a simple square SVG.",
          },
        );
      }
      const setBy = by ?? "person";
      const icon = {
        url: URL.createObjectURL(new Blob([bytes], { type })),
        setBy,
        at: new Date().toISOString(),
      };
      projectIcons.set(name, icon);
      removedAt.delete(name);
      emit("project.icon", undefined, { by: setBy }, name);
      return { project: name, icon: { ...icon } };
    },
    async clearProjectIcon({ project: name }) {
      project(name);
      if (projectIcons.get(name)) {
        projectIcons.set(name, null);
        removedAt.set(name, new Date().toISOString());
        emit("project.icon", undefined, { icon: null, by: "person" }, name);
      }
      return { project: name };
    },
    async setFocus({ project: name }) {
      if (name !== null) project(name);
      if (name !== null && paused.delete(name)) emit("project.resumed", undefined, undefined, name);
      if (focus !== name) {
        const was = focus;
        focus = name;
        emit("focus.changed", undefined, { focus: name, was }, name ?? undefined);
      }
      return { focus };
    },
    async getSettings() {
      return copy(settings);
    },
    async putSettings(input) {
      settings = { ...settings, ...input } as Settings;
      emit("settings.changed");
      return copy(settings);
    },
    async listThemes() {
      return { themes: copy(themes) };
    },
    async putTheme(theme) {
      themes = [...themes.filter((other) => other.id !== theme.id), theme];
      emit("theme.changed");
      return copy(theme);
    },
    async deleteTheme({ id }) {
      const before = themes.length;
      themes = themes.filter((theme) => theme.id !== id || theme.builtin);
      emit("theme.changed");
      return { deleted: themes.length < before };
    },
    async listPlugins() {
      return { plugins: plugins.map(listedPlugin) };
    },
    async putPlugin(input) {
      const plugin: InstalledPlugin = {
        manifest: input.manifest,
        enabled: false,
        files: [],
        installedAt: new Date().toISOString(),
      };
      plugins = [...plugins.filter((p) => p.manifest.id !== input.manifest.id), plugin];
      pluginMakers.set(plugin.manifest.id, caller());
      emit("plugin.changed");
      return listedPlugin(plugin);
    },
    async setPluginEnabled({ id, enabled }) {
      const plugin = plugins.find((p) => p.manifest.id === id);
      if (!plugin) throw new ShowbyError("not_found", `There is no plugin ${id}.`);
      plugin.enabled = enabled;
      pluginMakers.set(id, caller());
      emit("plugin.changed");
      return listedPlugin(plugin);
    },
    async deletePlugin({ id }) {
      const before = plugins.length;
      plugins = plugins.filter((p) => p.manifest.id !== id);
      emit("plugin.changed");
      return { deleted: plugins.length < before };
    },
    async listTokens() {
      return { tokens: tokens.filter((token) => !token.ended).map(listedToken) };
    },
    async createToken(input) {
      const held = meNow().scopes;
      const missing = input.scopes.filter((scope) => !held.includes(scope));
      if (missing.length > 0) {
        throw new ShowbyError(
          "forbidden",
          `A token can only get scopes you hold, and you do not hold ${missing.join(", ")}.`,
          { hint: `Ask for some of: ${held.join(", ")}.` },
        );
      }
      const token: MockToken = {
        id: Math.max(0, ...tokens.map((each) => each.id)) + 1,
        name: input.name,
        scopes: input.scopes,
        project: input.project || undefined,
        lane: input.lane || undefined,
        createdAt: new Date().toISOString(),
        parent: caller(),
      };
      tokens.push(token);
      return {
        token: listedToken(token),
        secret: `sby_demo${Math.random().toString(36).slice(2, 14)}`,
      };
    },
    async revokeToken({ id }) {
      const token = tokens.find((each) => each.id === id && !each.ended);
      if (!token) return { revoked: false, ended: 0, pluginsOff: 0 };
      token.ended = true;
      return { revoked: true, ...throwOut("token", id) };
    },
    async pushKey() {
      return {
        publicKey:
          "BMockMockMockMockMockMockMockMockMockMockMockMockMockMockMockMockMockMockMockMockMockMockMo",
      };
    },
    async subscribePush(input) {
      const found = devices.get(input.endpoint);
      if (found) return copy(found);
      const device: PushDevice = {
        id: Math.max(0, ...[...devices.values()].map((d) => d.id)) + 1,
        label: input.label || "A browser",
        scopes: ["answer", "review"],
        createdAt: new Date().toISOString(),
      };
      devices.set(input.endpoint, device);
      return copy(device);
    },
    async unsubscribePush({ endpoint }) {
      return { removed: devices.delete(endpoint) };
    },
    async listPushDevices() {
      return { devices: copy([...devices.values()]) };
    },
    async removePushDevice({ id }) {
      const endpoint = [...devices].find(([, device]) => device.id === id)?.[0];
      return { removed: endpoint !== undefined && devices.delete(endpoint) };
    },
    async testPush(input) {
      const to = input?.endpoint
        ? [devices.get(input.endpoint)].filter((device) => device !== undefined)
        : [...devices.values()].filter((device) => !device.failed);
      if (input?.endpoint && to.length === 0) {
        throw new ShowbyError("not_found", "That device has no notifications on.");
      }
      for (const device of to) device.lastSentAt = new Date().toISOString();
      return { sent: to.length > 0, devices: to.length };
    },
    async pushLog(input) {
      return { entries: copy(pushLog.slice(0, input?.limit ?? 200)) };
    },
    async hasBlob(sha256) {
      return blobs.has(sha256);
    },
    async putBlob(sha256, body) {
      const blob = body instanceof Blob ? body : new Blob([body as BlobPart]);
      blobs.set(sha256, blob);
      return { sha256, size: blob.size };
    },
    fileUrl: (askId, index) => media.get(`${askId}/${index}`) ?? "/mock/missing",
    readFile: (askId, index) => fetch(media.get(`${askId}/${index}`) ?? "/mock/missing"),
    pluginUrl: (pluginId, path) => `/plugins/${pluginId}/${path}`,
    async signIn(token, label) {
      if (mode === "open") return meNow();
      await sleep(400);
      if (!token.startsWith("sby_") || token.length < 12) {
        throw new ShowbyError("unauthorized", "That token is not valid here.", {
          hint: "Check it was copied whole, and that it has not been revoked.",
        });
      }
      return signInAs("token", label, { kind: "person" });
    },
    async signOut() {
      if (mode === "open") return;
      const session = sessions.find((each) => each.id === current);
      if (session) session.state = "left";
      signedIn = false;
    },
    async pair(request) {
      await sleep(500);
      const from: Parent = { kind: "session", id: 3 };
      if ("secret" in request) {
        if (!pairing || request.secret !== pairing.secret) throw unusableCode();
        const used = pairing;
        pairing = null;
        // The name the maker chose wins over the one this device guesses.
        return signInAs("pairing", used.label ?? request.label, from, used.scopes);
      }
      const code = normalizeCode(request.code);
      const made =
        pairing && normalizeCode(pairing.code) === code && pairing.expiresAt > Date.now();
      if (!made && code !== normalizeCode(MOCK_CODE)) throw unusableCode();
      const used = made ? pairing : null;
      if (made) pairing = null;
      return signInAs("pairing", used?.label ?? request.label, from, used?.scopes);
    },
    async passkeyOptions() {
      return {
        challenge: "bW9jay1jaGFsbGVuZ2UtZm9yLXNpZ25pbmctaW4",
        rpId: location.hostname,
        timeout: 300_000,
        userVerification: "required",
        allowCredentials: [],
      };
    },
    async passkeySignIn(assertion) {
      await sleep(300);
      const found = [...credentials].find(([, id]) => id === assertion.credentialId);
      const passkey = found && passkeys.find((each) => each.id === found[0] && !each.ended);
      if (!passkey) throw unusablePasskey();
      passkey.lastUsedAt = new Date().toISOString();
      return signInAs("passkey", assertion.label, { kind: "passkey", id: passkey.id });
    },
    async listSessions() {
      needSignedIn();
      return {
        sessions: sessions
          .filter(
            (each) =>
              each.state === "live" ||
              (each.state !== "ended" && descendants("session", each.id) > 0),
          )
          .map(listed),
      };
    },
    async revokeSession({ id }) {
      needSignedIn();
      const session = sessions.find((each) => each.id === id && each.state !== "ended");
      if (!session) return { revoked: false, ended: 0, pluginsOff: 0 };
      if (id === current) {
        // Leaving: only this device ends; what it made stays.
        session.state = "left";
        signedIn = false;
        return { revoked: true, ended: 0, pluginsOff: 0 };
      }
      // Throwing out: it and everything it made.
      session.state = "ended";
      return { revoked: true, ...throwOut("session", id) };
    },
    async renameSession({ id, label }) {
      needSignedIn();
      const session = sessions.find((each) => each.id === (id ?? current));
      if (!session || session.state === "ended") {
        throw new ShowbyError("not_found", `There is no signed-in device ${id}.`);
      }
      session.label = label.trim();
      return listed(session);
    },
    async startPairing(input) {
      needSignedIn();
      await sleep(250);
      clearTimeout(pairingTimer);
      const held = sessions.find((each) => each.id === current)!.scopes;
      const scopes = input?.scopes ?? held.filter((scope) => scope !== "ask" && scope !== "admin");
      const made = {
        code: randomCode(),
        secret: randomId(24),
        expiresAt: Date.now() + PAIRING_MINUTES * 60_000,
        label: input?.label,
        scopes,
      };
      pairing = made;
      const maker = current;
      // A phone opens the link a few seconds later, as one would.
      pairingTimer = setTimeout(() => {
        if (pairing !== made) return;
        pairing = null;
        const label = input?.label ?? "Chrome on Pixel";
        const id = Math.max(0, ...sessions.map((each) => each.id)) + 1;
        const at = new Date().toISOString();
        sessions.push({
          id,
          label,
          scopes,
          via: "pairing",
          createdAt: at,
          lastUsedAt: at,
          parent: { kind: "session", id: maker },
          state: "live",
        });
        emit("device.paired", undefined, { session: id, label, scopes });
      }, 6000);
      return {
        code: made.code,
        url: `${location.origin}/pair#${made.secret}`,
        expiresAt: new Date(made.expiresAt).toISOString(),
      };
    },
    async passkeyRegisterOptions() {
      needSignedIn();
      return {
        challenge: "bW9jay1jaGFsbGVuZ2UtZm9yLWFkZGluZw",
        rp: { id: location.hostname, name: "Showby" },
        user: { id: "bW9jay11c2Vy", name: "showby", displayName: "Showby" },
        pubKeyCredParams: [
          { type: "public-key", alg: -8 },
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        timeout: 300_000,
        attestation: "none",
        authenticatorSelection: {
          residentKey: "required",
          requireResidentKey: true,
          userVerification: "required",
        },
        excludeCredentials: [...credentials.values()].map((id) => ({
          type: "public-key",
          id,
        })),
      };
    },
    async passkeyRegister(input) {
      needSignedIn();
      const session = sessions.find((each) => each.id === current)!;
      const passkey: MockPasskey = {
        id: Math.max(0, ...passkeys.map((each) => each.id)) + 1,
        label: input.label ?? session.label,
        scopes: session.scopes,
        createdAt: new Date().toISOString(),
        parent: { kind: "session", id: session.id },
      };
      passkeys.push(passkey);
      credentials.set(passkey.id, input.credentialId);
      return listedPasskey(passkey);
    },
    async listPasskeys() {
      needSignedIn();
      return { passkeys: passkeys.filter((each) => !each.ended).map(listedPasskey) };
    },
    async removePasskey({ id }) {
      needSignedIn();
      const passkey = passkeys.find((each) => each.id === id && !each.ended);
      if (!passkey) return { removed: false, ended: 0, pluginsOff: 0 };
      passkey.ended = true;
      credentials.delete(id);
      return { removed: true, ...throwOut("passkey", id) };
    },
  };

  /**
   * A pretend authenticator for `?mock`, standing in for
   * navigator.credentials: it asks nothing and answers after a moment.
   */
  const authenticator = {
    async create(): Promise<unknown> {
      await sleep(700);
      const rawId = new TextEncoder().encode(`mock-passkey-${randomId(4)}`).buffer;
      const empty = new Uint8Array(37).buffer;
      return {
        rawId,
        response: {
          clientDataJSON: new TextEncoder().encode("{}").buffer,
          getAuthenticatorData: () => empty,
          getPublicKey: () => new Uint8Array(91).buffer,
          getPublicKeyAlgorithm: () => -7,
          getTransports: () => ["internal"],
        },
      };
    },
    async get(): Promise<unknown> {
      await sleep(700);
      const latest = [...credentials.values()].at(-1);
      if (!latest)
        throw new DOMException(
          "The operation either timed out or was not allowed.",
          "NotAllowedError",
        );
      const bytes = Uint8Array.from(atob(latest.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
        c.charCodeAt(0),
      );
      const empty = new Uint8Array(37).buffer;
      return {
        rawId: bytes.buffer,
        response: { clientDataJSON: empty, authenticatorData: empty, signature: empty },
      };
    },
  };

  return {
    client,
    authenticator,
    onEvent(listener: (event: ShowbyEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** R7: replace an unanswered ask with a new one about the same thing, as an agent would. */
    supersede(id: number) {
      const old = get(id);
      const ask: Ask = {
        ...copy(old),
        id: nextId++,
        question: old.question,
        replaces: old.id,
        createdAt: new Date().toISOString(),
        queuedAt: new Date().toISOString(),
      };
      asks.set(ask.id, ask);
      old.files.forEach((_, index) =>
        media.set(`${ask.id}/${index}`, media.get(`${old.id}/${index}`)!),
      );
      history.set(ask.id, []);
      old.state = "superseded";
      old.place = undefined;
      old.replacedBy = ask.id;
      emit("ask.created", ask);
      emit("ask.superseded", old, { replacedBy: ask.id });
      return ask.id;
    },
  };
}

export type MockShowby = ReturnType<typeof createMockClient>;
