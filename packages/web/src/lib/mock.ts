// A ShowbyClient over sample data held in memory, for demos, screenshots and
// tests. The page uses it when the address has `?mock`. Its media lives in
// /mock/ beside the page.
import {
  DEFAULT_PROJECT,
  DEFAULT_SETTINGS,
  ShowbyError,
  type Ask,
  type AskDetail,
  type AskState,
  type InstalledPlugin,
  type Input,
  type ProjectSummary,
  type PushDevice,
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
    price: files.reduce((sum, file) => sum + file.price, 0),
    createdAt: at,
    queuedAt: at,
  };
}

/** A client over sample data, plus a way to follow its events and to stage R7. */
export function createMockClient(now = Date.now()) {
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
  let tokens: Token[] = [
    {
      id: 1,
      name: "orchestrator",
      scopes: ["review", "watch"],
      createdAt: new Date(now - 86_400_000 * 2).toISOString(),
      lastUsedAt: new Date(now - 600_000).toISOString(),
    },
    {
      id: 2,
      name: "ui agents",
      scopes: ["ask"],
      project: "game",
      lane: "ui-*",
      createdAt: new Date(now - 86_400_000).toISOString(),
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
  // Three projects: the game, its web site, and its tools, paused.
  const paused = new Set<string>(["tools"]);
  let focus: string | null = null;
  let nextId = 160;
  let seq = 0;

  for (const spec of SPECS) {
    const ask = build(spec, now);
    asks.set(ask.id, ask);
    spec.files.forEach((file, index) => media.set(`${ask.id}/${index}`, MEDIA[file.media]!.url));
    history.set(ask.id, [{ seq: ++seq, at: ask.createdAt, type: "ask.created" }]);
  }
  link(136, 142);
  asks.get(139)!.returnReason = "The icon is blurred at 16 px; export it at 1x.";
  link(139, 152);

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
      };
    });
  }

  const client: ShowbyClient = {
    async me() {
      return {
        scopes: ["ask", "review", "answer", "watch", "admin"],
        host: "local",
        open: true,
        version: "0.0.0-demo",
      };
    },
    async ask(input: Input<"ask">) {
      const id = nextId++;
      const ask: Ask = {
        id,
        project: input.project ?? DEFAULT_PROJECT,
        lane: input.lane,
        question: input.question,
        note: input.note,
        thing: input.thing,
        choices: input.choices ?? [],
        files: [],
        state: "open",
        place: "window",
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
        focus,
      };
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
      return { plugins: copy(plugins) };
    },
    async putPlugin(input) {
      const plugin: InstalledPlugin = {
        manifest: input.manifest,
        enabled: false,
        files: [],
        installedAt: new Date().toISOString(),
      };
      plugins = [...plugins.filter((p) => p.manifest.id !== input.manifest.id), plugin];
      emit("plugin.changed");
      return copy(plugin);
    },
    async setPluginEnabled({ id, enabled }) {
      const plugin = plugins.find((p) => p.manifest.id === id);
      if (!plugin) throw new ShowbyError("not_found", `There is no plugin ${id}.`);
      plugin.enabled = enabled;
      emit("plugin.changed");
      return copy(plugin);
    },
    async deletePlugin({ id }) {
      const before = plugins.length;
      plugins = plugins.filter((p) => p.manifest.id !== id);
      emit("plugin.changed");
      return { deleted: plugins.length < before };
    },
    async listTokens() {
      return { tokens: copy(tokens) };
    },
    async createToken(input) {
      const token: Token = {
        id: tokens.length + 1,
        name: input.name,
        scopes: input.scopes,
        project: input.project || undefined,
        lane: input.lane || undefined,
        createdAt: new Date().toISOString(),
      };
      tokens = [...tokens, token];
      return { token: copy(token), secret: `sby_demo${Math.random().toString(36).slice(2, 14)}` };
    },
    async revokeToken({ id }) {
      const before = tokens.length;
      tokens = tokens.filter((token) => token.id !== id);
      return { revoked: tokens.length < before };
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
    async hasBlob() {
      return true;
    },
    async putBlob(sha256) {
      return { sha256, size: 0 };
    },
    fileUrl: (askId, index) => media.get(`${askId}/${index}`) ?? "/mock/missing",
    pluginUrl: (pluginId, path) => `/plugins/${pluginId}/${path}`,
    async signIn() {
      return client.me();
    },
    async signOut() {},
  };

  return {
    client,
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
