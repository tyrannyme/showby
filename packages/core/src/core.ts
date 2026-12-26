import {
  DEFAULT_SETTINGS,
  DEFAULT_PROJECT,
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
  GUEST,
  FYI_MAX_FILES,
  POSTER_MAX_BYTES,
  POSTER_TYPES,
  inOrder,
  pickLabels,
  labelledRemarks,
  QUICK,
  REPEAT,
  type Ask,
  type AskKind,
  type AskState,
  type BlobRecord,
  type Choice,
  type FriendView,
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
  type SettingsChange,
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
import { createDevices, parentOf, TOUCH_MS } from "./devices.ts";
import { createIcons } from "./icons.ts";
import { createBackdrops, lastAnsweredIds } from "./backdrops.ts";
import { createShares } from "./shares.ts";
import { createMaps } from "./maps.ts";
import { createHall } from "./hall.ts";
import { describeAttached, describeFile, pluginKinds } from "./kinds.ts";
import { migrate } from "./schema.ts";
import { sha256Hex } from "./sha256.ts";
import { base64url, matchesPattern, parse, present, sameShape } from "./util.ts";
import { computeWindow, type OpenAsk, type Visibility, type WindowView } from "./window.ts";
import { mimeFromName } from "./probe/index.ts";

type Parsed<K extends OperationName> = ReturnType<(typeof OPERATIONS)[K]["input"]["parse"]>;
/** `inbox` and `events` return at once here: the server does the waiting. */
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
  multi: number;
  state: AskState;
  created_at: string;
  queued_at: string;
  snoozed_until: string | null;
  /** 'agent' when an agent put it back; NULL for the person. Read only while snoozed_until holds. */
  snoozed_by: string | null;
  /** When the person made it a favorite; NULL when it is not one. */
  favorite_at: string | null;
  replaces: number | null;
  replaced_by: number | null;
  return_reason: string | null;
  verdict_id: number | null;
  /** When its answer was taken back, while it stands first in line for that; else NULL. */
  taken_back_at: string | null;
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
  poster: string | null;
  /** A page's own files, as StoredParts. */
  parts: string | null;
}

interface VerdictRow {
  id: number;
  ask_id: number;
  at: string;
  answer: string;
  views: string | null;
  taken_back_at: string | null;
}

/** How long the inbox names the answers a lane has read. */
const READ_LATELY_MS = 24 * 60 * 60 * 1000;
/** An answer is marked unread once an agent has had this long to read it, and for a week: after
 * that nothing is waiting on it. */
const UNREAD_FROM_MS = 60 * 60 * 1000;
const UNREAD_UNTIL_MS = 7 * 24 * 60 * 60 * 1000;

interface LetterRow {
  id: number;
  project: string;
  lane: string;
  ask_id: number;
  kind: Letter["kind"];
  verdict_id: number | null;
  choice_label: string | null;
  reason: string | null;
  at: string;
  acked_at: string | null;
  /** Given to a wake command, or shown without being marked read. */
  handed_at: string | null;
  /** Its answer was taken back before anyone read it. */
  cancelled_at: string | null;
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

export const PUSH_LOG_KEEP = 200;

type Fixed = "id" | "at" | "kind" | "outcome";
type PushLogRow = Pick<PushLogEntry, Fixed> & {
  [K in Exclude<keyof PushLogEntry, Fixed | "device">]: Exclude<PushLogEntry[K], undefined> | null;
} & { device_id: number | null; device_label: string | null };

function toPushLogEntry(row: PushLogRow): PushLogEntry {
  const { id, at, kind, outcome, device_id, device_label, ...rest } = row;
  const device = device_id === null ? null : { id: device_id, label: device_label ?? "" };
  return present({ id, at, kind, outcome, device, ...rest });
}

const PUSH_SCOPES = ["answer", "review"] as const;

interface PluginRow {
  id: string;
  manifest: string;
  enabled: number;
  installed_at: string;
  made_by: string | null;
}

const UNANSWERED = "state IN ('held', 'open')";

// Every ordinary ask already has "None of these", so a choice that only says that is refused.
const NONE_LABELS = new Set([
  "none",
  "none of these",
  "none of them",
  "none of the above",
  "neither",
  "neither of these",
  "neither of them",
]);

function minutesAgo(now: string, at: string): string {
  const minutes = Math.max(1, Math.round((Date.parse(now) - Date.parse(at)) / 60_000));
  return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
}

/** The time `minutes` before `now`. */
function before(now: string, minutes: number): string {
  return new Date(Date.parse(now) - minutes * 60_000).toISOString();
}

/** One searched word, found anywhere a person reads on an ask, or as its number. */
const SEARCH_MATCH = `(instr(lower(question), ?) > 0
  OR instr(lower(coalesce(note, '')), ?) > 0
  OR instr(lower(coalesce(thing, '')), ?) > 0
  OR instr(lower(project || '/' || lane), ?) > 0
  OR instr(lower(coalesce(return_reason, '')), ?) > 0
  OR EXISTS (SELECT 1 FROM json_each(asks.choices) AS c WHERE instr(lower(coalesce(json_extract(c.value, '$.label'), '') || ' ' || coalesce(json_extract(c.value, '$.description'), '')), ?) > 0)
  OR EXISTS (SELECT 1 FROM ask_files AS f WHERE f.ask_id = asks.id AND instr(lower(f.name || ' ' || coalesce(f.label, '')), ?) > 0)
  OR EXISTS (SELECT 1 FROM verdicts AS v WHERE v.ask_id = asks.id AND instr(lower(coalesce(json_extract(v.answer, '$.text'), '')), ?) > 0)
  OR id = ?)`;
const SEARCH_SLOTS = 8;

/** The words of a search, lower case, each one required. */
function searchWords(search: string | undefined): string[] {
  const words = (search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return [...new Set(words)].slice(0, 12);
}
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

function snoozedBy(row: AskRow): "agent" | "person" | null {
  if (row.snoozed_until === null) return null;
  return row.snoozed_by === "agent" ? "agent" : "person";
}

/** An agent's snooze: a time to come back, after now and at most a year ahead, as ISO in UTC. */
function snoozeTime(time: { until?: string; minutes?: number }, now: string): string {
  if (time.until !== undefined && time.minutes !== undefined) {
    throw new ShowbyError("invalid", "Give a time to come back or a number of minutes, not both.");
  }
  const at = time.until ?? new Date(Date.parse(now) + time.minutes! * 60_000).toISOString();
  const until = new Date(at).toISOString();
  if (until <= now) {
    throw new ShowbyError("invalid", `${at} has already passed, so nothing was put back.`, {
      hint: "Give a time still to come, such as --until 18:30 or --for 2h.",
    });
  }
  if (Date.parse(until) - Date.parse(now) > NOT_NOW_MAX_MINUTES * 60_000) {
    throw new ShowbyError("invalid", `${at} is more than a year away, so nothing was put back.`, {
      hint: "Put it back for at most a year.",
    });
  }
  return until;
}

function requireScope(actor: Actor, scope: OperationScope, name: string) {
  if (scope === GUEST || permits(scope, actor.scopes)) return;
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

/** The server sends to it, so an address on this machine or a bare IP is refused. */
function checkEndpoint(endpoint: string) {
  const url = URL.parse(endpoint);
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

/** The files each page of an ask brought, by its index, as they are kept. */
type Brought = Map<number, string>;

interface LanePlace {
  project: string;
  lane: string;
}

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

/**
 * Only for pages and clients older than 0.4.81, which read these and throw without them: a page
 * left open across the deploy, and the old command line's `showby settings`. Remove later.
 */
const OLD_READERS = {
  queue: { waiting: { count: 0, price: 0 } },
  settings: { price: {} },
};

function mergeSettings(base: Settings, change: SettingsChange): Settings {
  return {
    ...base,
    ...change,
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
    ...(row.views === null ? {} : { views: JSON.parse(row.views) as FriendView[] }),
    ...(row.taken_back_at === null ? {} : { takenBackAt: row.taken_back_at }),
  };
}

/** A page's own files as kept, sorted by path so the same files read the same. */
export interface StoredParts {
  entry: string;
  files: { path: string; blob: string; mime: string; size: number }[];
}

function toFile(row: FileRow): TakeFile {
  const { idx, name, label, blob, size, mime, kind, duration, poster } = row;
  const brought = row.parts === null ? undefined : (JSON.parse(row.parts) as StoredParts).files;
  const parts = brought && {
    count: brought.length,
    size: brought.reduce((sum, part) => sum + part.size, size),
  };
  return present({ index: idx, name, blob, size, mime, kind, label, duration, poster, parts });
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

  /** An event about one ask, in its lane. */
  const emitAsk = (type: EventType, at: string, askId: number, where: LanePlace, data?: unknown) =>
    emit(type, at, { askId, project: where.project, lane: where.lane, data });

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
  const shares = createShares({
    sql,
    random,
    now: iso,
    emit: emitAsk,
    files: (askId) =>
      sql.all<FileRow>("SELECT * FROM ask_files WHERE ask_id = ? ORDER BY idx", askId).map(toFile),
    notThrown: devices.notThrown,
  });
  const backdrops = createBackdrops({ sql, emit, getBlob });
  const maps = createMaps({ sql, emit, getBlob });
  const hall = createHall({ sql, emit: emitAsk, askRow: (id) => askRow(id), askOf: askById });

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
    const why = `Ask ${row.id} cannot be ${doing}: it is ${row.state}, not held.`;
    throw new ShowbyError("conflict", why, { replacedBy: opt(row.replaced_by) });
  }

  function verdictById(id: number | null): Verdict | undefined {
    if (id === null) return undefined;
    const row = get<VerdictRow>("SELECT * FROM verdicts WHERE id = ?", id);
    return row ? toVerdict(row) : undefined;
  }

  function openAsks() {
    return sql.all<OpenAsk & { kind: AskKind }>(
      "SELECT id, kind, project, lane, queued_at AS queuedAt, snoozed_until AS snoozedUntil, taken_back_at AS takenBackAt FROM asks WHERE state = 'open'",
    );
  }

  function focusNow(): string | null {
    return get<{ project: string }>("SELECT project FROM focus WHERE id = 1")?.project ?? null;
  }

  function visibility(): Visibility {
    const paused = sql.all<{ name: string }>("SELECT name FROM projects WHERE paused = 1");
    return { paused: new Set(paused.map((r) => r.name)), focus: focusNow() };
  }

  /** The window of ordinary asks, and the quick asks in their own line. */
  type ViewNow = WindowView & { now: string };

  function windowNow(now: string): ViewNow & { quick: number[] } {
    const open = openAsks();
    const view = computeWindow(open, now, visibility());
    const quick = new Set(open.filter((a) => a.kind === "quick").map((a) => a.id));
    return {
      now,
      places: view.places,
      window: view.window.filter((id) => !quick.has(id)),
      quick: view.window.filter((id) => quick.has(id)),
    };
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
    // Only unanswered asks are counted, through the state index, so the record's size costs nothing.
    const counts = new Map(
      sql
        .all<{ project: string; open: number; held: number }>(
          `SELECT project, SUM(state = 'open') AS open, SUM(state = 'held') AS held
           FROM asks WHERE state IN ('open', 'held') GROUP BY project`,
        )
        .map((r) => [r.project, r]),
    );
    const lastAskAt = (project: string) =>
      get<{ at: string }>(
        "SELECT created_at AS at FROM asks WHERE project = ? ORDER BY id DESC LIMIT 1",
        project,
      )?.at ?? null;
    const iconFields = icons.fieldsByProject();
    // Each project's asks by where they are, in the words the queue uses.
    const places = new Map<string, { inWindow: number; waiting: number; putBack: number }>();
    for (const ask of openAsks()) {
      if (ask.kind !== "ask") continue;
      const place = view.places.get(ask.id);
      const n = places.get(ask.project) ?? { inWindow: 0, waiting: 0, putBack: 0 };
      if (place === "window") n.inWindow++;
      else if (place === "snoozed") n.putBack++;
      else n.waiting++;
      places.set(ask.project, n);
    }
    return rows.map((row) => {
      const c = counts.get(row.name);
      const summary: ProjectSummary = present({
        name: row.name,
        paused: row.paused === 1,
        focused: focus === row.name,
        open: c?.open ?? 0,
        inWindow: places.get(row.name)?.inWindow ?? 0,
        waiting: places.get(row.name)?.waiting ?? 0,
        putBack: places.get(row.name)?.putBack ?? 0,
        held: c?.held ?? 0,
        createdAt: row.created_at,
        lastAskAt: lastAskAt(row.name),
      });
      return { ...summary, ...iconFields.get(row.name) };
    });
  }

  function isUnread(row: AskRow, now: string): boolean {
    if (row.state !== "answered") return false;
    const ago = (ms: number) => new Date(Date.parse(now) - ms).toISOString();
    return !!get(
      "SELECT 1 FROM letters WHERE project = ? AND lane = ? AND acked_at IS NULL AND cancelled_at IS NULL AND ask_id = ? AND kind = 'verdict' AND at < ? AND at > ?",
      row.project,
      row.lane,
      row.id,
      ago(UNREAD_FROM_MS),
      ago(UNREAD_UNTIL_MS),
    );
  }

  function toAsk(row: AskRow, view: ViewNow): Ask {
    const files = sql
      .all<FileRow>("SELECT * FROM ask_files WHERE ask_id = ? ORDER BY idx", row.id)
      .map(toFile);
    const sharing = shares.fieldsFor(row);
    const { id, kind, project, lane, question, state, note, thing, replaces } = row;
    return present({
      id,
      kind,
      project,
      lane,
      question,
      choices: JSON.parse(row.choices) as Choice[],
      multi: row.multi === 1 || undefined,
      files,
      state,
      createdAt: row.created_at,
      queuedAt: row.queued_at,
      note,
      thing,
      place: state === "open" ? view.places.get(id) : null,
      snoozedUntil: row.snoozed_until,
      snoozedBy: snoozedBy(row),
      replaces,
      replacedBy: row.replaced_by,
      returnReason: row.return_reason,
      verdict: verdictById(row.verdict_id),
      favoriteAt: row.favorite_at,
      unread: isUnread(row, view.now) || undefined,
      ...sharing,
    });
  }

  function lastTakenBack(id: number): VerdictRow | undefined {
    return get<VerdictRow>(
      "SELECT * FROM verdicts WHERE ask_id = ? AND taken_back_at IS NOT NULL ORDER BY id DESC LIMIT 1",
      id,
    );
  }

  /** An ask for the person to answer: with the answer they took back, so it is filled in. */
  function toOwnAsk(row: AskRow, view: ViewNow): Ask {
    const ask = toAsk(row, view);
    const back = row.state === "open" ? lastTakenBack(row.id) : undefined;
    return back ? { ...ask, takenBack: toVerdict(back) } : ask;
  }

  /** Whether the lane is told that this answer was taken back. */
  function tellsOf(verdictId: number): boolean {
    return !!get("SELECT 1 FROM letters WHERE kind = 'taken_back' AND verdict_id = ?", verdictId);
  }

  /** The newest ask about the same thing in the lane that the person has or had after this one. */
  function newerTake(row: AskRow): number | undefined {
    if (row.replaced_by !== null) return row.replaced_by;
    if (row.thing === null) return undefined;
    return get<{ id: number }>(
      "SELECT id FROM asks WHERE project = ? AND lane = ? AND thing = ? AND id > ? AND kind != 'fyi' AND state IN ('open', 'held', 'answered') ORDER BY id DESC LIMIT 1",
      row.project,
      row.lane,
      row.thing,
      row.id,
    )?.id;
  }

  function askById(id: number, now: string): Ask {
    return toAsk(askRow(id), windowNow(now));
  }

  function toLetter(row: LetterRow): Letter {
    const { id, project, lane, ask_id: askId, kind, at, reason } = row;
    const { question, thing, choices } = askRow(askId);
    // A letter saying an answer was taken back never carries it, so it is not read as one.
    const verdict = kind === "taken_back" ? undefined : verdictById(row.verdict_id);
    const choiceLabel = row.choice_label;
    const answer = verdict?.answer;
    const listed = JSON.parse(choices) as Choice[];
    const choiceDescription =
      answer?.kind === "choice" ? listed[answer.choice]?.description : undefined;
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
      choiceDescription,
      pickLabels: answer?.kind === "picks" ? pickLabels(listed, answer.picks) : undefined,
      remarks:
        answer && "remarks" in answer && answer.remarks
          ? labelledRemarks(listed, answer.remarks)
          : undefined,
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
        "UPDATE asks SET snoozed_until = NULL, snoozed_by = NULL, queued_at = ? WHERE id = ?",
        row.snoozed_until,
        row.id,
      );
      emitAsk("ask.unsnoozed", now, row.id, row, { by: "time" });
    }
  }

  function addLetter(
    row: AskRow,
    at: string,
    letter: {
      kind: Letter["kind"];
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

  /** The answer as kept: each attached file must have been uploaded, and gets its size and kind. */
  function withAttached(verdict: VerdictInput): VerdictInput {
    if (verdict.kind === "not_now" || !verdict.files) return verdict;
    const files = verdict.files.map((file) => {
      const blob = getBlob(file.blob);
      if (!blob) {
        throw new ShowbyError(
          "missing_blob",
          `The attached file "${file.name}" names blob ${file.blob}, which was never uploaded.`,
          { hint: "Upload the bytes first (PUT /api/blobs/<sha256>), then answer again." },
        );
      }
      return describeAttached(file, blob);
    });
    return { ...verdict, files };
  }

  /** Remarks go on choices the ask has, each once, and never on a quick ask. */
  function checkRemarks(row: AskRow, choices: Choice[], verdict: VerdictInput): void {
    if (!("remarks" in verdict) || !verdict.remarks) return;
    if (row.kind === "quick") {
      throw new ShowbyError("invalid", `Ask ${row.id} is quick, so its choices take no remarks.`);
    }
    const seen = new Set<number>();
    for (const { choice } of verdict.remarks) {
      if (!choices[choice]) {
        throw new ShowbyError(
          "invalid",
          `A remark is on choice ${choice}, but ask ${row.id} has ${choices.length === 0 ? "no choices" : `choices 0 to ${choices.length - 1}`}.`,
        );
      }
      if (seen.has(choice)) {
        throw new ShowbyError("invalid", `Choice ${choice} has more than one remark; give it one.`);
      }
      seen.add(choice);
    }
    verdict.remarks = verdict.remarks.toSorted((x, y) => x.choice - y.choice);
  }

  function checkVerdict(row: AskRow, verdict: VerdictInput): string | undefined {
    const choices = JSON.parse(row.choices) as Choice[];
    const multi = row.multi === 1;
    checkRemarks(row, choices, verdict);
    if (verdict.kind === "picks" || (verdict.kind === "choice" && multi)) {
      // The person may pick several of an ask that takes one: the answer is theirs to give.
      if (verdict.kind === "picks" && (row.kind === "quick" || choices.length < 2)) {
        throw new ShowbyError("invalid", `Ask ${row.id} takes one choice, not several picks.`, {
          hint: 'Answer with { "kind": "choice", "choice": <index> }.',
        });
      }
      if (verdict.kind === "choice") {
        throw new ShowbyError(
          "invalid",
          `Ask ${row.id} takes any number of picks, not one choice.`,
          {
            hint: 'Answer with { "kind": "picks", "picks": [<index>, ...] }.',
          },
        );
      }
      const wrong = verdict.picks.find((pick) => !choices[pick]);
      if (wrong !== undefined) {
        throw new ShowbyError(
          "invalid",
          `Ask ${row.id} has no choice ${wrong}; its choices are 0 to ${choices.length - 1}.`,
        );
      }
      return undefined;
    }
    if (verdict.kind === "choice") {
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

  /** A poster must be an uploaded still of a clip, small and of a type the page shows as a picture. */
  function checkPoster(input: Parsed<"ask">["files"][number], file: TakeFile): string {
    const poster = getBlob(input.poster!);
    if (!poster) {
      throw new ShowbyError(
        "missing_blob",
        `The poster of "${input.name}" names blob ${input.poster}, which was never uploaded.`,
        { hint: "Upload the poster's bytes first (PUT /api/blobs/<sha256>), then ask again." },
      );
    }
    if (file.kind !== "clip") {
      throw new ShowbyError(
        "invalid",
        `"${input.name}" is a ${file.kind}; only a clip has a poster.`,
      );
    }
    const type = POSTER_TYPES.find((each) => each === poster.mime);
    if (!type || poster.size > POSTER_MAX_BYTES) {
      throw new ShowbyError(
        "invalid",
        `The poster of "${input.name}" must be a PNG, JPEG or WebP of at most ${POSTER_MAX_BYTES / 1024} KB.`,
        { hint: "Send the clip without a poster; the page shows it without a thumbnail." },
      );
    }
    return input.poster!;
  }

  /** A page's own files, each uploaded already, as they are kept. */
  function checkParts(input: Parsed<"ask">["files"][number], file: TakeFile): string {
    const { entry, files } = input.parts!;
    if (file.kind !== "page") {
      throw new ShowbyError(
        "invalid",
        `"${input.name}" is a ${file.kind}; only a page brings files of its own.`,
      );
    }
    const paths = [entry, ...files.map((part) => part.path)];
    const twice = paths.find((path, i) => paths.indexOf(path) !== i);
    if (twice !== undefined) {
      throw new ShowbyError("invalid", `"${input.name}" brings two files at "${twice}".`);
    }
    const stored = files.map((part) => {
      const blob = getBlob(part.blob);
      if (!blob) {
        throw new ShowbyError(
          "missing_blob",
          `The file "${part.path}" of "${input.name}" names blob ${part.blob}, which was never uploaded.`,
          { hint: "Upload the bytes first (PUT /api/blobs/<sha256>), then ask again." },
        );
      }
      const mime = part.mime ?? mimeFromName(part.path) ?? blob.mime ?? "application/octet-stream";
      return { path: part.path, blob: part.blob, mime, size: blob.size };
    });
    stored.sort((a, b) => (a.path < b.path ? -1 : 1));
    file.parts = {
      count: stored.length,
      size: stored.reduce((sum, part) => sum + part.size, file.size),
    };
    return JSON.stringify({ entry, files: stored } satisfies StoredParts);
  }

  /**
   * The asks an agent puts back or brings back: those named, each unanswered and within the
   * token's lanes, or the lane's unanswered asks (with `snoozedOnly`, those put back).
   * Anything else refuses the whole call, so nothing changes by half.
   */
  function snoozeTargets(
    actor: Actor,
    input: { ids?: number[]; project?: string; lane?: string },
    doing: string,
    snoozedOnly = false,
  ): AskRow[] {
    if (input.ids === undefined) {
      const place = { project: input.project ?? DEFAULT_PROJECT, lane: input.lane! };
      requireLane(actor, place);
      const rows = sql.all<AskRow>(
        `SELECT * FROM asks WHERE project = ? AND lane = ? AND ${UNANSWERED} AND kind != 'fyi'${snoozedOnly ? " AND snoozed_until IS NOT NULL" : ""} ORDER BY id`,
        place.project,
        place.lane,
      );
      if (rows.length === 0) {
        const pair = `${place.project}/${place.lane}`;
        throw new ShowbyError(
          "conflict",
          `Lane ${pair} has no ${snoozedOnly ? "asks put back" : "unanswered asks"}, so nothing was ${doing}.`,
          {
            hint: `See the lane's asks with: showby status --project ${place.project} --lane ${place.lane}`,
          },
        );
      }
      return rows;
    }
    return [...new Set(input.ids)].map((id) => {
      const row = get<AskRow>("SELECT * FROM asks WHERE id = ?", id);
      // An ask outside the token's lanes is answered as if it did not exist.
      if (!row || !canSeeLane(actor, row)) throw noSuchAsk(id);
      if (row.kind === "fyi") {
        throw new ShowbyError(
          "conflict",
          `Ask ${id} is an fyi: it never enters the window, so it cannot be ${doing}.`,
        );
      }
      if (row.state !== "held") refuseUnlessOpen(row, doing);
      return row;
    });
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
    if (replaced.length > 1) {
      throw new ShowbyError("conflict", "--after and --thing refer to different questions.", {
        hint: "Use just one of them, or name the same question with both.",
      });
    }
    const missed = input.after !== undefined && !replaced.some((r) => r.id === input.after);
    return { rows, replaced, missed };
  }

  function create(
    input: Parsed<"ask">,
    files: TakeFile[],
    brought: Brought,
    made: {
      state: AskState;
      choices: Choice[];
      snoozedUntil: string | null;
      snoozedBy?: "agent" | null;
    },
    replaced: AskRow[],
    warnings: string[],
    now: string,
  ): Output<"ask"> {
    sql.run(
      "INSERT INTO projects (name, paused, created_at) VALUES (?, 0, ?) ON CONFLICT (name) DO NOTHING",
      input.project,
      now,
    );
    const replaces = replaced[0]?.id ?? null;
    // The price column is left from when asks had prices; it is never read.
    const id = sql.all<{ id: number }>(
      `INSERT INTO asks (kind, project, lane, question, note, thing, choices, multi, state, price, created_at, queued_at, snoozed_until, snoozed_by, replaces)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?) RETURNING id`,
      input.kind,
      input.project,
      input.lane,
      input.question,
      input.note ?? null,
      input.thing ?? null,
      JSON.stringify(made.choices),
      input.multi ? 1 : 0,
      made.state,
      now,
      now,
      made.snoozedUntil,
      made.snoozedBy ?? null,
      replaces,
    )[0]!.id;
    for (const f of files) {
      sql.run(
        "INSERT INTO ask_files (ask_id, idx, name, label, blob, size, mime, kind, duration, price, poster, parts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
        id,
        f.index,
        f.name,
        f.label ?? null,
        f.blob,
        f.size,
        f.mime,
        f.kind,
        f.duration ?? null,
        f.poster ?? null,
        brought.get(f.index) ?? null,
      );
    }
    const ids = replaced.map((r) => r.id);
    emitAsk("ask.created", now, id, input, {
      ...(input.kind === "ask" ? {} : { kind: input.kind }),
      question: input.question,
      thing: input.thing,
      replaced: ids,
    });
    for (const old of replaced) {
      sql.run("UPDATE asks SET state = 'superseded', replaced_by = ? WHERE id = ?", id, old.id);
      emitAsk("ask.superseded", now, old.id, old, { replacedBy: id });
    }
    if (made.state === "held") emitAsk("ask.held", now, id, input);
    return {
      ask: askById(id, now),
      replaced: ids,
      warnings,
      projectIcon: icons.status(input.project),
    };
  }

  function postFyi(
    input: Parsed<"ask">,
    files: TakeFile[],
    brought: Brought,
    now: string,
  ): Output<"ask"> {
    if (input.question.length > FYI_MAX_CHARS) {
      throw new ShowbyError(
        "invalid",
        `An fyi is one line of at most ${FYI_MAX_CHARS} characters; this one has ${input.question.length}.`,
        {
          hint: "Say what happened in one short sentence, so a glance takes it in. Show the rest as a file.",
        },
      );
    }
    if (input.note !== undefined || (input.choices?.length ?? 0) > 0 || input.multi) {
      throw new ShowbyError("invalid", "An fyi has no note and no choices: it is only a line.", {
        hint: "To ask the person something, use showby ask.",
      });
    }
    if (input.snoozeUntil !== undefined || input.snoozeMinutes !== undefined) {
      throw new ShowbyError("invalid", "An fyi never enters the window, so it cannot be put back.");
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
    const made = { state: "unseen" as const, choices: [], snoozedUntil: null };
    return create(input, files, brought, made, replaced, warnings, now);
  }

  /** A quick ask's answers, after checking it can be decided in a second or two. */
  function quickChoices(input: Parsed<"ask">, files: TakeFile[]): Choice[] {
    const refuse = (message: string) =>
      new ShowbyError("invalid", message, {
        hint: "If it needs a closer look, ask without --quick.",
      });
    if (input.question.length > QUICK.maxChars) {
      throw refuse(
        `A quick question is at most ${QUICK.maxChars} characters; this one has ${input.question.length}.`,
      );
    }
    if (input.note !== undefined) throw refuse("A quick ask has no note: only the question.");
    if (files.length > 1) {
      throw refuse(`A quick ask shows at most one file; this one has ${files.length}.`);
    }
    const file = files[0];
    if (file && !["picture", "clip", "sound"].includes(file.kind)) {
      throw refuse(`A quick ask shows a picture, a clip or a sound, not a ${file.kind}.`);
    }
    if (file && file.kind !== "picture") {
      if (file.duration === undefined) {
        throw refuse(`The length of "${file.name}" could not be read, so it cannot be quick.`);
      }
      if (file.duration > QUICK.maxSeconds) {
        throw refuse(
          `A quick ${file.kind} is at most ${QUICK.maxSeconds} s; "${file.name}" is ${Math.round(file.duration)} s.`,
        );
      }
    }
    const choices = input.choices ?? [];
    if (choices.length === 0) return QUICK.choices.map((label) => ({ label }));
    if (choices.length !== 2 || choices.some((c) => c.file !== undefined)) {
      throw new ShowbyError(
        "invalid",
        "A quick ask has exactly two choices, or none for Yes and No.",
        {
          hint: "Give two, such as --choice Keep --choice Redo. The first is the right swipe.",
        },
      );
    }
    if (choices.some((c) => c.description !== undefined)) {
      throw refuse("A quick choice has no description: two short words decide it.");
    }
    const long = choices.find((c) => c.label.length > QUICK.maxChoiceChars);
    if (long) {
      throw refuse(
        `A quick choice is at most ${QUICK.maxChoiceChars} characters; "${long.label}" is longer.`,
      );
    }
    return choices;
  }

  /**
   * Refuses an ask that shows a file the person has in front of them already, or saw within the
   * hour: in an ask of the project still waiting, or answered or made in the last hour. What this
   * ask replaces, a withdrawn ask and a returned one do not count, so a re-ask still works.
   */
  function refuseSameFiles(
    input: Parsed<"ask">,
    files: TakeFile[],
    brought: Brought,
    replaced: AskRow[],
    now: string,
  ) {
    if (files.length === 0) return;
    // A page is the same only when the files it brought are too.
    const same = files.map((f) => [f.blob, brought.get(f.index) ?? ""]);
    const since = before(now, REPEAT.filesMinutes);
    const skip = replaced.map((r) => r.id);
    const earlier = get<AskRow & { name: string; answered_at: string | null }>(
      `SELECT a.*, f.name, v.at AS answered_at FROM ask_files f
       JOIN asks a ON a.id = f.ask_id LEFT JOIN verdicts v ON v.id = a.verdict_id
       WHERE (${same.map(() => "(f.blob = ? AND coalesce(f.parts, '') = ?)").join(" OR ")}) AND a.project = ? AND a.kind != 'fyi'
         AND (${UNANSWERED} OR (a.state = 'answered' AND (a.created_at > ? OR v.at > ?)))
         AND a.id NOT IN (${skip.map(() => "?").join(", ")})
       ORDER BY a.id DESC LIMIT 1`,
      ...same.flat(),
      input.project,
      since,
      since,
      ...skip,
    );
    if (!earlier) return;
    const again = "If the person should truly see it again, add --again.";
    const waiting = earlier.state !== "answered";
    const replaceable =
      waiting && earlier.lane === input.lane && earlier.kind === (input.kind ?? "ask");
    throw new ShowbyError(
      "conflict",
      waiting
        ? `"${earlier.name}" is already in ask ${earlier.id}, which is still waiting for the person. Sending the same file twice makes them judge it twice.`
        : `"${earlier.name}" was in ask ${earlier.id}, which the person answered ${minutesAgo(now, earlier.answered_at ?? earlier.created_at)}. Sending the same file twice makes them judge it twice.`,
      {
        hint: replaceable
          ? `To change that ask, replace it: ask again with --after ${earlier.id}. ${again}`
          : waiting
            ? `To ask it differently, withdraw that ask first (showby withdraw ${earlier.id}), then ask again. ${again}`
            : `Read that answer with showby show ${earlier.id} instead of asking again. ${again}`,
      },
    );
  }

  /**
   * Refuses a quick ask that looks like part of a comparison: another quick ask in the lane from
   * the last few minutes names the same thing or asks a question of the same shape. Quick asks
   * are judged one at a time, so their answers cannot say which alternative is better.
   */
  function refuseQuickRun(input: Parsed<"ask">, replaced: AskRow[], now: string) {
    const rows = sql.all<AskRow>(
      `SELECT * FROM asks WHERE project = ? AND lane = ? AND kind = 'quick'
         AND state IN ('open', 'held', 'answered') AND created_at > ? ORDER BY id DESC`,
      input.project,
      input.lane,
      before(now, REPEAT.quickMinutes),
    );
    const twin = rows.find(
      (r) =>
        !replaced.some((x) => x.id === r.id) &&
        ((input.thing !== undefined && r.thing === input.thing) ||
          sameShape(r.question, input.question)),
    );
    if (!twin) return;
    const how =
      input.thing !== undefined && twin.thing === input.thing
        ? `about the same thing, "${twin.thing}"`
        : `a question of the same shape, "${twin.question}"`;
    const withdraw = twin.state === "answered" ? "" : `withdraw ask ${twin.id} and `;
    throw new ShowbyError(
      "conflict",
      `Quick ask ${twin.id} asked ${how}, ${minutesAgo(now, twin.created_at)}. Quick asks are judged one at a time, so a run of them cannot compare alternatives.`,
      {
        hint: `To compare, ${withdraw}send one full ask with each alternative as an option: showby ask "Which ...?" a.mp4 b.mp4 --options --about "what A is" --about "what B is". If this really is a separate gut check, add --again.`,
      },
    );
  }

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

      const brought: Brought = new Map();
      const files = input.files.map((file, index) => {
        const blob = getBlob(file.blob);
        if (!blob) {
          throw new ShowbyError(
            "missing_blob",
            `The file "${file.name}" names blob ${file.blob}, which was never uploaded.`,
            { hint: "Upload the bytes first (PUT /api/blobs/<sha256>), then ask again." },
          );
        }
        const described = describeFile(file, index, blob, kinds);
        if (file.poster !== undefined) described.poster = checkPoster(file, described);
        if (file.parts !== undefined) brought.set(index, checkParts(file, described));
        return described;
      });
      if (input.kind === "fyi") return postFyi(input, files, brought, now);
      const quick = input.kind === "quick";
      const choices = quick ? quickChoices(input, files) : (input.choices ?? []);
      if (input.multi && (quick || choices.length < 2)) {
        throw new ShowbyError(
          "invalid",
          quick
            ? "A quick ask takes one of two answers, never several picks."
            : `An ask that takes several picks needs at least two choices; this one has ${choices.length}.`,
          {
            hint: quick
              ? "Ask without --quick to let the person pick several."
              : "Offer each option with --choice, or each file with --options.",
          },
        );
      }
      const none = quick
        ? undefined
        : choices.find((c) =>
            NONE_LABELS.has(
              c.label
                .trim()
                .toLowerCase()
                .replace(/[\s.!?,;:]+$/, ""),
            ),
          );
      if (none) {
        throw new ShowbyError(
          "invalid",
          `Choice "${none.label}" is an answer Showby already gives: the person can always press "None of these". Leave it out. If it means something else, say so in its label, as in "No border".`,
        );
      }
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
      // Quick asks and ordinary asks never replace each other, and each kind has its own limit.
      const {
        rows: unanswered,
        replaced,
        missed,
      } = inLane(input, `${UNANSWERED} AND kind = '${quick ? "quick" : "ask"}'`);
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

      if (!input.again) {
        refuseSameFiles(input, files, brought, replaced, now);
        if (quick) refuseQuickRun(input, replaced, now);
      }

      const limit = quick ? settings.quickLimit : settings.laneLimit;
      if (unanswered.length - replaced.length >= limit) {
        const key = quick ? "quickLimit" : "laneLimit";
        throw new ShowbyError(
          "lane_full",
          `Lane ${input.project}/${input.lane} already has ${unanswered.length} unanswered ${quick ? "quick " : ""}asks (${unanswered.map((r) => r.id).join(", ")}), its limit of ${limit}.`,
          {
            hint:
              input.thing === undefined
                ? `Name what the ask is about with --thing NAME: asking again about the same thing replaces the earlier ask instead of adding one. Or withdraw an ask that matters less: showby withdraw ID. The person can raise the limit with: showby settings set ${key} N`
                : `Withdraw an ask that matters less (showby withdraw ID), or replace one with --after ID. The person can raise the limit with: showby settings set ${key} N`,
          },
        );
      }

      const held = settings.heldLanes.some((p) =>
        matchesPattern(p, `${input.project}/${input.lane}`),
      );
      // A replacement keeps the "not now" given to what it replaces, and who gave it; an ask made
      // already put back waits until its own time, or the later of the two.
      const kept = replaced.find((r) => r.snoozed_until !== null && r.snoozed_until > now);
      const own =
        input.snoozeUntil === undefined && input.snoozeMinutes === undefined
          ? undefined
          : snoozeTime({ until: input.snoozeUntil, minutes: input.snoozeMinutes }, now);
      const snooze =
        own !== undefined && (kept === undefined || own > kept.snoozed_until!)
          ? { snoozedUntil: own, snoozedBy: "agent" as const }
          : {
              snoozedUntil: kept?.snoozed_until ?? null,
              snoozedBy: kept?.snoozed_by === "agent" ? ("agent" as const) : null,
            };
      const state = held ? "held" : "open";
      const made = { state, choices, ...snooze } as const;
      return create(input, files, brought, made, replaced, warnings, now);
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
      emitAsk("ask.withdrawn", now, row.id, row);
      return askById(row.id, now);
    },

    inbox(actor, input, now) {
      requireLane(actor, input);
      const params: SqlValue[] = [input.project, input.lane];
      let query =
        "SELECT * FROM letters WHERE project = ? AND lane = ? AND acked_at IS NULL AND cancelled_at IS NULL";
      if (input.ask !== undefined) {
        query += " AND ask_id = ?";
        params.push(input.ask);
      }
      const letters = sql.all<LetterRow>(`${query} ORDER BY id`, ...params).map(toLetter);
      if (input.ask !== undefined) return { letters };
      const read = sql.all<{ askId: number; readAt: string }>(
        "SELECT ask_id AS askId, acked_at AS readAt FROM letters WHERE project = ? AND lane = ? AND acked_at > ? AND cancelled_at IS NULL AND kind != 'taken_back' AND NOT EXISTS (SELECT 1 FROM verdicts v WHERE v.id = verdict_id AND v.taken_back_at IS NOT NULL) ORDER BY acked_at DESC, id DESC LIMIT 20",
        input.project,
        input.lane,
        new Date(Date.parse(now) - READ_LATELY_MS).toISOString(),
      );
      return read.length > 0 ? { letters, read } : { letters };
    },

    ack(actor, input, now) {
      let acked = 0;
      for (const id of new Set(input.ids)) {
        const row = get<LetterRow>("SELECT * FROM letters WHERE id = ?", id);
        // A letter outside the token's lanes is skipped as if it did not exist.
        if (!row || !canSeeLane(actor, row) || row.acked_at !== null) continue;
        sql.run("UPDATE letters SET acked_at = ? WHERE id = ?", now, id);
        acked++;
        // Taken back after it was printed and before this: it was read after all, so its lane is told.
        if (row.cancelled_at !== null) {
          addLetter(askRow(row.ask_id), now, {
            kind: "taken_back",
            verdictId: opt(row.verdict_id),
          });
        }
      }
      return { acked };
    },

    handOver(actor, input, now) {
      const standing: number[] = [];
      for (const id of new Set(input.ids)) {
        const row = get<LetterRow>("SELECT * FROM letters WHERE id = ?", id);
        if (!row || !canSeeLane(actor, row) || row.cancelled_at !== null) continue;
        const taken = verdictById(row.kind === "verdict" ? row.verdict_id : null)?.takenBackAt;
        if (taken !== undefined) continue;
        sql.run("UPDATE letters SET handed_at = coalesce(handed_at, ?) WHERE id = ?", now, id);
        standing.push(id);
      }
      return { standing };
    },

    reopened(actor) {
      const rows = sql.all<AskRow>(
        "SELECT * FROM asks WHERE id IN (SELECT ask_id FROM verdicts WHERE taken_back_at IS NOT NULL) ORDER BY id",
      );
      const asks = rows
        .filter((row) => canSeeLane(actor, row))
        .map((row) => ({
          id: row.id,
          project: row.project,
          lane: row.lane,
          open: row.state === "open",
          unread: sql
            .all<{ id: number }>(
              "SELECT id FROM letters WHERE ask_id = ? AND acked_at IS NULL AND cancelled_at IS NULL ORDER BY id",
              row.id,
            )
            .map((letter) => letter.id),
        }))
        .filter((ask) => ask.open || ask.unread.length > 0);
      return { asks };
    },

    queue(_actor, _input, now) {
      const view = windowNow(now);
      const window = view.window.map((id) => toOwnAsk(askRow(id), view));
      let snoozed = 0;
      let paused = 0;
      for (const ask of openAsks()) {
        if (ask.kind !== "ask") continue;
        const place = view.places.get(ask.id);
        if (place === "snoozed") snoozed++;
        else if (place === "paused") paused++;
      }
      return {
        window,
        snoozed,
        paused,
        held: countState("held"),
        fyi: countState("unseen"),
        quick: view.quick.length,
        focus: focusNow(),
        ...OLD_READERS.queue,
      };
    },

    quick(_actor, _input, now) {
      const view = windowNow(now);
      return { asks: view.quick.map((id) => toOwnAsk(askRow(id), view)) };
    },

    seeFyis(_actor, input, now) {
      const rows = sql.all<AskRow>(
        "SELECT * FROM asks WHERE state = 'unseen' AND id <= ? AND project = coalesce(?, project) AND lane = coalesce(?, lane) ORDER BY id",
        input?.through ?? Number.MAX_SAFE_INTEGER,
        input?.project ?? null,
        input?.lane ?? null,
      );
      for (const row of rows) {
        sql.run("UPDATE asks SET state = 'seen' WHERE id = ?", row.id);
        emitAsk("ask.seen", now, row.id, row);
      }
      return { seen: rows.length };
    },

    answer(_actor, input, now) {
      const row = askRow(input.id);
      refuseUnlessOpen(row, "answered");
      const verdict = input.verdict;
      if (verdict.kind === "not_now") {
        const until = addMinutes(now, verdict.minutes ?? loadSettings().notNowMinutes);
        sql.run(
          "UPDATE asks SET snoozed_until = ?, snoozed_by = NULL, taken_back_at = NULL WHERE id = ?",
          until,
          row.id,
        );
        emitAsk("ask.snoozed", now, row.id, row, { until, by: "person" });
        return askById(row.id, now);
      }
      const choiceLabel = checkVerdict(row, verdict);
      if (verdict.kind === "picks") verdict.picks = inOrder(verdict.picks);
      // The views standing now, only when the person chose to send them; never part of the answer.
      const views = input.withViews ? shares.viewsFor(row.id) : [];
      const verdictId = sql.all<{ id: number }>(
        "INSERT INTO verdicts (ask_id, at, answer, views) VALUES (?, ?, ?, ?) RETURNING id",
        row.id,
        now,
        JSON.stringify(withAttached(verdict)),
        views.length > 0 ? JSON.stringify(views) : null,
      )[0]!.id;
      sql.run(
        "UPDATE asks SET state = 'answered', verdict_id = ?, snoozed_until = NULL, snoozed_by = NULL, taken_back_at = NULL WHERE id = ?",
        verdictId,
        row.id,
      );
      addLetter(row, now, { kind: "verdict", verdictId, choiceLabel });
      emitAsk("ask.answered", now, row.id, row, { verdict, choiceLabel });
      return askById(row.id, now);
    },

    takeBack(_actor, input, now) {
      const row = askRow(input.id);
      const last = lastTakenBack(row.id);
      // Pressed twice, or on two devices: the answer is already taken back.
      if (row.state === "open" && last && (input.verdict ?? last.id) === last.id) {
        return { ask: toOwnAsk(row, windowNow(now)), told: tellsOf(last.id) };
      }
      if (row.state !== "answered" || row.verdict_id === null) {
        const why =
          row.kind === "fyi"
            ? "it is an fyi, which has no answer"
            : row.state === "answered"
              ? "it has no answer"
              : `it is ${row.state}, not answered`;
        throw new ShowbyError("conflict", `Ask ${row.id} has no answer to take back: ${why}.`, {
          replacedBy: opt(row.replaced_by),
        });
      }
      if (input.verdict !== undefined && input.verdict !== row.verdict_id) {
        throw new ShowbyError(
          "conflict",
          `Ask ${row.id} was answered again since, so the older answer is not the one to take back.`,
          { hint: `Open ask ${row.id} in the Record to take back its newest answer.` },
        );
      }
      const newer = newerTake(row);
      if (newer !== undefined) {
        throw new ShowbyError(
          "superseded",
          `Ask ${row.id} has a newer version, ask ${newer}, so it does not come back.`,
          { hint: `Answer ask ${newer} instead.`, replacedBy: newer },
        );
      }
      const verdictId = row.verdict_id;
      const letter = get<LetterRow>(
        "SELECT * FROM letters WHERE ask_id = ? AND kind = 'verdict' AND verdict_id = ?",
        row.id,
        verdictId,
      );
      const told = letter !== undefined && (letter.acked_at !== null || letter.handed_at !== null);
      sql.run("UPDATE verdicts SET taken_back_at = ? WHERE id = ?", now, verdictId);
      sql.run(
        "UPDATE asks SET state = 'open', verdict_id = NULL, taken_back_at = ? WHERE id = ?",
        now,
        row.id,
      );
      // Out of the inbox either way: the lane that saw it gets a letter saying so in its place.
      if (letter?.acked_at === null) {
        sql.run(
          told
            ? "UPDATE letters SET acked_at = ? WHERE id = ?"
            : "UPDATE letters SET cancelled_at = ? WHERE id = ?",
          now,
          letter.id,
        );
      }
      if (told) addLetter(row, now, { kind: "taken_back", verdictId });
      emitAsk("ask.taken_back", now, row.id, row, { told });
      return { ask: toOwnAsk(askRow(row.id), windowNow(now)), told };
    },

    favorite(_actor, input, now) {
      const row = askRow(input.id);
      if ((row.favorite_at !== null) !== input.on) {
        sql.run("UPDATE asks SET favorite_at = ? WHERE id = ?", input.on ? now : null, row.id);
        emitAsk("ask.favorite", now, row.id, row, { on: input.on });
      }
      return askById(row.id, now);
    },

    unsnooze(_actor, input, now) {
      const row = askRow(input.id);
      refuseUnlessOpen(row, "brought back");
      if (row.snoozed_until === null) {
        throw new ShowbyError("conflict", `Ask ${row.id} is not snoozed.`);
      }
      sql.run(
        "UPDATE asks SET snoozed_until = NULL, snoozed_by = NULL, queued_at = ? WHERE id = ?",
        now,
        row.id,
      );
      emitAsk("ask.unsnoozed", now, row.id, row, { by: "person" });
      return askById(row.id, now);
    },

    snoozeAsks(actor, input, now) {
      const until = snoozeTime(input, now);
      const asks: Ask[] = [];
      const left: { ask: Ask; why: string }[] = [];
      for (const row of snoozeTargets(actor, input, "put back")) {
        const persons = row.snoozed_until !== null && row.snoozed_by !== "agent";
        // The person's own snooze is theirs: an agent may only make it later.
        if (persons && row.snoozed_until! >= until) {
          const why = `the person put it back until ${row.snoozed_until} themselves, which is later, so it stays theirs`;
          left.push({ ask: askById(row.id, now), why });
          continue;
        }
        sql.run(
          "UPDATE asks SET snoozed_until = ?, snoozed_by = ?, taken_back_at = NULL WHERE id = ?",
          until,
          persons ? null : "agent",
          row.id,
        );
        emitAsk("ask.snoozed", now, row.id, row, { until, by: "agent" });
        asks.push(askById(row.id, now));
      }
      return { asks, left };
    },

    unsnoozeAsks(actor, input, now) {
      const asks: Ask[] = [];
      const left: { ask: Ask; why: string }[] = [];
      for (const row of snoozeTargets(actor, input, "brought back", true)) {
        const why =
          row.snoozed_until === null
            ? "it is not put back"
            : row.snoozed_by !== "agent"
              ? "the person put it back themselves; only they bring it back early"
              : undefined;
        if (why) {
          left.push({ ask: askById(row.id, now), why });
          continue;
        }
        sql.run(
          "UPDATE asks SET snoozed_until = NULL, snoozed_by = NULL, queued_at = ? WHERE id = ?",
          now,
          row.id,
        );
        emitAsk("ask.unsnoozed", now, row.id, row, { by: "agent" });
        asks.push(askById(row.id, now));
      }
      return { asks, left };
    },

    setDuration(_actor, input, now) {
      const row = askRow(input.id);
      const file = get<FileRow>(
        "SELECT * FROM ask_files WHERE ask_id = ? AND idx = ?",
        row.id,
        input.index,
      );
      if (!file) throw new ShowbyError("not_found", `Ask ${row.id} has no file ${input.index}.`);
      sql.run(
        "UPDATE ask_files SET duration = ? WHERE ask_id = ? AND idx = ?",
        input.duration,
        row.id,
        input.index,
      );
      return askById(row.id, now);
    },

    shareAsk(actor, input, now) {
      const row = askRow(input.id);
      // Anything that reached the person can be shown to a friend, whatever became of it since.
      if (row.state === "held" || row.state === "returned") {
        throw new ShowbyError("conflict", `Ask ${row.id} cannot be shared: it is ${row.state}.`);
      }
      return shares.handlers.shareAsk(input, now, parentOf(actor));
    },

    revokeShare: (_actor, input, now) => shares.handlers.revokeShare(input, now),
    sharedAsk: (actor) => shares.handlers.sharedAsk(actor),
    giveOpinion: (actor, input, now) => shares.handlers.giveOpinion(actor, input, now),
    takeBackOpinion: (actor, _input, now) => shares.handlers.takeBackOpinion(actor, now),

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
      const change = question === row.question ? {} : { question, was: row.question };
      emitAsk("ask.released", now, row.id, row, change);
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
      emitAsk("ask.returned", now, row.id, row, { reason: input.reason });
      return askById(row.id, now);
    },

    getAsk(actor, input, now) {
      const ask = askById(input.id, now);
      const verdicts = sql
        .all<VerdictRow>("SELECT * FROM verdicts WHERE ask_id = ? ORDER BY id", ask.id)
        .map(toVerdict);
      const events = sql.all<EventRow>(
        "SELECT * FROM events WHERE ask_id = ? ORDER BY seq",
        ask.id,
      );
      // An answer taken back is the person's own slip: who only reads the record sees that there
      // was one, never what it said.
      const person = permits("answer", actor.scopes);
      const lastBack = events.findLast((event) => event.type === "ask.taken_back")?.seq ?? 0;
      const history = events.map(({ seq, at, type, data }) =>
        present({
          seq,
          at,
          type,
          data:
            data === null || (!person && type === "ask.answered" && seq < lastBack)
              ? null
              : JSON.parse(data),
        }),
      );
      const takes = [ask.id];
      for (let back = ask.replaces; back !== undefined && !takes.includes(back);) {
        takes.unshift(back);
        back = opt(askRow(back).replaces);
      }
      for (let next = ask.replacedBy; next !== undefined && !takes.includes(next);) {
        takes.push(next);
        next = opt(askRow(next).replaced_by);
      }
      return present({
        ask,
        verdicts: person ? verdicts : verdicts.filter((each) => each.takenBackAt === undefined),
        newer: ask.state === "answered" ? newerTake(askRow(ask.id)) : undefined,
        history,
        takes,
        hall: hall.markFor(ask.id),
      });
    },

    listAsks(actor, input, now) {
      const where: string[] = [];
      const params: SqlValue[] = [];
      const favorites = input?.favorites === true;
      if (favorites) {
        if (!permits("answer", actor.scopes)) {
          throw new ShowbyError("forbidden", "Only the person's own devices list favorites.");
        }
        where.push("favorite_at IS NOT NULL");
      }
      for (const [key, test] of [
        ["project", "project = ?"],
        ["lane", "lane = ?"],
        ["state", "state = ?"],
        ["kind", "kind = ?"],
        ["thing", "thing = ?"],
        // Favorites page by when each was made one, so the cursor is that ask's place in the order.
        [
          "before",
          favorites
            ? "(favorite_at, id) < (SELECT favorite_at, id FROM asks WHERE id = ?)"
            : "id < ?",
        ],
      ] as const) {
        const value = input?.[key];
        if (value === undefined) continue;
        where.push(test);
        params.push(value);
      }
      for (const word of searchWords(input?.search)) {
        where.push(SEARCH_MATCH);
        params.push(
          ...Array<string>(SEARCH_SLOTS).fill(word),
          Number(/^#?(\d+)$/.exec(word)?.[1] ?? 0),
        );
      }
      const limit = input?.limit ?? 50;
      const rows = sql.all<AskRow>(
        `SELECT * FROM asks ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${favorites ? "favorite_at DESC, " : ""}id DESC LIMIT ?`,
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
        // So the window never empties because both were set: the last thing done wins.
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
      return { ...loadSettings(), ...OLD_READERS.settings };
    },

    putSettings(actor, input, now) {
      const merged = parse(SettingsSchema, mergeSettings(loadSettings(), input));
      sql.run(
        "INSERT INTO settings (id, value) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET value = excluded.value",
        JSON.stringify(merged),
      );
      // Who changed it, so the record shows it if that device is later thrown out.
      emit("settings.changed", now, {
        data: { changed: Object.keys(input), by: parentOf(actor) },
      });
      return { ...merged, ...OLD_READERS.settings };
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
      const deleted = sql.all("DELETE FROM themes WHERE id = ? RETURNING id", input.id).length > 0;
      if (deleted) emit("theme.changed", now, { data: { id: input.id, deleted: true } });
      return { deleted };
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
      sql.run("DELETE FROM plugin_files WHERE plugin_id = ?", input.id);
      const deleted = sql.all("DELETE FROM plugins WHERE id = ? RETURNING id", input.id).length > 0;
      if (deleted) emit("plugin.changed", now, { data: { id: input.id, deleted: true } });
      return { deleted };
    },

    listTokens() {
      const rows = sql
        .all<TokenRow>("SELECT * FROM tokens WHERE revoked_at IS NULL ORDER BY id")
        .filter((row) => devices.methods.tokenLive(row.id));
      return { tokens: rows.map(describedToken) };
    },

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
      const gone = sql.all(
        "DELETE FROM push_devices WHERE endpoint = ? RETURNING id",
        input.endpoint,
      );
      return { removed: gone.length > 0 };
    },

    listPushDevices() {
      const rows = sql.all<PushRow>("SELECT * FROM push_devices ORDER BY id");
      return { devices: rows.map(toPushDevice) };
    },

    removePushDevice(_actor, input) {
      const gone = sql.all("DELETE FROM push_devices WHERE id = ? RETURNING id", input.id);
      return { removed: gone.length > 0 };
    },

    pushLog(_actor, input) {
      const rows = sql.all<PushLogRow>(
        "SELECT * FROM push_log ORDER BY id DESC LIMIT ?",
        input?.limit ?? PUSH_LOG_KEEP,
      );
      return { entries: rows.map(toPushLogEntry) };
    },

    // The core cannot send: it says whether a live device exists, and the server sends.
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
    ...maps.handlers,
    ...hall.handlers,
    ...devices.handlers,
  };

  const core = {
    ...devices.methods,
    openShare: shares.openShare,
    guest: shares.guest,

    migrate() {
      migrate(sql);
    },

    // One statement each is atomic, so these need no transaction.
    registerBlob(record: BlobRecord) {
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
    },

    getBlob,

    authenticate(secret: string) {
      if (!secret.startsWith(TOKEN_PREFIX)) return null;
      return sql.transaction(() => {
        const row = get<TokenRow>(
          "SELECT * FROM tokens WHERE secret_hash = ? AND revoked_at IS NULL",
          sha256Hex(secret),
        );
        // A token made by a device works only while nothing above it was thrown out.
        if (!row || !devices.methods.tokenLive(row.id)) return null;
        const now = iso();
        if (!row.last_used_at || Date.parse(now) - Date.parse(row.last_used_at) >= TOUCH_MS) {
          sql.run("UPDATE tokens SET last_used_at = ? WHERE id = ?", now, row.id);
        }
        const { project, lane } = row;
        return present({
          scopes: JSON.parse(row.scopes) as Scope[],
          tokenId: row.id,
          project,
          lane,
        });
      });
    },

    /** A clip's still, with its sniffed type, for its thumbnail. */
    posterBlob(askId: number, index: number) {
      return (
        get<{ blob: string; mime: string; size: number }>(
          `SELECT f.poster AS blob, b.mime, b.size FROM ask_files f JOIN blobs b ON b.sha256 = f.poster
           WHERE f.ask_id = ? AND f.idx = ?`,
          askId,
          index,
        ) ?? null
      );
    },

    /**
     * A file attached to an answer, with the lane its ask is in. A token that may only ask reaches
     * the answers of its own lanes; one that may answer, review or watch reaches every answer.
     */
    answerFileBlob(actor: Actor, verdictId: number, index: number) {
      const row = get<{ answer: string; ask_id: number; project: string; lane: string }>(
        `SELECT v.answer, v.ask_id, a.project, a.lane FROM verdicts v JOIN asks a ON a.id = v.ask_id
         WHERE v.id = ?`,
        verdictId,
      );
      if (!row) return null;
      const reader = actor.scopes.some((s) => s === "answer" || s === "review" || s === "watch");
      if (!reader && !canSeeLane(actor, row)) return null;
      const answer = JSON.parse(row.answer) as VerdictInput;
      const file = answer.kind === "not_now" ? undefined : answer.files?.[index];
      const blob = file && getBlob(file.blob);
      if (!file || !blob) return null;
      const mime = file.mime ?? blob.mime ?? "application/octet-stream";
      return { blob: file.blob, mime, name: file.name, size: blob.size, askId: row.ask_id };
    },

    fileBlob(askId: number, index: number) {
      return (
        get<{ blob: string; mime: string; name: string; size: number }>(
          "SELECT blob, mime, name, size FROM ask_files WHERE ask_id = ? AND idx = ?",
          askId,
          index,
        ) ?? null
      );
    },

    /** The files a page brought with it, or null for a page that is one file. */
    pageParts(askId: number, index: number): StoredParts | null {
      const row = get<{ parts: string | null }>(
        "SELECT parts FROM ask_files WHERE ask_id = ? AND idx = ?",
        askId,
        index,
      );
      return row?.parts ? (JSON.parse(row.parts) as StoredParts) : null;
    },

    /** What the server made of a page to open it, by the page's content. */
    laidPage(key: string): string | null {
      return get<{ laid: string }>("SELECT laid FROM laid_pages WHERE key = ?", key)?.laid ?? null;
    },

    saveLaidPage(key: string, laid: string) {
      sql.run(
        "INSERT INTO laid_pages (key, laid) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET laid = excluded.laid",
        key,
        laid,
      );
    },

    /** Whether a friend's link still works. */
    shareLive: (id: number) => shares.whyEnded(id) === null,

    /** An ask in the hall of fame: any signed-in caller may read its files. */
    inHall: hall.has,

    projectIconBlob: icons.iconFile,
    mapFileBlob: maps.mapFile,
    backdropBlob: backdrops.backdropFile,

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

    setPrivate(key: string, value: string | null) {
      if (value === null) sql.run("DELETE FROM private WHERE key = ?", key);
      else {
        sql.run(
          "INSERT INTO private (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          key,
          value,
        );
      }
    },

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

    /** Friends' views standing now, for the notifier. */
    standingViews: shares.standingViews,

    pushTarget(endpoint: string) {
      const row = pushRow(endpoint);
      return row ? { ...toPushTarget(row), failed: row.failed_at !== null } : null;
    },

    /** What the push service said: "sent" records the time, "gone" marks the device failed. */
    recordPush(id: number, outcome: "sent" | "gone") {
      const column = outcome === "sent" ? "last_sent_at" : "failed_at";
      sql.run(`UPDATE push_devices SET ${column} = ? WHERE id = ?`, iso(), id);
    },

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
      // A friend's page may call only the guest operations, and nobody else may call those.
      if (actor.shareId !== undefined && operation.scope !== GUEST) {
        throw new ShowbyError("unauthorized", "This Showby needs a token.");
      }
      if (operation.scope === GUEST && actor.shareId === undefined) {
        throw new ShowbyError("forbidden", `Only a shared link's page may call ${name}.`);
      }
      requireScope(actor, operation.scope, name);
      const parsed = parse(operation.input as Parameters<typeof parse>[0], input);
      // A guest's page names its link; a call meant for another link never lands on this one.
      const named = (parsed as { share?: number } | undefined)?.share;
      if (named !== undefined && named !== actor.shareId) {
        throw new ShowbyError("unauthorized", "This page shows a question only from its link.", {
          hint: "Open the link you were sent again.",
        });
      }
      const output = sql.transaction(() => {
        // Checked again atomically with the write, so nothing outlives a sign-out or revocation.
        if (actor.shareId !== undefined) {
          const ended = shares.whyEnded(actor.shareId);
          if (ended) throw ended;
        } else devices.methods.requireLive(actor);
        const now = iso();
        wakeSnoozed(now);
        return handler(actor, parsed, now);
      });
      // Friends' views are the person's: they reach an agent only as views sent with an answer.
      return actor.shareId !== undefined || permits("answer", actor.scopes)
        ? output
        : withoutViews(output);
    };
  }

  return Object.assign(core, operations as Operations);
}

const PERSON_ONLY = new Set(["takenBack", "opinions", "shares", "sharedBefore", "favoriteAt"]);
/** Events only the person reads: their favorites are their own bookmarks. */
const PERSON_EVENTS = new Set(["ask.favorite"]);
const SHARING_EVENTS = new Set([
  "ask.shared",
  "ask.unshared",
  "ask.opinion",
  "ask.opinion_removed",
]);

/** An output with every friend's name, link and view taken out of where they sit: each ask it
 * holds (alone, in a list, or in an ask's detail) and the data of each sharing event. An answer's
 * value and other free data are never looked in. */
function withoutViews(output: unknown): unknown {
  if (!isPlain(output)) return output;
  if ("question" in output && "choices" in output) return askWithoutViews(output);
  const kept = { ...output };
  if (isPlain(output.ask)) kept.ask = askWithoutViews(output.ask);
  if (Array.isArray(output.asks)) kept.asks = output.asks.map(askWithoutViews);
  if (Array.isArray(output.entries)) {
    kept.entries = output.entries.map((each: unknown) =>
      isPlain(each) && isPlain(each.ask) ? { ...each, ask: askWithoutViews(each.ask) } : each,
    );
  }
  for (const key of ["events", "history"]) {
    const list = output[key];
    if (Array.isArray(list)) {
      kept[key] = list
        .filter((event: unknown) => !(isPlain(event) && PERSON_EVENTS.has(event.type as string)))
        .map(eventWithoutViews);
    }
  }
  return kept;
}

function askWithoutViews(ask: Record<string, unknown>): Record<string, unknown> {
  const kept = { ...ask };
  for (const key of PERSON_ONLY) delete kept[key];
  return kept;
}

function eventWithoutViews(event: Record<string, unknown>): Record<string, unknown> {
  if (!SHARING_EVENTS.has(event.type as string)) return event;
  const { data: _data, ...kept } = event;
  return kept;
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
