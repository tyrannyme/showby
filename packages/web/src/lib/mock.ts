// A ShowbyClient over sample data held in memory, for demos, screenshots and
// tests. The page uses it when the address has `?mock`. Its media lives in
// /mock/ beside the page.
import {
  BACKDROP_DEFAULTS,
  BACKDROP_LIMITS,
  BACKDROP_MAX_BYTES,
  BACKDROP_TYPES,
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
  type Me,
  type Passkey,
  type ProjectSummary,
  type PushDevice,
  type PushLogEntry,
  type Session,
  type Settings,
  type ShowbyClient,
  type ShowbyEvent,
  type Theme,
  type Token,
  type Verdict,
} from "@showby/protocol";

const MEDIA = {
  "clip-a": { url: "/mock/clip-a.webm", mime: "video/webm", kind: "clip", duration: 6 },
  "clip-b": { url: "/mock/clip-b.webm", mime: "video/webm", kind: "clip", duration: 6 },
  "clip-c": { url: "/mock/clip-c.webm", mime: "video/webm", kind: "clip", duration: 6 },
  sound: { url: "/mock/sound.ogg", mime: "audio/ogg", kind: "sound", duration: 8 },
  picture: { url: "/mock/picture.jpg", mime: "image/jpeg", kind: "picture" },
  page: { url: "/mock/page.html", mime: "text/html", kind: "page" },
  notes: { url: "/mock/page.html", mime: "text/plain", kind: "file" },
} as const satisfies Record<string, { url: string; mime: string; kind: string; duration?: number }>;

/** A file of a sample ask: its media, its name, and its label. */
type FileSpec = [media: keyof typeof MEDIA, name: string, label?: string];

type Spec = {
  id: number;
  kind?: "fyi";
  /** `<project>/<lane>`. */
  in: string;
  question: string;
  note?: string;
  thing?: string;
  choices?: string[];
  /** Each choice is shown by the file of the same index. */
  choiceFiles?: boolean;
  files?: FileSpec[];
  state: AskState;
  minutesAgo: number;
  /** Answered before the sample starts: what, and how many minutes ago. */
  answered?: [Verdict["answer"], minutesAgo: number];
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

/** A sample ask: where, how many minutes ago, its state and its question, then the rest. */
const sample = (
  id: number,
  where: string,
  minutesAgo: number,
  state: AskState,
  question: string,
  rest: Partial<Spec> = {},
): Spec => ({ id, in: where, minutesAgo, state, question, ...rest });

/** An ask answered before the sample starts, for "Your last answers" beside the empty queue. */
const past = (
  id: number,
  where: string,
  minutesAgo: number,
  question: string,
  answered: Spec["answered"],
  rest: Partial<Spec>,
) => sample(id, where, minutesAgo, "open", question, { answered, ...rest });

const INTRO = "Which intro reads best on the title screen?";
const yes = { kind: "choice", choice: 0 } as const;

const SPECS: Spec[] = [
  // Fyis: what the agents did, to glance at.
  sample(120, "game/ui-polish", 340, "seen", "Settings screen merged: the old one is gone.", {
    kind: "fyi",
  }),
  sample(133, "site/deploy", 140, "unseen", "Docs deployed: production has the new install page.", {
    kind: "fyi",
    thing: "docs-deploy",
  }),
  sample(
    110,
    "game/levels",
    1600,
    "seen",
    "Level 2 lighting fixed: the cave no longer goes black past the second torch.",
    { kind: "fyi" },
  ),
  sample(140, "game/levels", 50, "unseen", "Merged the level 2 lighting fix into main.", {
    kind: "fyi",
  }),
  sample(141, "game/levels", 35, "unseen", "Level 3 blocked out: playtesting it next.", {
    kind: "fyi",
    files: [
      ["picture", "level-3.jpg"],
      ["picture", "level-3-top.jpg"],
    ],
  }),
  sample(131, "game/ui-polish", 220, "open", "Does the pause menu fade feel right?", {
    thing: "pause-menu-fade",
    choices: ["Yes", "Too slow"],
    files: [["clip-c", "pause-fade.webm"]],
  }),
  sample(136, "game/ui-polish", 90, "superseded", INTRO, {
    thing: "title-intro",
    choices: ["Bars", "Fractal", "Sweep"],
    choiceFiles: true,
    files: [
      ["clip-a", "intro-bars.webm"],
      ["clip-b", "intro-fractal.webm"],
    ],
  }),
  sample(139, "game/icons", 70, "returned", "Is the save icon readable at 16 px?", {
    thing: "save-icon",
    files: [["picture", "save-16.jpg"]],
  }),
  sample(142, "game/ui-polish", 34, "open", INTRO, {
    note: "Plays once when the game starts. It should feel calm, not busy.",
    thing: "title-intro",
    choices: ["Bars", "Fractal", "Sweep"],
    choiceFiles: true,
    files: [
      ["clip-a", "intro-bars.webm", "Bars"],
      ["clip-b", "intro-fractal.webm", "Fractal"],
      ["clip-c", "intro-sweep.webm", "Sweep"],
    ],
  }),
  sample(145, "game/backgrounds", 21, "open", "Is this forest backdrop ready to ship?", {
    note: "Level 2, behind the parallax layers.",
    thing: "forest-backdrop",
    choices: ["Ship it", "Needs another pass"],
    files: [["picture", "forest-backdrop.jpg"]],
  }),
  sample(147, "game/sfx", 12, "open", "Does this chime fit the menu confirm?", {
    thing: "menu-confirm-chime",
    files: [["sound", "confirm-chime.ogg"]],
  }),
  sample(150, "site/landing", 6, "open", "Does the hero look right on a desktop screen?", {
    thing: "landing-hero",
    choices: ["Looks right", "Spacing is off", "Wrong colours"],
    files: [["page", "index.html"]],
  }),
  sample(151, "game/levels", 4, "held", "Pick the lighting for level 3", {
    note: "Both renders use the same camera path.",
    thing: "level-3-lighting",
    choices: ["Warm", "Cold"],
    choiceFiles: true,
    files: [
      ["clip-b", "level3-warm.webm", "Warm"],
      ["clip-c", "level3-cold.webm", "Cold"],
    ],
  }),
  sample(152, "game/icons", 2, "held", "Is the new save icon readable at 16 px?", {
    thing: "save-icon",
    files: [["picture", "save-16-v2.jpg"]],
  }),
  sample(153, "tools/export", 1, "open", "Is this export log what you expected?", {
    thing: "export-log",
    files: [["notes", "export.log"]],
  }),
  past(100, "game/backgrounds", 70, "Does the dusk sky read as evening, not night?", [yes, 18], {
    choices: ["Yes", "Not yet"],
    files: [["picture", "dusk-sky.jpg"]],
  }),
  past(
    101,
    "game/ui-polish",
    95,
    "Is the inventory open animation too slow?",
    [{ kind: "choice", choice: 1, text: "Halve the ease-in." }, 41],
    { choices: ["Ship it", "Not yet"], files: [["clip-a", "inventory-open.webm"]] },
  ),
  past(
    102,
    "site/landing",
    160,
    "Which pricing table layout?",
    [{ kind: "none", text: "Both bury the free plan." }, 75],
    {
      choices: ["A", "B"],
      choiceFiles: true,
      files: [
        ["page", "pricing-a.html"],
        ["page", "pricing-b.html"],
      ],
    },
  ),
  past(
    103,
    "game/sfx",
    200,
    "Does the coin pickup sound too sharp?",
    [{ kind: "text", text: "A little. Take 2 dB off the top end and try again." }, 110],
    { files: [["sound", "coin.ogg"]] },
  ),
  past(104, "tools/export", 300, "Is the new export summary clear?", [yes, 190], {
    choices: ["Clear", "Confusing"],
    files: [["notes", "summary.txt"]],
  }),
  past(
    105,
    "game/levels",
    420,
    "Rate the fog density in level 2",
    [{ kind: "custom", control: "rating/stars", value: 4 }, 260],
    { files: [["clip-b", "level2-fog.webm"]] },
  ),
  past(106, "game/icons", 600, "Is the map icon distinct from the quest icon?", [yes, 380], {
    choices: ["Yes", "Not yet"],
    files: [["picture", "map-icon.jpg"]],
  }),
  past(
    107,
    "site/blog",
    900,
    "Does the header image crop well on phones?",
    [{ kind: "choice", choice: 1 }, 600],
    { choices: ["Looks right", "Crop is off"], files: [["picture", "header.jpg"]] },
  ),
];

function build(spec: Spec, now: number): Ask {
  const at = new Date(now - spec.minutesAgo * 60_000).toISOString();
  const files = (spec.files ?? []).map(([key, name, label], index) => {
    const { mime, kind, ...media } = MEDIA[key];
    const duration = "duration" in media ? media.duration : undefined;
    return {
      index,
      name,
      label,
      blob: index.toString(16).padStart(64, "a"),
      size: 120_000 + index * 4_000,
      mime,
      kind,
      duration,
      price: priceOf(kind, duration),
    };
  });
  const [project, lane] = spec.in.split("/") as [string, string];
  return {
    id: spec.id,
    kind: spec.kind ?? "ask",
    project,
    lane,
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

const asleep = (ask: Ask) => !!ask.snoozedUntil && Date.parse(ask.snoozedUntil) >= Date.now();

/** A new value for one of the empty queue's words, or the one kept when none was given. */
function keptOr(given: string | null | undefined, kept: string | undefined) {
  return given === undefined ? kept : given?.trim() || undefined;
}

/** The picture type its first bytes say, of those the backdrop and the icon take. */
function sniff(head: Uint8Array): string | null {
  const text = new TextDecoder("latin1").decode(head);
  if (head[0] === 0x89 && head[1] === 0x50) return "image/png";
  if (head[0] === 0xff && head[1] === 0xd8) return "image/jpeg";
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "image/webp";
  if (text.startsWith("GIF8")) return "image/gif";
  if (text.slice(4, 8) === "ftyp" && /avi[fs]/.test(text.slice(8, 32))) return "image/avif";
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) return "image/svg+xml";
  return null;
}

/**
 * open: the person's own machine, nothing to sign in to. remote: signed in on
 * a remote Showby, with devices and passkeys. signed-out: at the sign-in
 * screen of a remote Showby.
 */
export type MockMode = "open" | "remote" | "signed-out" | "empty";

type Node = "session" | "passkey" | "token";
/** Where a sample device, passkey, token or plugin came from. */
type Parent = { kind: "person" } | { kind: Node; id: number };

/**
 * Sessions, passkeys and tokens as the sample keeps them: each with its
 * maker, and a session that left or lapsed kept while what it made is live,
 * as the server lists them. `madeBy` and `descendants` are worked out on listing.
 */
type Lineage = { parent: Parent; state: "live" | "left" | "lapsed" | "ended" };
type MockSession = Omit<Session, "madeBy" | "descendants" | "current" | "state"> & Lineage;
type MockPasskey = Omit<Passkey, "madeBy" | "descendants"> & Lineage;
type MockToken = Omit<Token, "madeBy" | "descendants"> & Lineage;
type Row = MockSession | MockPasskey | MockToken;

/** Whether a sample row was made by the session, passkey or token named. */
const madeFrom = (parent: Parent, kind: Node, id: number) =>
  parent.kind === kind && "id" in parent && parent.id === id;

/** A code the sample sign-in screen takes, besides one made on a sample device. */
const MOCK_CODE = "K7MW-3QXP";

const unusableCode = () =>
  new ShowbyError("unauthorized", "That code or link did not work.", {
    hint: "Make a new one on a device that is signed in (showby signin, or Settings → Devices), and use it within 10 minutes.",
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

/** A client over sample data, plus a way to follow its events and to stage a replacement. */
export function createMockClient(now = Date.now(), asked: MockMode = "open") {
  // "empty" is the person's own machine with everything in front answered.
  const mode: Exclude<MockMode, "empty"> = asked === "empty" ? "open" : asked;
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const DAY = 60 * 24;
  const asks = new Map<number, Ask>();
  const media = new Map<string, string>();
  const verdicts: Verdict[] = [];
  const history = new Map<number, { seq: number; at: string; type: string; data?: unknown }[]>();
  const events: ShowbyEvent[] = [];
  const listeners = new Set<(event: ShowbyEvent) => void>();
  let settings: Settings = copy({ ...DEFAULT_SETTINGS, heldLanes: ["game/levels", "game/icons"] });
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
  const installed = (manifest: InstalledPlugin["manifest"], enabled: boolean, days: number) => ({
    manifest,
    enabled,
    files: [],
    installedAt: ago(DAY * days),
  });
  let plugins: InstalledPlugin[] = [
    installed(
      {
        id: "frame-compare",
        name: "Frame compare",
        version: "0.2.0",
        description: "A wipe between two clips, for spotting small differences.",
        controls: [{ id: "wipe", name: "Wipe", kinds: ["clip"] }],
      },
      true,
      3,
    ),
    installed(
      {
        id: "tilemap",
        name: "Tile map",
        version: "0.4.0",
        description: "Shows a level's tile map with its layers.",
        kinds: [{ kind: "tilemap", name: "Tile map", match: { ext: [".tmj"] }, price: 15 }],
      },
      true,
      100,
    ),
    installed(
      {
        id: "gltf",
        name: "glTF viewer",
        version: "1.0.1",
        description: "Shows .glb models you can turn.",
        kinds: [{ kind: "model", name: "3D model", match: { ext: [".glb"] }, price: 20 }],
      },
      false,
      1,
    ),
  ];
  // Who installed or last changed each plugin: the tile map came from the
  // Android phone, so throwing that phone out switches it off.
  const pluginMakers = new Map<string, Parent>([
    ["frame-compare", { kind: "session", id: 3 }],
    ["tilemap", { kind: "session", id: 2 }],
    ["gltf", { kind: "person" }],
  ]);
  const person: Parent = { kind: "person" };
  const tokens: MockToken[] = [
    {
      id: 1,
      name: "orchestrator",
      scopes: ["review", "watch"],
      createdAt: ago(DAY * 2),
      lastUsedAt: ago(10),
      parent: person,
      state: "live",
    },
    {
      id: 2,
      name: "ui agents",
      scopes: ["ask"],
      project: "game",
      lane: "ui-*",
      createdAt: ago(DAY),
      parent: person,
      state: "live",
    },
    {
      id: 3,
      name: "phone shortcuts",
      scopes: ["answer"],
      createdAt: ago(DAY * 110),
      lastUsedAt: ago(DAY * 2),
      parent: { kind: "session", id: 2 },
      state: "live",
    },
  ];
  // Push devices by endpoint: another of the sample person's, and this one
  // once the pretend subscribe flow runs.
  const laptop = { id: 1, label: "Firefox on Linux" };
  const devices = new Map<string, PushDevice>([
    [
      "https://push.example/mock/laptop",
      { ...laptop, scopes: ["answer", "review"], createdAt: ago(DAY * 4), lastSentAt: ago(60) },
    ],
  ]);
  // The notification log, newest first: why each notification went or did not.
  const sent = (minutes: number, ms: number, count?: number, attempt = 1) => ({
    kind: "queue" as PushLogEntry["kind"],
    outcome: "sent" as PushLogEntry["outcome"],
    device: laptop,
    attempt,
    service: "push.example",
    status: 201,
    ms,
    asks: count,
    at: ago(minutes),
  });
  const pushLog: PushLogEntry[] = [
    { kind: "queue", outcome: "nothing", attempt: 1, asks: 1, at: ago(12) },
    { kind: "queue", outcome: "gap", asks: 1, at: ago(14), next: ago(12) },
    { kind: "queue", outcome: "looking", asks: 2, at: ago(41) },
    sent(60, 288, 3, 2),
    { ...sent(61, 1204, 3), outcome: "failed", status: 503, next: ago(60) },
    { ...sent(95, 342, 1), kind: "held" },
    { kind: "queue", outcome: "looking", asks: 1, at: ago(130) },
    sent(60 * 20, 251, 2),
    { kind: "queue", outcome: "gap", asks: 1, at: ago(60 * 20 + 3), next: ago(60 * 20) },
    { ...sent(60 * 26, 410), kind: "test" },
    { kind: "queue", outcome: "off", asks: 1, at: ago(60 * 30) },
    { kind: "queue", outcome: "no_devices", asks: 2, at: ago(60 * 96) },
    // Older days: a sent one and a held-back one, twice a day.
    ...Array.from({ length: 12 }, (_, day) => [
      sent(60 * (100 + day * 24), 230 + day * 7, 1 + (day % 3)),
      { kind: "queue", outcome: "looking", asks: 1, at: ago(60 * (104 + day * 24)) },
    ]).flat(),
  ].map((entry, index, all) => ({ id: all.length - index, ...entry }) as PushLogEntry);
  // Three projects: the game, its web site, and its tools, paused.
  const paused = new Set<string>(["tools"]);
  // Project icons: the game's set by an agent, the site's chosen by the
  // person, the tools' none. Uploaded pictures are kept as object addresses.
  const projectIcons = new Map<
    string,
    { url: string; setBy: "person" | "agent"; at: string } | null
  >([
    ["game", { url: "/mock/icon-game.svg", setBy: "agent", at: ago(DAY * 3) }],
    ["site", { url: "/mock/icon-site.svg", setBy: "person", at: ago(DAY) }],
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
  const ALL: Session["scopes"] = ["review", "answer", "watch", "admin"];
  const PAIRED: Session["scopes"] = ["review", "answer", "watch"];
  const byLaptop: Parent = { kind: "session", id: 1 };
  const byToken1: Parent = { kind: "token", id: 1 };
  let signedIn = mode === "remote";
  let current = 3;
  const newSession = (
    id: number,
    label: string,
    via: Session["via"],
    createdAt: string,
    lastUsedAt: string,
    parent: Parent,
    state: MockSession["state"],
    scopes = ALL,
  ): MockSession => ({ id, label, scopes, via, createdAt, lastUsedAt, parent, state });
  const sessions: MockSession[] = [
    newSession(1, "Firefox on Linux", "token", ago(DAY * 6), ago(DAY * 2), person, "left"),
    newSession(2, "Chrome on Android", "pairing", ago(DAY * 130), ago(DAY * 95), person, "lapsed"),
    newSession(3, "Chrome on Mac", "token", ago(60 * 26), ago(0), person, "live"),
    newSession(4, "Safari on iPhone", "pairing", ago(DAY * 3), ago(12), byLaptop, "live", PAIRED),
    {
      ...newSession(5, "Review laptop", "token", ago(DAY * 2), ago(60 * 5), byToken1, "live", [
        "review",
      ]),
      project: "game",
    },
  ];
  const passkeys: MockPasskey[] = [
    {
      id: 1,
      label: "Chrome on Mac",
      scopes: ALL,
      createdAt: ago(60 * 25),
      lastUsedAt: ago(DAY),
      parent: { kind: "session", id: 3 },
      state: "live",
    },
    {
      id: 2,
      label: "Chrome on Android",
      scopes: ALL,
      createdAt: ago(DAY * 120),
      parent: { kind: "session", id: 2 },
      state: "live",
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

  /** The sessions, passkeys and tokens `kind` `id` made that have not ended. */
  function children(kind: Node, id: number): [Node, Row][] {
    const all: [Node, Row][] = [
      ...sessions.map((row): [Node, Row] => ["session", row]),
      ...passkeys.map((row): [Node, Row] => ["passkey", row]),
      ...tokens.map((row): [Node, Row] => ["token", row]),
    ];
    return all.filter(([, row]) => row.state !== "ended" && madeFrom(row.parent, kind, id));
  }

  /** Live sessions, passkeys and tokens under one, however deep, through ones that left. */
  function descendants(kind: Node, id: number): number {
    return children(kind, id).reduce(
      (n, [each, row]) => n + (row.state === "live" ? 1 : 0) + descendants(each, row.id),
      0,
    );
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
      for (const [each, row] of children(kind, id)) {
        count += row.state === "live" ? 1 : 0;
        row.state = "ended";
        if (each === "passkey") credentials.delete(row.id);
        count += under(each, row.id);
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
    const { kind, id } = parent;
    if (kind === "token") return { kind, id, label: tokens.find((t) => t.id === id)?.name };
    if (kind === "passkey") {
      const passkey = passkeys.find((each) => each.id === id && each.state !== "ended");
      return { kind, id, label: passkey?.label };
    }
    const session = sessions.find((each) => each.id === id);
    return {
      kind,
      id,
      label: session?.label,
      ...(session && session.state !== "ended" ? { state: session.state } : {}),
    };
  }

  /** A row as the server lists it, with its maker and what hangs from it. */
  function lineage<T extends Row>(kind: Node, row: T) {
    const { parent, state: _state, ...rest } = row;
    return { ...copy(rest), madeBy: madeByOf(parent), descendants: descendants(kind, row.id) };
  }

  function listed(session: MockSession): Session {
    return {
      ...lineage("session", session),
      state: session.state === "ended" ? "left" : session.state,
      current: signedIn && session.id === current,
    };
  }

  const listedToken = (token: MockToken): Token => lineage("token", token);
  const listedPasskey = (passkey: MockPasskey): Passkey => lineage("passkey", passkey);

  function listedPlugin(plugin: InstalledPlugin): InstalledPlugin {
    const maker = pluginMakers.get(plugin.manifest.id);
    return { ...copy(plugin), ...(maker ? { madeBy: madeByOf(maker) } : {}) };
  }

  /** Who is asking, as a maker: this device when signed in, else the person token. */
  function caller(): Parent {
    return mode === "remote" && signedIn ? { kind: "session", id: current } : person;
  }

  function add(spec: Spec) {
    const ask = build(spec, now);
    asks.set(ask.id, ask);
    spec.files?.forEach(([key], index) => media.set(`${ask.id}/${index}`, MEDIA[key].url));
    history.set(ask.id, [{ seq: ++seq, at: ask.createdAt, type: "ask.created" }]);
    return ask;
  }

  for (const spec of SPECS) {
    const ask = add(spec);
    if (spec.answered) answerAsk(ask, spec.answered[0], ago(spec.answered[1]));
  }
  link(136, 142);
  asks.get(139)!.returnReason = "The icon is blurred at 16 px; export it at 1x.";
  link(139, 152);
  if (asked === "empty") {
    let minutes = 3;
    for (const ask of asks.values()) {
      if (ask.state === "held") ask.state = "returned";
      if (ask.state !== "open") continue;
      const answer: Verdict["answer"] =
        ask.choices.length > 0
          ? { kind: "choice", choice: 0 }
          : { kind: "text", text: "Looks right to me." };
      answerAsk(ask, answer, ago(minutes));
      minutes += 4;
    }
  }

  // The empty queue: a backdrop for the dark scheme, none for the light one.
  let emptyPage: EmptyPage = {
    dark: {
      url: "/mock/backdrop.png",
      mime: "image/png",
      size: 3511,
      ...BACKDROP_DEFAULTS,
      at: ago(DAY),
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

  /** Answer an ask: now, announced, or quietly at `at` for the sample's past. */
  function answerAsk(ask: Ask, answer: Verdict["answer"], at?: string) {
    const verdict: Verdict = {
      id: verdicts.length + 1,
      askId: ask.id,
      at: at ?? new Date().toISOString(),
      answer,
    };
    verdicts.push(verdict);
    ask.state = "answered";
    ask.place = undefined;
    ask.verdict = verdict;
    if (!at) emit("ask.answered", ask, { verdict });
  }

  function get(id: number): Ask {
    const ask = asks.get(id);
    if (!ask) throw new ShowbyError("not_found", `There is no ask ${id}.`);
    return ask;
  }

  function held(id: number): Ask {
    const ask = get(id);
    if (ask.state !== "held") throw new ShowbyError("conflict", `Ask ${id} is not held.`);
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
      const icon = projectIcons.get(name);
      return {
        name,
        paused: paused.has(name),
        focused: focus === name,
        open: mine.filter((ask) => ask.state === "open").length,
        inWindow: view.window.filter((ask) => ask.project === name).length,
        held: mine.filter((ask) => ask.state === "held").length,
        createdAt: times[0]!,
        lastAskAt: times.at(-1),
        ...(icon
          ? { icon: { ...icon } }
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
    const { id, label, scopes } = sessions.find((each) => each.id === current)!;
    return {
      scopes,
      host: "cloudflare",
      open: false,
      version: "0.0.0-demo",
      session: { id, label },
    };
  }

  /** A new session for this browser, made from `parent`. */
  function signInAs(
    via: Session["via"],
    label: string | undefined,
    parent: Parent,
    scopes: Session["scopes"] = ALL,
  ) {
    const at = new Date().toISOString();
    current = Math.max(0, ...sessions.map((each) => each.id)) + 1;
    sessions.push(
      newSession(current, label ?? "Chrome on Android", via, at, at, parent, "live", scopes),
    );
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

  /** An uploaded picture's bytes, and its type when it is one of `takes`. */
  async function picture(blob: string, what: string, takes: readonly string[], hint?: string) {
    const bytes = blobs.get(blob);
    if (!bytes) {
      throw new ShowbyError("missing_blob", `The ${what}'s bytes were never uploaded.`, { hint });
    }
    const type = sniff(new Uint8Array(await bytes.slice(0, 512).arrayBuffer()));
    return { bytes, type: type && takes.includes(type) ? type : null };
  }

  const client: ShowbyClient = {
    async me() {
      return meNow();
    },
    async ask(input) {
      const id = nextId++;
      const fyi = input.kind === "fyi";
      const at = new Date().toISOString();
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
        createdAt: at,
        queuedAt: at,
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
      const awake = open.filter((ask) => !asleep(ask));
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
        else ask.place = asleep(ask) ? "snoozed" : "queued";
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
      const ask = held(id);
      ask.state = "open";
      ask.place = "window";
      if (question) ask.question = question;
      ask.queuedAt = new Date().toISOString();
      emit("ask.released", ask, question ? { question } : undefined);
      return copy(ask);
    },
    async return({ id, reason }) {
      const ask = held(id);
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
      return { asks: copy(page), next: all.length > limit ? page.at(-1)!.id : undefined };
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
        const { bytes, type } = await picture(blob, "picture", BACKDROP_TYPES);
        if (!type || bytes.size > BACKDROP_MAX_BYTES) {
          const what = !type
            ? "That file is not a picture Showby takes as a backdrop."
            : `That file is ${(bytes.size / 1024 / 1024).toFixed(1)} MB.`;
          throw new ShowbyError("invalid", `${what} ${BACKDROP_LIMITS}`, {
            hint: "Export it as a PNG, JPEG or WebP, smaller if it is too large, and try again.",
          });
        }
        const backdrop = {
          url: URL.createObjectURL(new Blob([bytes], { type })),
          mime: type,
          size: bytes.size,
          ...BACKDROP_DEFAULTS,
          ...changes,
          at,
        };
        if (scheme === "light") emptyPage = { ...emptyPage, light: backdrop };
        else {
          emptyPage = { ...emptyPage, dark: backdrop };
          if (scheme === "both") emptyPage.light = undefined;
        }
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
      const { bytes, type } = await picture(
        blob,
        "icon",
        ["image/png", "image/jpeg", "image/webp", "image/svg+xml"],
        "Upload the file first (PUT /api/blobs/<sha256>), or run: showby project icon <file>",
      );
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
      const made = {
        ...installed(input.manifest, false, 0),
        installedAt: new Date().toISOString(),
      };
      plugins = [...plugins.filter((p) => p.manifest.id !== input.manifest.id), made];
      pluginMakers.set(made.manifest.id, caller());
      emit("plugin.changed");
      return listedPlugin(made);
    },
    async setPluginEnabled({ id, enabled }) {
      const found = plugins.find((p) => p.manifest.id === id);
      if (!found) throw new ShowbyError("not_found", `There is no plugin ${id}.`);
      found.enabled = enabled;
      pluginMakers.set(id, caller());
      emit("plugin.changed");
      return listedPlugin(found);
    },
    async deletePlugin({ id }) {
      const before = plugins.length;
      plugins = plugins.filter((p) => p.manifest.id !== id);
      emit("plugin.changed");
      return { deleted: plugins.length < before };
    },
    async listTokens() {
      return { tokens: tokens.filter((token) => token.state !== "ended").map(listedToken) };
    },
    async createToken(input) {
      const scopes = meNow().scopes;
      const missing = input.scopes.filter((scope) => !scopes.includes(scope));
      if (missing.length > 0) {
        throw new ShowbyError(
          "forbidden",
          `A token can only get scopes you hold, and you do not hold ${missing.join(", ")}.`,
          { hint: `Ask for some of: ${scopes.join(", ")}.` },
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
        state: "live",
      };
      tokens.push(token);
      return {
        token: listedToken(token),
        secret: `sby_demo${Math.random().toString(36).slice(2, 14)}`,
      };
    },
    async revokeToken({ id }) {
      const token = tokens.find((each) => each.id === id && each.state !== "ended");
      if (!token) return { revoked: false, ended: 0, pluginsOff: 0 };
      token.state = "ended";
      return { revoked: true, ...throwOut("token", id) };
    },
    async pushKey() {
      return { publicKey: `B${"Mock".repeat(21)}Mo` };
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
      return signInAs("token", label, person);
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
      let used: typeof pairing = null;
      if ("secret" in request) {
        if (!pairing || request.secret !== pairing.secret) throw unusableCode();
        used = pairing;
      } else {
        const code = normalizeCode(request.code);
        if (pairing && normalizeCode(pairing.code) === code && pairing.expiresAt > Date.now()) {
          used = pairing;
        } else if (code !== normalizeCode(MOCK_CODE)) throw unusableCode();
      }
      if (used) pairing = null;
      // The name the maker chose wins over the one this device guesses.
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
      const passkey =
        found && passkeys.find((each) => each.id === found[0] && each.state === "live");
      if (!passkey) {
        throw new ShowbyError("unauthorized", "That passkey did not sign you in.", {
          hint: "Try again, or sign in with a code from a device that is already signed in.",
        });
      }
      passkey.lastUsedAt = new Date().toISOString();
      return signInAs("passkey", assertion.label, { kind: "passkey", id: passkey.id });
    },
    async listSessions() {
      needSignedIn();
      const shown = sessions.filter(
        (each) =>
          each.state === "live" || (each.state !== "ended" && descendants("session", each.id) > 0),
      );
      return { sessions: shown.map(listed) };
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
      const mine = sessions.find((each) => each.id === current)!.scopes;
      const scopes = input?.scopes ?? mine.filter((scope) => scope !== "ask" && scope !== "admin");
      const made = {
        code: randomCode(),
        secret: randomId(24),
        expiresAt: Date.now() + PAIRING_MINUTES * 60_000,
        label: input?.label,
        scopes,
      };
      pairing = made;
      const maker: Parent = { kind: "session", id: current };
      // A phone opens the link a few seconds later, as one would.
      pairingTimer = setTimeout(() => {
        if (pairing !== made) return;
        pairing = null;
        const label = input?.label ?? "Chrome on Pixel";
        const id = Math.max(0, ...sessions.map((each) => each.id)) + 1;
        const at = new Date().toISOString();
        sessions.push(newSession(id, label, "pairing", at, at, maker, "live", scopes));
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
        pubKeyCredParams: [-8, -7, -257].map((alg) => ({ type: "public-key", alg })),
        timeout: 300_000,
        attestation: "none",
        authenticatorSelection: {
          residentKey: "required",
          requireResidentKey: true,
          userVerification: "required",
        },
        excludeCredentials: [...credentials.values()].map((id) => ({ type: "public-key", id })),
      };
    },
    async passkeyRegister(input) {
      needSignedIn();
      const mine = sessions.find((each) => each.id === current)!;
      const passkey: MockPasskey = {
        id: Math.max(0, ...passkeys.map((each) => each.id)) + 1,
        label: input.label ?? mine.label,
        scopes: mine.scopes,
        createdAt: new Date().toISOString(),
        parent: { kind: "session", id: current },
        state: "live",
      };
      passkeys.push(passkey);
      credentials.set(passkey.id, input.credentialId);
      return listedPasskey(passkey);
    },
    async listPasskeys() {
      needSignedIn();
      return { passkeys: passkeys.filter((each) => each.state !== "ended").map(listedPasskey) };
    },
    async removePasskey({ id }) {
      needSignedIn();
      const passkey = passkeys.find((each) => each.id === id && each.state !== "ended");
      if (!passkey) return { removed: false, ended: 0, pluginsOff: 0 };
      passkey.state = "ended";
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
      const empty = new Uint8Array(37).buffer;
      return {
        rawId: new TextEncoder().encode(`mock-passkey-${randomId(4)}`).buffer,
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
      if (!latest) {
        throw new DOMException(
          "The operation either timed out or was not allowed.",
          "NotAllowedError",
        );
      }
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
    /** Replace an unanswered ask with a new one about the same thing, as an agent would. */
    supersede(id: number) {
      const old = get(id);
      const at = new Date().toISOString();
      const ask: Ask = {
        ...copy(old),
        id: nextId++,
        replaces: old.id,
        createdAt: at,
        queuedAt: at,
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
