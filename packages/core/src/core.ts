// The rules. Every operation checks the actor's scope, parses its input, and
// runs in one transaction against the Sql port. Refusals are ShowbyErrors.
import {
  DEFAULT_SETTINGS,
  NOT_NOW_MAX_MINUTES,
  OPERATIONS,
  type OperationScope,
  permits,
  scopesOf,
  Settings as SettingsSchema,
  ShowbyError,
  TOKEN_PREFIX,
  type Actor,
  FYI_MAX_CHARS,
  FYI_MAX_FILES,
  type Ask,
  type AskKind,
  type AskState,
  type BlobRecord,
  type Choice,
  type InstalledPlugin,
  type Letter,
  type OperationName,
  type Input,
  type Output,
  type PluginFile,
  type PluginManifest,
  type ProjectSummary,
  type PushDevice,
  type PushLogEntry,
  type Scope,
  type Settings,
  type ShowbyEvent,
  type EventType,
  type TakeFile,
  type Theme,
  type Token,
  type Verdict,
  type VerdictInput,
  themeProblems,
  BUILTIN_THEMES as BUILTIN_THEME_LIST,
} from "@showby/protocol";
import type { CoreDeps, CoreOperationName, PushTarget, Sql, SqlValue } from "./ports.ts";
import { createDevices, parentOf } from "./devices.ts";
import { createIcons } from "./icons.ts";
import { createBackdrops, lastAnsweredIds } from "./backdrops.ts";
import { describeFile, pluginKinds, priceOf } from "./pricing.ts";
import { migrate } from "./schema.ts";
import { sha256Hex } from "./sha256.ts";
import { base64url, matchesPattern, parse, present } from "./util.ts";
import { computeWindow, type OpenAsk, type Visibility, type WindowView } from "./window.ts";
import { mimeFromName } from "./probe/index.ts";

type Parsed<K extends OperationName> = ReturnType<(typeof OPERATIONS)[K]["input"]["parse"]>;
/**
 * The rules. One synchronous method per operation; each checks the actor's
 * scope, runs in a transaction, and throws ShowbyError to refuse. `inbox`
 * and `events` return at once here: the server does the waiting.
 */
export type Core = ReturnType<typeof createCore>;
type Operations = {
  [K in CoreOperationName]: (actor: Actor, input: Input<K>) => Output<K>;
};
type Handlers = {
  [K in CoreOperationName]: (actor: Actor, input: Parsed<K>, now: string) => Output<K>;
};

interface AskRow {
  id: number;
  kind: AskKind;
  project: string;
  lane: string;
  question: string;
  note: string | null;
  thing: string | null;
  choices: string;
  state: AskState;
  price: number;
  created_at: string;
  queued_at: string;
  snoozed_until: string | null;
  replaces: number | null;
  replaced_by: number | null;
  return_reason: string | null;
  verdict_id: number | null;
}

interface FileRow {
  ask_id: number;
  idx: number;
  name: string;
  label: string | null;
  blob: string;
  size: number;
  mime: string;
  kind: string;
  duration: number | null;
  price: number;
}

interface VerdictRow {
  id: number;
  ask_id: number;
  at: string;
  answer: string;
}

interface LetterRow {
  id: number;
  project: string;
  lane: string;
  ask_id: number;
  kind: "verdict" | "return";
  verdict_id: number | null;
  choice_label: string | null;
  reason: string | null;
  at: string;
}

interface EventRow {
  seq: number;
  at: string;
  type: EventType;
  ask_id: number | null;
  project: string | null;
  lane: string | null;
  data: string | null;
}

interface TokenRow {
  id: number;
  name: string;
  scopes: string;
  project: string | null;
  lane: string | null;
  parent: string;
  created_at: string;
  last_used_at: string | null;
}

interface PushRow {
  made_by: string | null;
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  scopes: string;
  created_at: string;
  last_sent_at: string | null;
  failed_at: string | null;
}

/** How many lines of the notification log are kept. */
export const PUSH_LOG_KEEP = 200;

interface PushLogRow {
  id: number;
  at: string;
  kind: PushLogEntry["kind"];
  outcome: PushLogEntry["outcome"];
  device_id: number | null;
  device_label: string | null;
  attempt: number | null;
  service: string | null;
  status: number | null;
  error: string | null;
  ms: number | null;
  asks: number | null;
  next: string | null;
  viewer: string | null;
}

function toPushLogEntry(row: PushLogRow): PushLogEntry {
  const { id, at, kind, outcome, device_id, device_label, ...rest } = row;
  const device = device_id === null ? null : { id: device_id, label: device_label ?? "" };
  return present({ id, at, kind, outcome, device, ...rest });
}

/** The scopes a push device can be told about. */
const PUSH_SCOPES = ["answer", "review"] as const;

interface PluginRow {
  id: string;
  manifest: string;
  enabled: number;
  installed_at: string;
  made_by: string | null;
}

const UNANSWERED = "state IN ('held', 'open')";
/** Where the server keeps its VAPID key pair, as JSON with a `publicKey`. */
export const VAPID_KEY = "push.vapid";
/** The page draws these itself; they cannot be stored or replaced. */
const BUILTIN_THEMES: string[] = BUILTIN_THEME_LIST.map((theme) => theme.id);

function opt<T>(value: T | null): T | undefined {
  return value === null ? undefined : value;
}

/** `iso` plus a "not now", held between a minute and a year whatever is asked. */
function addMinutes(iso: string, minutes: number): string {
  const bounded = Number.isFinite(minutes)
    ? Math.min(Math.max(minutes, 1), NOT_NOW_MAX_MINUTES)
    : NOT_NOW_MAX_MINUTES;
  return new Date(Date.parse(iso) + bounded * 60_000).toISOString();
}

function requireScope(actor: Actor, scope: OperationScope, name: string) {
  if (permits(scope, actor.scopes)) return;
  const needed = scopesOf(scope);
  const named = needed.map((each) => `"${each}"`).join(" or ");
  throw new ShowbyError(
    "forbidden",
    `This token may not call ${name}: that needs the ${named} scope.`,
    {
      hint: `Use a token with the ${named} scope, or make one with: showby token new NAME --scope ${needed[0]}`,
    },
  );
}

/**
 * A push endpoint is an https address on a public name. The server sends to
 * it, so an address on this machine or a bare IP is refused.
 */
function checkEndpoint(endpoint: string) {
  let url: URL | undefined;
  try {
    url = new URL(endpoint);
  } catch {
    url = undefined;
  }
  const host = url?.hostname.toLowerCase() ?? "";
  const local =
    host === "" ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.startsWith("[") ||
    /^[0-9.]+$/.test(host) ||
    !host.includes(".");
  if (!url || url.protocol !== "https:" || local || url.username || url.password) {
    throw new ShowbyError(
      "invalid",
      "A push endpoint must be an https address on a public name, as a browser's push service gives.",
      { hint: "Send the subscription exactly as PushSubscription.toJSON() returns it." },
    );
  }
}

function toPushDevice(row: PushRow): PushDevice {
  return present({
    id: row.id,
    label: row.label,
    scopes: JSON.parse(row.scopes) as Scope[],
    createdAt: row.created_at,
    lastSentAt: row.last_sent_at,
    failed: row.failed_at === null ? null : true,
  });
}

function toPushTarget(row: PushRow): PushTarget {
  return {
    id: row.id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    label: row.label,
    scopes: (JSON.parse(row.scopes) as Scope[]).filter(
      (scope): scope is "answer" | "review" => scope === "answer" || scope === "review",
    ),
  };
}

interface LanePlace {
  project: string;
  lane: string;
}

/** The project and lane of a row, for an event. */
function whereOf(row: LanePlace): LanePlace {
  return { project: row.project, lane: row.lane };
}

/** Whether a token restricted to a project or lane pattern can see this lane. */
function canSeeLane(actor: Actor, where: LanePlace): boolean {
  return (
    (actor.project === undefined || matchesPattern(actor.project, where.project)) &&
    (actor.lane === undefined || matchesPattern(actor.lane, where.lane))
  );
}

function requireLane(actor: Actor, where: LanePlace) {
  if (canSeeLane(actor, where)) return;
  const allowed = [
    actor.project === undefined ? undefined : `projects matching "${actor.project}"`,
    actor.lane === undefined ? undefined : `lanes matching "${actor.lane}"`,
  ]
    .filter(Boolean)
    .join(" and ");
  throw new ShowbyError(
    "forbidden",
    `This token may only use ${allowed}, and "${where.project}/${where.lane}" does not match.`,
    {
      hint: "Ask with a project and lane that match the token's patterns (--project and --lane), or use a token made for this one.",
    },
  );
}

function mergeSettings(base: Settings, change: Partial<Settings>): Settings {
  return {
    ...base,
    ...change,
    price: { ...base.price, ...change.price },
    theme: { ...base.theme, ...change.theme },
    notify: { ...base.notify, ...change.notify },
  };
}

function toVerdict(row: VerdictRow): Verdict {
  return {
    id: row.id,
    askId: row.ask_id,
    at: row.at,
    answer: JSON.parse(row.answer) as VerdictInput,
  };
}

function toFile(row: FileRow): TakeFile {
  const { idx, name, label, blob, size, mime, kind, duration, price } = row;
  return present({ index: idx, name, blob, size, mime, kind, price, label, duration });
}

function toEvent(row: EventRow): ShowbyEvent {
  const { seq, at, type, project, lane } = row;
  const data = row.data === null ? null : JSON.parse(row.data);
  return present({ seq, at, type, askId: row.ask_id, project, lane, data });
}

function toToken(row: TokenRow): Token {
  const { id, name, project, lane } = row;
  const scopes = JSON.parse(row.scopes) as Scope[];
  return present({
    id,
    name,
    scopes,
    createdAt: row.created_at,
    project,
    lane,
    lastUsedAt: row.last_used_at,
  });
}

function refuseUnlessOpen(row: AskRow, doing: string) {
  if (row.state === "open") return;
  if (row.kind === "fyi") {
    throw new ShowbyError(
      "conflict",
      `Ask ${row.id} is an fyi, so it cannot be ${doing}: the person only looks at it.`,
    );
  }
  if (row.state === "superseded") {
    throw new ShowbyError(
      "superseded",
      `Ask ${row.id} was replaced by ask ${row.replaced_by}, so it cannot be ${doing}.`,
      {
        hint: `Look at ask ${row.replaced_by} instead.`,
        replacedBy: opt(row.replaced_by),
      },
    );
  }
  const why =
    row.state === "held"
      ? "it is held for a second look and has not been released"
      : `it is ${row.state}`;
  throw new ShowbyError("conflict", `Ask ${row.id} cannot be ${doing}: ${why}.`);
}

function noSuchAsk(id: number): ShowbyError {
  return new ShowbyError("not_found", `There is no ask ${id}.`, {
    hint: "Check the id with: showby status",
  });
}

function validatePluginPath(path: string) {
  const parts = path.split("/");
  if (
    path.startsWith("/") ||
    path.includes("\\") ||
    parts.some((p) => p === "" || p === "." || p === "..")
  ) {
    throw new ShowbyError(
      "invalid",
      `The plugin file path "${path}" is not allowed. Use a relative path with forward slashes and no "..".`,
    );
  }
}

export function createCore(deps: CoreDeps) {
  const sql: Sql = deps.sql;
  const random = deps.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const iso = () => deps.now().toISOString();
  const get = <T>(query: string, ...params: SqlValue[]) => sql.all<T>(query, ...params)[0];

  function emit(
    type: EventType,
    at: string,
    extra: { askId?: number; project?: string; lane?: string; data?: unknown } = {},
  ) {
    sql.run(
      "INSERT INTO events (at, type, ask_id, project, lane, data) VALUES (?, ?, ?, ?, ?, ?)",
      at,
      type,
      extra.askId ?? null,
      extra.project ?? null,
      extra.lane ?? null,
      extra.data === undefined ? null : JSON.stringify(extra.data),
    );
  }

  const devices = createDevices({ sql, now: deps.now, random, emit });

  function describedToken(row: TokenRow): Token {
    return {
      ...toToken(row),
      madeBy: devices.madeBy(row.parent),
      descendants: devices.descendants(`token:${row.id}`),
    };
  }

  function loadSettings(): Settings {
    const row = get<{ value: string }>("SELECT value FROM settings WHERE id = 1");
    const stored = row ? (JSON.parse(row.value) as Partial<Settings>) : {};
    return mergeSettings(DEFAULT_SETTINGS, stored);
  }

  function getPrivate(key: string): string | null {
    return get<{ value: string }>("SELECT value FROM private WHERE key = ?", key)?.value ?? null;
  }

  function pushRow(endpoint: string): PushRow | undefined {
    return get<PushRow>("SELECT * FROM push_devices WHERE endpoint = ?", endpoint);
  }

  function pluginRows(onlyEnabled: boolean): PluginRow[] {
    return sql.all<PluginRow>(
      `SELECT * FROM plugins ${onlyEnabled ? "WHERE enabled = 1" : ""} ORDER BY id`,
    );
  }

  function enabledManifests(): PluginManifest[] {
    return pluginRows(true).map((row) => JSON.parse(row.manifest) as PluginManifest);
  }

  function getBlob(sha256: string): BlobRecord | null {
    const row = get<{ sha256: string; size: number; mime: string | null; duration: number | null }>(
      "SELECT * FROM blobs WHERE sha256 = ?",
      sha256,
    );
    return row ? present(row) : null;
  }

  const icons = createIcons({ sql, emit, getBlob });
  const backdrops = createBackdrops({ sql, emit, getBlob });

  function askRow(id: number): AskRow {
    const row = get<AskRow>("SELECT * FROM asks WHERE id = ?", id);
    if (!row) throw noSuchAsk(id);
    return row;
  }

  function countState(state: AskState): number {
    return sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM asks WHERE state = ?", state)[0]!.n;
  }

  function heldRow(id: number, doing: string): AskRow {
    const row = askRow(id);
    if (row.state === "held") return row;
    throw new ShowbyError(
      "conflict",
      `Ask ${row.id} cannot be ${doing}: it is ${row.state}, not held.`,
      {
        replacedBy: opt(row.replaced_by),
      },
    );
  }

  function verdictById(id: number | null): Verdict | undefined {
    if (id === null) return undefined;
    const row = get<VerdictRow>("SELECT * FROM verdicts WHERE id = ?", id);
    return row ? toVerdict(row) : undefined;
  }

  function openAsks() {
    return sql.all<OpenAsk>(
      "SELECT id, project, lane, price, queued_at AS queuedAt, snoozed_until AS snoozedUntil FROM asks WHERE state = 'open'",
    );
  }

  function focusNow(): string | null {
    return get<{ project: string }>("SELECT project FROM focus WHERE id = 1")?.project ?? null;
  }

  function visibility(): Visibility {
    const paused = sql.all<{ name: string }>("SELECT name FROM projects WHERE paused = 1");
    return { paused: new Set(paused.map((r) => r.name)), focus: focusNow() };
  }

  function windowNow(now: string): WindowView {
    return computeWindow(openAsks(), loadSettings(), now, visibility());
  }

  interface ProjectRow {
    name: string;
    paused: number;
    created_at: string;
  }

  function projectRow(name: string): ProjectRow {
    const row = get<ProjectRow>("SELECT * FROM projects WHERE name = ?", name);
    if (!row) {
      throw new ShowbyError(
        "not_found",
        `There is no project "${name}". A project exists from its first ask.`,
        {
          hint: "See the projects with: showby projects",
        },
      );
    }
    return row;
  }

  function summarize(rows: ProjectRow[], now: string): ProjectSummary[] {
    const view = windowNow(now);
    const focus = focusNow();
    const counts = new Map(
      sql
        .all<{ project: string; open: number; held: number; last: string | null }>(
          `SELECT project, SUM(state = 'open') AS open, SUM(state = 'held') AS held, MAX(created_at) AS last
           FROM asks GROUP BY project`,
        )
        .map((r) => [r.project, r]),
    );
    const iconFields = icons.fieldsByProject();
    const inWindow = new Map<string, number>();
    for (const ask of openAsks()) {
      if (view.places.get(ask.id) === "window") {
        inWindow.set(ask.project, (inWindow.get(ask.project) ?? 0) + 1);
      }
    }
    return rows.map((row) => {
      const c = counts.get(row.name);
      const summary: ProjectSummary = present({
        name: row.name,
        paused: row.paused === 1,
        focused: focus === row.name,
        open: c?.open ?? 0,
        inWindow: inWindow.get(row.name) ?? 0,
        held: c?.held ?? 0,
        createdAt: row.created_at,
        lastAskAt: c?.last || null,
      });
      return { ...summary, ...iconFields.get(row.name) };
    });
  }

  function toAsk(row: AskRow, view: WindowView): Ask {
    const files = sql
      .all<FileRow>("SELECT * FROM ask_files WHERE ask_id = ? ORDER BY idx", row.id)
      .map(toFile);
    const { id, kind, project, lane, question, state, price, note, thing, replaces } = row;
    return present({
      id,
      kind,
      project,
      lane,
      question,
      choices: JSON.parse(row.choices) as Choice[],
      files,
      state,
      price,
      createdAt: row.created_at,
      queuedAt: row.queued_at,
      note,
      thing,
      place: state === "open" ? (view.places.get(id) ?? "queued") : null,
      snoozedUntil: row.snoozed_until,
      replaces,
      replacedBy: row.replaced_by,
      returnReason: row.return_reason,
      verdict: verdictById(row.verdict_id),
    });
  }

  function askById(id: number, now: string): Ask {
    return toAsk(askRow(id), windowNow(now));
  }

  function toLetter(row: LetterRow): Letter {
    const { id, project, lane, ask_id: askId, kind, at, reason } = row;
    const { question, thing } = askRow(askId);
    const verdict = verdictById(row.verdict_id);
    const choiceLabel = row.choice_label;
    return present({
      id,
      project,
      lane,
      askId,
      question,
      kind,
      at,
      thing,
      verdict,
      choiceLabel,
      reason,
    });
  }

  function toPlugin(row: PluginRow): InstalledPlugin {
    const files = sql.all<PluginFile>(
      "SELECT path, blob, size, mime FROM plugin_files WHERE plugin_id = ? ORDER BY path",
      row.id,
    );
    return present({
      manifest: JSON.parse(row.manifest) as PluginManifest,
      enabled: row.enabled === 1,
      files,
      installedAt: row.installed_at,
      madeBy: row.made_by === null ? null : devices.madeBy(row.made_by),
    });
  }

  function pluginRow(id: string): PluginRow {
    const row = get<PluginRow>("SELECT * FROM plugins WHERE id = ?", id);
    if (!row) {
      throw new ShowbyError("not_found", `There is no plugin "${id}".`, {
        hint: "See the installed plugins with: showby plugin list",
      });
    }
    return row;
  }

  /** Snoozes whose time has passed end now: the ask rejoins the line at that time. */
  function wakeSnoozed(now: string) {
    const due = sql.all<{ id: number; project: string; lane: string; snoozed_until: string }>(
      "SELECT id, project, lane, snoozed_until FROM asks WHERE state IN ('open', 'held') AND snoozed_until IS NOT NULL AND snoozed_until <= ? ORDER BY snoozed_until, id",
      now,
    );
    for (const row of due) {
      sql.run(
        "UPDATE asks SET snoozed_until = NULL, queued_at = ? WHERE id = ?",
        row.snoozed_until,
        row.id,
      );
      emit("ask.unsnoozed", now, { askId: row.id, ...whereOf(row), data: { by: "time" } });
    }
  }

  function addLetter(
    row: AskRow,
    at: string,
    letter: {
      kind: "verdict" | "return";
      verdictId?: number;
      choiceLabel?: string;
      reason?: string;
    },
  ) {
    sql.run(
      "INSERT INTO letters (project, lane, ask_id, kind, verdict_id, choice_label, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      row.project,
      row.lane,
      row.id,
      letter.kind,
      letter.verdictId ?? null,
      letter.choiceLabel ?? null,
      letter.reason ?? null,
      at,
    );
  }

  function checkVerdict(row: AskRow, verdict: VerdictInput): string | undefined {
    if (verdict.kind === "choice") {
      const choices = JSON.parse(row.choices) as Choice[];
      const choice = choices[verdict.choice];
      if (!choice) {
        throw new ShowbyError(
          "invalid",
          choices.length === 0
            ? `Ask ${row.id} has no choices, so choice ${verdict.choice} cannot be given.`
            : `Ask ${row.id} has no choice ${verdict.choice}; its choices are 0 to ${choices.length - 1}.`,
        );
      }
      return choice.label;
    }
    if (verdict.kind === "custom") {
      const slash = verdict.control.indexOf("/");
      const pluginId = slash > 0 ? verdict.control.slice(0, slash) : "";
      const controlId = verdict.control.slice(slash + 1);
      const manifest = enabledManifests().find((m) => m.id === pluginId);
      const control = manifest?.controls?.find((c) => c.id === controlId);
      if (!manifest || !control?.answers) {
        throw new ShowbyError(
          "invalid",
          `"${verdict.control}" is not a control of an enabled plugin that can give a verdict.`,
          {
            hint: "A custom verdict names a plugin's control as <plugin id>/<control id>, and the plugin must be on.",
          },
        );
      }
    }
    return undefined;
  }

  /** The lane's asks in `states`, and those a new one with the same thing, or named by `after`, replaces. */
  function inLane(input: Parsed<"ask">, states: string) {
    const rows = sql.all<AskRow>(
      `SELECT * FROM asks WHERE project = ? AND lane = ? AND ${states} ORDER BY id`,
      input.project,
      input.lane,
    );
    const replaced = rows.filter(
      (r) => (input.thing !== undefined && r.thing === input.thing) || r.id === input.after,
    );
    const missed = input.after !== undefined && !replaced.some((r) => r.id === input.after);
    return { rows, replaced, missed };
  }

  /** Store a new ask or fyi with its files, supersede what it replaces, and answer as `ask` does. */
  function create(
    input: Parsed<"ask">,
    files: TakeFile[],
    made: { state: AskState; price: number; choices: Choice[]; snoozedUntil: string | null },
    replaced: AskRow[],
    warnings: string[],
    now: string,
  ): Output<"ask"> {
    // A project exists from its first ask.
    sql.run(
      "INSERT INTO projects (name, paused, created_at) VALUES (?, 0, ?) ON CONFLICT (name) DO NOTHING",
      input.project,
      now,
    );
    const replaces = replaced.length > 0 ? Math.max(...replaced.map((r) => r.id)) : null;
    const id = sql.all<{ id: number }>(
      `INSERT INTO asks (kind, project, lane, question, note, thing, choices, state, price, created_at, queued_at, snoozed_until, replaces)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      input.kind,
      input.project,
      input.lane,
      input.question,
      input.note ?? null,
      input.thing ?? null,
      JSON.stringify(made.choices),
      made.state,
      made.price,
      now,
      now,
      made.snoozedUntil,
      replaces,
    )[0]!.id;
    for (const f of files) {
      sql.run(
        "INSERT INTO ask_files (ask_id, idx, name, label, blob, size, mime, kind, duration, price) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        f.index,
        f.name,
        f.label ?? null,
        f.blob,
        f.size,
        f.mime,
        f.kind,
        f.duration ?? null,
        f.price,
      );
    }
    const ids = replaced.map((r) => r.id);
    emit("ask.created", now, {
      askId: id,
      ...whereOf(input),
      data: {
        ...(input.kind === "fyi" ? { kind: "fyi" } : {}),
        question: input.question,
        thing: input.thing,
        price: made.price,
        replaced: ids,
      },
    });
    for (const old of replaced) {
      sql.run("UPDATE asks SET state = 'superseded', replaced_by = ? WHERE id = ?", id, old.id);
      emit("ask.superseded", now, { askId: old.id, ...whereOf(old), data: { replacedBy: id } });
    }
    if (made.state === "held") emit("ask.held", now, { askId: id, ...whereOf(input) });
    return {
      ask: askById(id, now),
      replaced: ids,
      warnings,
      projectIcon: icons.status(input.project),
    };
  }

  /**
   * An fyi: one short line, perhaps with files, that the person only looks
   * at. It never enters the window, is never held, writes no letter and does
   * not count against the lane's limit. One with the same thing, or named by
   * `after`, replaces the lane's unseen fyi about it.
   */
  function postFyi(input: Parsed<"ask">, files: TakeFile[], now: string): Output<"ask"> {
    if (input.question.length > FYI_MAX_CHARS) {
      throw new ShowbyError(
        "invalid",
        `An fyi is one line of at most ${FYI_MAX_CHARS} characters; this one has ${input.question.length}.`,
        {
          hint: "Say what happened in one short sentence, so a glance takes it in. Show the rest as a file.",
        },
      );
    }
    if (input.note !== undefined || (input.choices?.length ?? 0) > 0) {
      throw new ShowbyError("invalid", "An fyi has no note and no choices: it is only a line.", {
        hint: "To ask the person something, use showby ask.",
      });
    }
    if (files.length > FYI_MAX_FILES) {
      throw new ShowbyError(
        "invalid",
        `An fyi shows at most ${FYI_MAX_FILES} files; this one has ${files.length}.`,
      );
    }
    const { replaced, missed } = inLane(input, "state = 'unseen'");
    const warnings = missed
      ? [`Ask ${input.after} is not an unseen fyi in this lane, so --after replaced nothing.`]
      : [];
    const made = { state: "unseen" as const, price: 0, choices: [], snoozedUntil: null };
    return create(input, files, made, replaced, warnings, now);
  }

  // ---------------------------------------------------------------- operations

  const handlers: Handlers = {
    me(actor) {
      const { project, lane } = actor;
      return present({
        scopes: [...actor.scopes],
        host: "local" as const,
        open: false,
        version: "0.0.0",
        project,
        lane,
      });
    },

    ask(actor, input, now) {
      requireLane(actor, input);
      const settings = loadSettings();
      const kinds = pluginKinds(enabledManifests());

      const files = input.files.map((file, index) => {
        const blob = getBlob(file.blob);
        if (!blob) {
          throw new ShowbyError(
            "missing_blob",
            `The file "${file.name}" names blob ${file.blob}, which was never uploaded.`,
            { hint: "Upload the bytes first (PUT /api/blobs/<sha256>), then ask again." },
          );
        }
        return describeFile(file, index, blob, settings, kinds);
      });
      if (input.kind === "fyi") return postFyi(input, files, now);
      const choices = input.choices ?? [];
      // A decision in words needs no file, but it must offer its choices.
      if (files.length === 0 && choices.length === 0) {
        throw new ShowbyError("invalid", "An ask with no files must offer choices.", {
          hint: 'Add the file the question is about, or offer the answers with --choice, such as --choice Yes --choice No. To tell the person something with nothing to answer, send an fyi: showby fyi "<line>"',
        });
      }
      for (const choice of choices) {
        if (choice.file !== undefined && choice.file >= files.length) {
          throw new ShowbyError(
            "invalid",
            `The choice "${choice.label}" points at file ${choice.file}, but the take has ${files.length} file${files.length === 1 ? "" : "s"}.`,
          );
        }
      }

      const warnings: string[] = [];
      const { rows: unanswered, replaced, missed } = inLane(input, UNANSWERED);
      if (missed) {
        const found = get<AskRow>("SELECT * FROM asks WHERE id = ?", input.after!);
        // An ask outside the token's lanes is as good as missing.
        const named = found && canSeeLane(actor, found) ? found : undefined;
        warnings.push(
          !named
            ? `There is no ask ${input.after}, so --after replaced nothing.`
            : named.lane !== input.lane || named.project !== input.project
              ? `Ask ${input.after} is in another lane, not ${input.project}/${input.lane}, so --after replaced nothing.`
              : `Ask ${input.after} is ${named.state}, so --after replaced nothing.`,
        );
      }
      if (input.thing === undefined) {
        warnings.push(
          "This ask names no thing. Name one with --thing NAME, so that asking again about it replaces this ask instead of adding another.",
        );
      }

      const limit = settings.laneLimit;
      if (unanswered.length - replaced.length >= limit) {
        throw new ShowbyError(
          "lane_full",
          `Lane ${input.project}/${input.lane} already has ${unanswered.length} unanswered asks (${unanswered.map((r) => r.id).join(", ")}), its limit of ${limit}.`,
          {
            hint:
              input.thing === undefined
                ? "Name what the ask is about with --thing NAME: asking again about the same thing replaces the earlier ask instead of adding one. Or withdraw an ask that matters less: showby withdraw ID. The person can raise the limit with: showby settings set laneLimit N"
                : "Withdraw an ask that matters less (showby withdraw ID), or replace one with --after ID. The person can raise the limit with: showby settings set laneLimit N",
          },
        );
      }

      const held = settings.heldLanes.some((p) =>
        matchesPattern(p, `${input.project}/${input.lane}`),
      );
      // A replacement keeps the "not now" given to what it replaces.
      const snoozes = replaced
        .map((r) => r.snoozed_until)
        .filter((s): s is string => s !== null && s > now)
        .toSorted();
      // Words alone cost what a picture does: a moment to read.
      const price =
        files.length === 0 ? settings.price.picture : files.reduce((sum, f) => sum + f.price, 0);
      const state = held ? "held" : "open";
      const made = { state, price, choices, snoozedUntil: snoozes.at(-1) ?? null } as const;
      return create(input, files, made, replaced, warnings, now);
    },

    withdraw(actor, input, now) {
      const row = askRow(input.id);
      // An ask outside the token's lanes is answered as if it did not exist.
      if (!canSeeLane(actor, row)) throw noSuchAsk(input.id);
      if (row.state !== "open" && row.state !== "held" && row.state !== "unseen") {
        const done =
          row.state === "returned" || row.state === "answered" || row.state === "seen"
            ? " It is already out of the queue, so there is nothing to withdraw."
            : "";
        throw new ShowbyError(
          "conflict",
          `Ask ${row.id} cannot be withdrawn: it is ${row.state}.${done}`,
          {
            hint:
              row.state === "superseded"
                ? `Withdraw ask ${row.replaced_by}, which replaced it.`
                : row.state === "returned"
                  ? "To try again, ask again with the same --thing; the returned ask needs nothing more."
                  : undefined,
            replacedBy: opt(row.replaced_by),
          },
        );
      }
      sql.run("UPDATE asks SET state = 'withdrawn' WHERE id = ?", row.id);
      emit("ask.withdrawn", now, { askId: row.id, ...whereOf(row) });
      return askById(row.id, now);
    },

    inbox(actor, input) {
      requireLane(actor, input);
      const params: SqlValue[] = [input.project, input.lane];
      let query = "SELECT * FROM letters WHERE project = ? AND lane = ? AND acked_at IS NULL";
      if (input.ask !== undefined) {
        query += " AND ask_id = ?";
        params.push(input.ask);
      }
      return { letters: sql.all<LetterRow>(`${query} ORDER BY id`, ...params).map(toLetter) };
    },

    ack(actor, input, now) {
      let acked = 0;
      for (const id of new Set(input.ids)) {
        const row = get<{ project: string; lane: string; acked_at: string | null }>(
          "SELECT project, lane, acked_at FROM letters WHERE id = ?",
          id,
        );
        // A letter outside the token's lanes is skipped as if it did not exist.
        if (!row || !canSeeLane(actor, row) || row.acked_at !== null) continue;
        sql.run("UPDATE letters SET acked_at = ? WHERE id = ?", now, id);
        acked++;
      }
      return { acked };
    },

    queue(_actor, _input, now) {
      const view = windowNow(now);
      const window = view.window.map((id) => toAsk(askRow(id), view));
      let count = 0;
      let price = 0;
      let snoozed = 0;
      let paused = 0;
      for (const ask of openAsks()) {
        const place = view.places.get(ask.id);
        if (place === "snoozed") snoozed++;
        else if (place === "paused") paused++;
        else if (place !== "window") {
          count++;
          price += ask.price;
        }
      }
      return {
        window,
        windowPrice: view.windowPrice,
        waiting: { count, price },
        snoozed,
        paused,
        held: countState("held"),
        fyi: countState("unseen"),
        focus: focusNow(),
      };
    },

    seeFyis(_actor, input, now) {
      const rows = sql.all<AskRow>(
        "SELECT * FROM asks WHERE state = 'unseen' AND id <= ? ORDER BY id",
        input?.through ?? Number.MAX_SAFE_INTEGER,
      );
      for (const row of rows) {
        sql.run("UPDATE asks SET state = 'seen' WHERE id = ?", row.id);
        emit("ask.seen", now, { askId: row.id, ...whereOf(row) });
      }
      return { seen: rows.length };
    },

    answer(_actor, input, now) {
      const row = askRow(input.id);
      refuseUnlessOpen(row, "answered");
      const verdict = input.verdict;
      if (verdict.kind === "not_now") {
        const until = addMinutes(now, verdict.minutes ?? loadSettings().notNowMinutes);
        sql.run("UPDATE asks SET snoozed_until = ? WHERE id = ?", until, row.id);
        emit("ask.snoozed", now, { askId: row.id, ...whereOf(row), data: { until } });
        return askById(row.id, now);
      }
      const choiceLabel = checkVerdict(row, verdict);
      const verdictId = sql.all<{ id: number }>(
        "INSERT INTO verdicts (ask_id, at, answer) VALUES (?, ?, ?) RETURNING id",
        row.id,
        now,
        JSON.stringify(verdict),
      )[0]!.id;
      sql.run(
        "UPDATE asks SET state = 'answered', verdict_id = ?, snoozed_until = NULL WHERE id = ?",
        verdictId,
        row.id,
      );
      addLetter(row, now, { kind: "verdict", verdictId, choiceLabel });
      emit("ask.answered", now, {
        askId: row.id,
        ...whereOf(row),
        data: { verdict, choiceLabel },
      });
      return askById(row.id, now);
    },

    unsnooze(_actor, input, now) {
      const row = askRow(input.id);
      refuseUnlessOpen(row, "brought back");
      if (row.snoozed_until === null) {
        throw new ShowbyError("conflict", `Ask ${row.id} is not snoozed.`);
      }
      sql.run("UPDATE asks SET snoozed_until = NULL, queued_at = ? WHERE id = ?", now, row.id);
      emit("ask.unsnoozed", now, { askId: row.id, ...whereOf(row), data: { by: "person" } });
      return askById(row.id, now);
    },

    setDuration(_actor, input, now) {
      const row = askRow(input.id);
      const file = get<FileRow>(
        "SELECT * FROM ask_files WHERE ask_id = ? AND idx = ?",
        row.id,
        input.index,
      );
      if (!file) throw new ShowbyError("not_found", `Ask ${row.id} has no file ${input.index}.`);
      const price = priceOf(
        file.kind,
        input.duration,
        loadSettings(),
        pluginKinds(enabledManifests()),
      );
      sql.run(
        "UPDATE ask_files SET duration = ?, price = ? WHERE ask_id = ? AND idx = ?",
        input.duration,
        price,
        row.id,
        input.index,
      );
      sql.run(
        "UPDATE asks SET price = (SELECT COALESCE(SUM(price), 0) FROM ask_files WHERE ask_id = ?) WHERE id = ? AND kind = 'ask'",
        row.id,
        row.id,
      );
      const after = askRow(row.id);
      if (after.price !== row.price) {
        emit("ask.repriced", now, {
          askId: row.id,
          ...whereOf(row),
          data: { from: row.price, to: after.price },
        });
      }
      return askById(row.id, now);
    },

    held(_actor, _input, now) {
      const view = windowNow(now);
      const rows = sql.all<AskRow>(
        "SELECT * FROM asks WHERE state = 'held' ORDER BY queued_at, id",
      );
      return { asks: rows.map((r) => toAsk(r, view)) };
    },

    release(_actor, input, now) {
      const row = heldRow(input.id, "released");
      const question = input.question ?? row.question;
      sql.run(
        "UPDATE asks SET state = 'open', queued_at = ?, question = ? WHERE id = ?",
        now,
        question,
        row.id,
      );
      emit("ask.released", now, {
        askId: row.id,
        ...whereOf(row),
        data: question === row.question ? {} : { question, was: row.question },
      });
      return askById(row.id, now);
    },

    return(_actor, input, now) {
      const row = heldRow(input.id, "returned");
      sql.run(
        "UPDATE asks SET state = 'returned', return_reason = ? WHERE id = ?",
        input.reason,
        row.id,
      );
      addLetter(row, now, { kind: "return", reason: input.reason });
      emit("ask.returned", now, { askId: row.id, ...whereOf(row), data: { reason: input.reason } });
      return askById(row.id, now);
    },

    getAsk(_actor, input, now) {
      const ask = askById(input.id, now);
      const verdicts = sql
        .all<VerdictRow>("SELECT * FROM verdicts WHERE ask_id = ? ORDER BY id", ask.id)
        .map(toVerdict);
      const history = sql
        .all<EventRow>("SELECT * FROM events WHERE ask_id = ? ORDER BY seq", ask.id)
        .map(({ seq, at, type, data }) =>
          present({ seq, at, type, data: data === null ? null : JSON.parse(data) }),
        );
      const takes = [ask.id];
      const seen = new Set(takes);
      for (let back = ask.replaces; back !== undefined && !seen.has(back);) {
        takes.unshift(back);
        seen.add(back);
        back = opt(askRow(back).replaces);
      }
      for (let next = ask.replacedBy; next !== undefined && !seen.has(next);) {
        takes.push(next);
        seen.add(next);
        next = opt(askRow(next).replaced_by);
      }
      return { ask, verdicts, history, takes };
    },

    listAsks(_actor, input, now) {
      const where: string[] = [];
      const params: SqlValue[] = [];
      for (const [key, test] of [
        ["project", "project = ?"],
        ["lane", "lane = ?"],
        ["state", "state = ?"],
        ["kind", "kind = ?"],
        ["thing", "thing = ?"],
        ["before", "id < ?"],
      ] as const) {
        const value = input?.[key];
        if (value === undefined) continue;
        where.push(test);
        params.push(value);
      }
      const limit = input?.limit ?? 50;
      const rows = sql.all<AskRow>(
        `SELECT * FROM asks ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
        ...params,
        limit + 1,
      );
      const view = windowNow(now);
      const page = rows.slice(0, limit);
      const next = rows.length > limit ? page.at(-1)!.id : null;
      return present({ asks: page.map((r) => toAsk(r, view)), next });
    },

    events(_actor, input) {
      const after = input?.after ?? 0;
      const limit = input?.limit ?? 100;
      const rows = sql.all<EventRow>(
        "SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?",
        after,
        limit,
      );
      return { events: rows.map(toEvent), next: rows.at(-1)?.seq ?? after };
    },

    listProjects(_actor, _input, now) {
      return {
        projects: summarize(sql.all<ProjectRow>("SELECT * FROM projects ORDER BY name"), now),
      };
    },

    setProject(_actor, input, now) {
      const row = projectRow(input.name);
      if ((row.paused === 1) !== input.paused) {
        sql.run("UPDATE projects SET paused = ? WHERE name = ?", input.paused ? 1 : 0, row.name);
        emit(input.paused ? "project.paused" : "project.resumed", now, { project: row.name });
        // Pausing the focused project lifts the focus, so the window never
        // empties because both were set: the last thing the person did wins.
        if (input.paused && focusNow() === row.name) {
          sql.run("DELETE FROM focus WHERE id = 1");
          emit("focus.changed", now, { data: { focus: null, was: row.name } });
        }
      }
      return summarize([projectRow(row.name)], now)[0]!;
    },

    setFocus(_actor, input, now) {
      const was = focusNow();
      if (input.project === null) {
        if (was !== null) {
          sql.run("DELETE FROM focus WHERE id = 1");
          emit("focus.changed", now, { data: { focus: null, was } });
        }
        return { focus: null };
      }
      const row = projectRow(input.project);
      // Focusing a paused project resumes it: the person asked to see it.
      if (row.paused === 1) {
        sql.run("UPDATE projects SET paused = 0 WHERE name = ?", row.name);
        emit("project.resumed", now, { project: row.name });
      }
      if (was !== row.name) {
        sql.run(
          "INSERT INTO focus (id, project) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET project = excluded.project",
          row.name,
        );
        emit("focus.changed", now, { project: row.name, data: { focus: row.name, was } });
      }
      return { focus: row.name };
    },

    getSettings() {
      return loadSettings();
    },

    putSettings(actor, input, now) {
      const merged = parse(
        SettingsSchema,
        mergeSettings(loadSettings(), input as Partial<Settings>),
      );
      sql.run(
        "INSERT INTO settings (id, value) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET value = excluded.value",
        JSON.stringify(merged),
      );
      // Who changed it, so the record shows it if that device is later thrown out.
      emit("settings.changed", now, {
        data: { changed: Object.keys(input), by: parentOf(actor) },
      });
      return merged;
    },

    listThemes() {
      const rows = sql.all<{ value: string }>("SELECT value FROM themes ORDER BY id");
      return { themes: rows.map((r) => JSON.parse(r.value) as Theme) };
    },

    putTheme(_actor, input, now) {
      if (BUILTIN_THEMES.includes(input.id)) {
        throw new ShowbyError(
          "invalid",
          `"${input.id}" is a built-in theme and cannot be replaced.`,
          {
            hint: "Give your theme another id.",
          },
        );
      }
      const problems = themeProblems(input.tokens);
      if (problems.length > 0) {
        throw new ShowbyError(
          "invalid",
          [
            problems.length === 1
              ? "This theme cannot be saved:"
              : `This theme cannot be saved, for ${problems.length} reasons:`,
            ...problems.map((problem) => `  ${problem}`),
          ].join("\n"),
          {
            hint: "See every token, what it colours and its built-in values with: showby theme tokens",
          },
        );
      }
      const { id, name, scheme, tokens } = input;
      const theme: Theme = { id, name, scheme, tokens };
      sql.run(
        "INSERT INTO themes (id, value) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET value = excluded.value",
        theme.id,
        JSON.stringify(theme),
      );
      emit("theme.changed", now, { data: { id: theme.id } });
      return theme;
    },

    deleteTheme(_actor, input, now) {
      const exists = sql.all("SELECT id FROM themes WHERE id = ?", input.id).length > 0;
      if (exists) {
        sql.run("DELETE FROM themes WHERE id = ?", input.id);
        emit("theme.changed", now, { data: { id: input.id, deleted: true } });
      }
      return { deleted: exists };
    },

    listPlugins() {
      return { plugins: pluginRows(false).map(toPlugin) };
    },

    putPlugin(actor, input, now) {
      const manifest = input.manifest;
      const paths = new Set<string>();
      const files: PluginFile[] = input.files.map((file) => {
        validatePluginPath(file.path);
        if (paths.has(file.path)) {
          throw new ShowbyError("invalid", `The plugin file "${file.path}" is listed twice.`);
        }
        paths.add(file.path);
        const blob = getBlob(file.blob);
        if (!blob) {
          throw new ShowbyError(
            "missing_blob",
            `The plugin file "${file.path}" names blob ${file.blob}, which was never uploaded.`,
            {
              hint: "Upload the bytes first (PUT /api/blobs/<sha256>), then add the plugin again.",
            },
          );
        }
        const mime =
          file.mime ?? blob.mime ?? mimeFromName(file.path) ?? "application/octet-stream";
        return { path: file.path, blob: file.blob, size: blob.size, mime };
      });
      if (manifest.entry !== undefined && !paths.has(manifest.entry)) {
        throw new ShowbyError(
          "invalid",
          `The plugin's entry "${manifest.entry}" is not among its files.`,
        );
      }
      const existing = get<PluginRow>("SELECT * FROM plugins WHERE id = ?", manifest.id);
      sql.run(
        "INSERT INTO plugins (id, manifest, enabled, installed_at, made_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET manifest = excluded.manifest, installed_at = excluded.installed_at, made_by = excluded.made_by",
        manifest.id,
        JSON.stringify(manifest),
        existing?.enabled ?? 0,
        now,
        parentOf(actor),
      );
      sql.run("DELETE FROM plugin_files WHERE plugin_id = ?", manifest.id);
      for (const f of files) {
        sql.run(
          "INSERT INTO plugin_files (plugin_id, path, blob, size, mime) VALUES (?, ?, ?, ?, ?)",
          manifest.id,
          f.path,
          f.blob,
          f.size,
          f.mime,
        );
      }
      emit("plugin.changed", now, {
        data: { id: manifest.id, version: manifest.version, installed: true, by: parentOf(actor) },
      });
      return toPlugin(pluginRow(manifest.id));
    },

    setPluginEnabled(actor, input, now) {
      pluginRow(input.id);
      sql.run(
        "UPDATE plugins SET enabled = ?, made_by = ? WHERE id = ?",
        input.enabled ? 1 : 0,
        parentOf(actor),
        input.id,
      );
      emit("plugin.changed", now, {
        data: { id: input.id, enabled: input.enabled, by: parentOf(actor) },
      });
      return toPlugin(pluginRow(input.id));
    },

    deletePlugin(_actor, input, now) {
      const exists = sql.all("SELECT id FROM plugins WHERE id = ?", input.id).length > 0;
      if (exists) {
        sql.run("DELETE FROM plugin_files WHERE plugin_id = ?", input.id);
        sql.run("DELETE FROM plugins WHERE id = ?", input.id);
        emit("plugin.changed", now, { data: { id: input.id, deleted: true } });
      }
      return { deleted: exists };
    },

    listTokens() {
      const rows = sql
        .all<TokenRow>("SELECT * FROM tokens WHERE revoked_at IS NULL ORDER BY id")
        .filter((row) => devices.methods.tokenLive(row.id));
      return { tokens: rows.map(describedToken) };
    },

    // A token joins the tree: it records its maker, gets no more than its
    // maker holds, and ends when its maker is thrown out.
    createToken(actor, input, now) {
      const secret = TOKEN_PREFIX + base64url(random(32));
      const scopes = [...new Set(input.scopes)];
      const placed = devices.newToken(actor, { ...input, scopes }, now);
      const id = sql.all<{ id: number }>(
        "INSERT INTO tokens (name, scopes, project, lane, secret_hash, created_at, parent) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
        input.name,
        JSON.stringify(scopes),
        placed.project,
        placed.lane,
        sha256Hex(secret),
        now,
        placed.parent,
      )[0]!.id;
      const row = get<TokenRow>("SELECT * FROM tokens WHERE id = ?", id)!;
      return { token: describedToken(row), secret };
    },

    revokeToken(_actor, input, now) {
      const live =
        sql.all("SELECT id FROM tokens WHERE id = ? AND revoked_at IS NULL", input.id).length > 0;
      if (!live) return { revoked: false, ended: 0, pluginsOff: 0 };
      return { revoked: true, ...devices.revokeToken(input.id, now) };
    },

    pushKey() {
      const stored = getPrivate(VAPID_KEY);
      const publicKey = stored ? (JSON.parse(stored) as { publicKey?: unknown }).publicKey : null;
      if (typeof publicKey !== "string") {
        throw new ShowbyError("internal", "This Showby has not made its push key yet.", {
          hint: "Ask again: the server makes the key the first time it is needed.",
        });
      }
      return { publicKey };
    },

    subscribePush(actor, input, now) {
      checkEndpoint(input.endpoint);
      const scopes = PUSH_SCOPES.filter((scope) => actor.scopes.includes(scope));
      const label = input.label || "A browser";
      // The subscription ends with the session or token that made it.
      sql.run(
        `INSERT INTO push_devices (endpoint, p256dh, auth, label, scopes, created_at, made_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
           label = excluded.label, scopes = excluded.scopes, failed_at = NULL,
           made_by = excluded.made_by`,
        input.endpoint,
        input.keys.p256dh,
        input.keys.auth,
        label,
        JSON.stringify(scopes),
        now,
        parentOf(actor),
      );
      return toPushDevice(pushRow(input.endpoint)!);
    },

    unsubscribePush(_actor, input) {
      const removed = pushRow(input.endpoint) !== undefined;
      if (removed) sql.run("DELETE FROM push_devices WHERE endpoint = ?", input.endpoint);
      return { removed };
    },

    listPushDevices() {
      const rows = sql.all<PushRow>("SELECT * FROM push_devices ORDER BY id");
      return { devices: rows.map(toPushDevice) };
    },

    removePushDevice(_actor, input) {
      const removed = sql.all("SELECT id FROM push_devices WHERE id = ?", input.id).length > 0;
      if (removed) sql.run("DELETE FROM push_devices WHERE id = ?", input.id);
      return { removed };
    },

    pushLog(_actor, input) {
      const rows = sql.all<PushLogRow>(
        "SELECT * FROM push_log ORDER BY id DESC LIMIT ?",
        input?.limit ?? PUSH_LOG_KEEP,
      );
      return { entries: rows.map(toPushLogEntry) };
    },

    // The core cannot send. It says whether there is a live device to send
    // to; the server sends and answers with what the push service said.
    testPush(_actor, input) {
      if (input?.endpoint === undefined) {
        const live = sql.all("SELECT id FROM push_devices WHERE failed_at IS NULL").length;
        return { sent: live > 0, devices: 0 };
      }
      const row = pushRow(input.endpoint);
      if (!row) {
        throw new ShowbyError("not_found", "No device has subscribed with that endpoint.", {
          hint: "Turn notifications on for this device first.",
        });
      }
      return { sent: row.failed_at === null };
    },

    lastAnswers(_actor, input, now) {
      const view = windowNow(now);
      return { asks: lastAnsweredIds(sql, input?.limit ?? 8).map((id) => toAsk(askRow(id), view)) };
    },

    ...icons.handlers,
    ...backdrops.handlers,
    ...devices.handlers,
  };

  // ---------------------------------------------------------------- the core

  const core = {
    ...devices.methods,

    /** Create or upgrade the tables. Call once before anything else. */
    migrate() {
      migrate(sql);
    },

    /** Record a blob the server has stored, so `ask` and `putPlugin` accept it. */
    registerBlob(record: BlobRecord) {
      sql.transaction(() => {
        sql.run(
          `INSERT INTO blobs (sha256, size, mime, duration) VALUES (?, ?, ?, ?)
           ON CONFLICT (sha256) DO UPDATE SET size = excluded.size,
             mime = COALESCE(excluded.mime, blobs.mime),
             duration = COALESCE(excluded.duration, blobs.duration)`,
          record.sha256,
          record.size,
          record.mime ?? null,
          record.duration ?? null,
        );
      });
    },

    getBlob,

    /** The actor for a token secret, or null. Records the token's last use. */
    authenticate(secret: string) {
      if (!secret.startsWith(TOKEN_PREFIX)) return null;
      return sql.transaction(() => {
        const row = get<TokenRow>(
          "SELECT * FROM tokens WHERE secret_hash = ? AND revoked_at IS NULL",
          sha256Hex(secret),
        );
        // A token made by a device works only while nothing above it was thrown out.
        if (!row || !devices.methods.tokenLive(row.id)) return null;
        sql.run("UPDATE tokens SET last_used_at = ? WHERE id = ?", iso(), row.id);
        const { project, lane } = row;
        return present({
          scopes: JSON.parse(row.scopes) as Scope[],
          tokenId: row.id,
          project,
          lane,
        });
      });
    },

    /** The blob and type behind a take's file, for serving it. */
    fileBlob(askId: number, index: number) {
      return (
        get<{ blob: string; mime: string; name: string; size: number }>(
          "SELECT blob, mime, name, size FROM ask_files WHERE ask_id = ? AND idx = ?",
          askId,
          index,
        ) ?? null
      );
    },

    projectIconBlob: icons.iconFile,
    backdropBlob: backdrops.backdropFile,

    /** The blob and type behind an enabled plugin's file. */
    pluginBlob(pluginId: string, path: string) {
      return (
        get<{ blob: string; mime: string; size: number }>(
          `SELECT f.blob, f.mime, f.size FROM plugin_files f JOIN plugins p ON p.id = f.plugin_id
           WHERE f.plugin_id = ? AND f.path = ? AND p.enabled = 1`,
          pluginId,
          path,
        ) ?? null
      );
    },

    lastSeq() {
      return get<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM events")?.seq ?? 0;
    },

    /** A value only the server reads, such as the VAPID key pair. No operation exposes these. */
    getPrivate,

    /** Store a private value; null removes it. */
    setPrivate(key: string, value: string | null) {
      sql.transaction(() => {
        if (value === null) sql.run("DELETE FROM private WHERE key = ?", key);
        else {
          sql.run(
            "INSERT INTO private (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            key,
            value,
          );
        }
      });
    },

    /** Devices that may be told about `scope`, leaving out any whose subscription is gone. */
    pushTargets(scope: "answer" | "review") {
      return (
        sql
          .all<PushRow>("SELECT * FROM push_devices WHERE failed_at IS NULL ORDER BY id")
          // A subscription whose session lapsed, or whose maker no longer works, is told nothing.
          .filter((row) => row.made_by === null || devices.makerWorks(row.made_by))
          .map(toPushTarget)
          .filter((target) => target.scopes.includes(scope))
      );
    },

    pushTarget(endpoint: string) {
      const row = pushRow(endpoint);
      return row ? { ...toPushTarget(row), failed: row.failed_at !== null } : null;
    },

    /** What the push service said: "sent" records the time, "gone" marks the device failed. */
    recordPush(id: number, outcome: "sent" | "gone") {
      sql.transaction(() => {
        const column = outcome === "sent" ? "last_sent_at" : "failed_at";
        sql.run(`UPDATE push_devices SET ${column} = ? WHERE id = ?`, iso(), id);
      });
    },

    /** Add a line to the notification log, keeping the newest PUSH_LOG_KEEP. */
    logPush(entry: Omit<PushLogEntry, "id" | "at">) {
      sql.transaction(() => {
        sql.run(
          `INSERT INTO push_log (at, kind, outcome, device_id, device_label, attempt, service, status, error, ms, asks, next, viewer)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          iso(),
          entry.kind,
          entry.outcome,
          entry.device?.id ?? null,
          entry.device?.label ?? null,
          entry.attempt ?? null,
          entry.service ?? null,
          entry.status ?? null,
          entry.error?.slice(0, 200) ?? null,
          entry.ms ?? null,
          entry.asks ?? null,
          entry.next ?? null,
          entry.viewer?.slice(0, 200) ?? null,
        );
        sql.run(
          "DELETE FROM push_log WHERE id <= (SELECT MAX(id) FROM push_log) - ?",
          PUSH_LOG_KEEP,
        );
      });
    },

    /** When the earliest "not now" ends, or null when nothing is snoozed. */
    nextSnoozeEnd() {
      return (
        get<{ at: string | null }>(
          `SELECT MIN(snoozed_until) AS at FROM asks WHERE ${UNANSWERED} AND snoozed_until IS NOT NULL`,
        )?.at ?? null
      );
    },
  };

  const operations: Record<string, unknown> = {};
  for (const name of Object.keys(OPERATIONS) as OperationName[]) {
    if (!Object.hasOwn(handlers, name)) continue; // the server answers it
    const operation = OPERATIONS[name];
    const handler = handlers[name as CoreOperationName] as (
      actor: Actor,
      input: unknown,
      now: string,
    ) => unknown;
    operations[name] = (actor: Actor, input: unknown) => {
      requireScope(actor, operation.scope, name);
      const parsed = parse(operation.input as Parameters<typeof parse>[0], input);
      return sql.transaction(() => {
        // The session or token is checked again here, atomic with the write,
        // so nothing it held open can outlive its being signed out or revoked.
        devices.methods.requireLive(actor);
        const now = iso();
        wakeSnoozed(now);
        return handler(actor, parsed, now);
      });
    };
  }

  return Object.assign(core, operations as Operations);
}
