// Add a new migration at the end; never change one that has shipped.
import { DEVICE_TABLES, DEVICE_TABLES_ENDED, DEVICE_TABLES_TREE } from "./devices.ts";
import { ICON_TABLES } from "./icons.ts";
import { BACKDROP_TABLES } from "./backdrops.ts";
import type { Sql } from "./ports.ts";
import { SHARE_TABLES } from "./shares.ts";
import { MAP_TABLES } from "./maps.ts";
import { HALL_TABLES } from "./hall.ts";

type Step = string | ((sql: Sql) => void);

/** Splits "<project>/<lane>" at its first slash when a usable project comes before it; else it stays a lane of default. */
const SPLITS = (column: string) =>
  `instr(${column}, '/') > 1 AND instr(${column}, '/') <= 101 AND instr(${column}, '/') < length(${column}) AND instr(substr(${column}, 1, instr(${column}, '/') - 1), '*') = 0 AND trim(substr(${column}, 1, instr(${column}, '/') - 1)) = substr(${column}, 1, instr(${column}, '/') - 1)`;
const PROJECT_OF = (column: string) => `substr(${column}, 1, instr(${column}, '/') - 1)`;
const LANE_OF = (column: string) => `substr(${column}, instr(${column}, '/') + 1)`;

/** A held-lane pattern without a slash matched asks that now belong to default, so it gains "default/". */
function migrateHeldLanes(sql: Sql) {
  const row = sql.all<{ value: string }>("SELECT value FROM settings WHERE id = 1")[0];
  if (!row) return;
  const settings = JSON.parse(row.value) as { heldLanes?: unknown };
  if (!Array.isArray(settings.heldLanes)) return;
  settings.heldLanes = settings.heldLanes.map((pattern: unknown) =>
    typeof pattern === "string" && !pattern.includes("/") && !/^\*+$/.test(pattern)
      ? `default/${pattern}`
      : pattern,
  );
  sql.run("UPDATE settings SET value = ? WHERE id = 1", JSON.stringify(settings));
}

/** `laneFront` and `laneWaiting` become one `laneLimit`, their sum. */
function migrateLaneLimit(sql: Sql) {
  const row = sql.all<{ value: string }>("SELECT value FROM settings WHERE id = 1")[0];
  if (!row) return;
  const { laneFront, laneWaiting, ...settings } = JSON.parse(row.value) as Record<string, unknown>;
  if (laneFront === undefined && laneWaiting === undefined) return;
  const front = typeof laneFront === "number" ? laneFront : 1;
  const waiting = typeof laneWaiting === "number" ? laneWaiting : 3;
  settings.laneLimit = front + waiting;
  sql.run("UPDATE settings SET value = ? WHERE id = 1", JSON.stringify(settings));
}

/** The window and prices are gone, so their settings are dropped. */
function dropTimeBudget(sql: Sql) {
  const row = sql.all<{ value: string }>("SELECT value FROM settings WHERE id = 1")[0];
  if (!row) return;
  const { windowSeconds, price, ...settings } = JSON.parse(row.value) as Record<string, unknown>;
  if (windowSeconds === undefined && price === undefined) return;
  sql.run("UPDATE settings SET value = ? WHERE id = 1", JSON.stringify(settings));
}

const MIGRATIONS: Step[][] = [
  [
    `CREATE TABLE asks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lane TEXT NOT NULL,
      question TEXT NOT NULL,
      note TEXT,
      thing TEXT,
      choices TEXT NOT NULL,
      state TEXT NOT NULL,
      price REAL NOT NULL,
      created_at TEXT NOT NULL,
      queued_at TEXT NOT NULL,
      snoozed_until TEXT,
      replaces INTEGER,
      replaced_by INTEGER,
      return_reason TEXT,
      verdict_id INTEGER
    )`,
    `CREATE INDEX asks_lane_state ON asks (lane, state)`,
    `CREATE INDEX asks_state ON asks (state)`,
    `CREATE INDEX asks_thing ON asks (thing)`,
    `CREATE TABLE ask_files (
      ask_id INTEGER NOT NULL,
      idx INTEGER NOT NULL,
      name TEXT NOT NULL,
      label TEXT,
      blob TEXT NOT NULL,
      size INTEGER NOT NULL,
      mime TEXT NOT NULL,
      kind TEXT NOT NULL,
      duration REAL,
      price REAL NOT NULL,
      PRIMARY KEY (ask_id, idx)
    )`,
    `CREATE TABLE verdicts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ask_id INTEGER NOT NULL,
      at TEXT NOT NULL,
      answer TEXT NOT NULL
    )`,
    `CREATE INDEX verdicts_ask ON verdicts (ask_id)`,
    `CREATE TABLE letters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lane TEXT NOT NULL,
      ask_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      verdict_id INTEGER,
      choice_label TEXT,
      reason TEXT,
      at TEXT NOT NULL,
      acked_at TEXT
    )`,
    `CREATE INDEX letters_lane ON letters (lane, acked_at)`,
    `CREATE TABLE events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      type TEXT NOT NULL,
      ask_id INTEGER,
      lane TEXT,
      data TEXT
    )`,
    `CREATE INDEX events_ask ON events (ask_id)`,
    `CREATE TABLE blobs (
      sha256 TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      mime TEXT,
      duration REAL
    )`,
    `CREATE TABLE settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      value TEXT NOT NULL
    )`,
    `CREATE TABLE themes (
      id TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
    `CREATE TABLE plugins (
      id TEXT PRIMARY KEY,
      manifest TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      installed_at TEXT NOT NULL
    )`,
    `CREATE TABLE plugin_files (
      plugin_id TEXT NOT NULL,
      path TEXT NOT NULL,
      blob TEXT NOT NULL,
      size INTEGER NOT NULL,
      mime TEXT NOT NULL,
      PRIMARY KEY (plugin_id, path)
    )`,
    `CREATE TABLE tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      scopes TEXT NOT NULL,
      lane TEXT,
      secret_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT
    )`,
  ],
  [
    `CREATE TABLE push_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      label TEXT NOT NULL,
      scopes TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_sent_at TEXT,
      failed_at TEXT
    )`,
    `CREATE TABLE private (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
  ],
  // Projects. Existing lanes split at their first slash, as "showby/main" was the habit.
  [
    `CREATE TABLE projects (
      name TEXT PRIMARY KEY,
      paused INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE focus (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      project TEXT NOT NULL
    )`,
    `ALTER TABLE asks ADD COLUMN project TEXT NOT NULL DEFAULT 'default'`,
    `UPDATE asks SET project = ${PROJECT_OF("lane")}, lane = ${LANE_OF("lane")} WHERE ${SPLITS("lane")}`,
    `DROP INDEX asks_lane_state`,
    `CREATE INDEX asks_project_lane_state ON asks (project, lane, state)`,
    `ALTER TABLE letters ADD COLUMN project TEXT NOT NULL DEFAULT 'default'`,
    `UPDATE letters SET project = ${PROJECT_OF("lane")}, lane = ${LANE_OF("lane")} WHERE ${SPLITS("lane")}`,
    `DROP INDEX letters_lane`,
    `CREATE INDEX letters_project_lane ON letters (project, lane, acked_at)`,
    `ALTER TABLE events ADD COLUMN project TEXT`,
    `UPDATE events SET project = ${PROJECT_OF("lane")}, lane = ${LANE_OF("lane")} WHERE lane IS NOT NULL AND ${SPLITS("lane")}`,
    `UPDATE events SET project = 'default' WHERE lane IS NOT NULL AND project IS NULL`,
    // A token's lane pattern with a slash splits; one without keeps to default, so no token gains
    // access, except "*", which matched everything and still does.
    `ALTER TABLE tokens ADD COLUMN project TEXT`,
    `UPDATE tokens SET project = ${PROJECT_OF("lane")}, lane = NULLIF(${LANE_OF("lane")}, '*') WHERE lane IS NOT NULL AND instr(lane, '/') > 1`,
    `UPDATE tokens SET project = 'default' WHERE lane IS NOT NULL AND project IS NULL AND trim(lane, '*') <> ''`,
    `UPDATE tokens SET lane = NULL WHERE project IS NULL AND lane IS NOT NULL`,
    `INSERT INTO projects (name, paused, created_at) SELECT project, 0, MIN(created_at) FROM asks GROUP BY project`,
    migrateHeldLanes,
  ],
  // Signed-in devices: sessions, pairings and passkeys.
  DEVICE_TABLES,
  // Leaving keeps a device in the tree; throwing out ends what hangs below it.
  DEVICE_TABLES_ENDED,
  // Tokens join the tree; push subscriptions and plugins remember their maker.
  DEVICE_TABLES_TREE,
  // The notification log: what was sent or tried, and why something was not.
  [
    `CREATE TABLE push_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      kind TEXT NOT NULL,
      outcome TEXT NOT NULL,
      device_id INTEGER,
      device_label TEXT,
      attempt INTEGER,
      service TEXT,
      status INTEGER,
      error TEXT,
      ms INTEGER,
      asks INTEGER,
      next TEXT
    )`,
  ],
  // A notification held back names the device the person was using.
  [`ALTER TABLE push_log ADD COLUMN viewer TEXT`],
  // Project icons: every change is a row, so nothing is lost.
  ICON_TABLES,
  // The empty queue: backdrops and the person's words, every change a row.
  BACKDROP_TABLES,
  // A lane's one limit is what its front and its waiting allowed together.
  [migrateLaneLimit],
  // Fyis: an ask is a question to answer or an fyi to look at.
  [
    `ALTER TABLE asks ADD COLUMN kind TEXT NOT NULL DEFAULT 'ask'`,
    `CREATE INDEX asks_kind_state ON asks (kind, state)`,
  ],
  // Listing by kind, project or lane walks an index newest first instead of sorting every match.
  [
    `CREATE INDEX asks_kind_id ON asks (kind, id)`,
    `CREATE INDEX asks_project_id ON asks (project, id)`,
    `CREATE INDEX asks_project_lane_id ON asks (project, lane, id)`,
  ],
  // A clip's still, made when it was sent, so its thumbnail never loads the clip.
  [`ALTER TABLE ask_files ADD COLUMN poster TEXT`],
  // A file sent again is found by its bytes.
  [`CREATE INDEX ask_files_blob ON ask_files (blob)`],
  // Links that show one ask to a friend, the guests they let in, and their opinions.
  SHARE_TABLES,
  // Friends' views the person sent with an answer, kept apart from the answer itself.
  [`ALTER TABLE verdicts ADD COLUMN views TEXT`],
  // Maps: a shared canvas of notes, links and frames, every change a row.
  MAP_TABLES,
  // A deleted map keeps everything; these say who deleted it and when, until it is brought back.
  [`ALTER TABLE maps ADD COLUMN deleted_at TEXT`, `ALTER TABLE maps ADD COLUMN deleted_by TEXT`],
  // The hall of fame: asks the person marked as models, why, and how their makers made them.
  HALL_TABLES,
  // An ask the person may answer with any number of its choices.
  [`ALTER TABLE asks ADD COLUMN multi INTEGER NOT NULL DEFAULT 0`],
  // Who put an ask back while snoozed_until holds: 'agent', or NULL for the person.
  [`ALTER TABLE asks ADD COLUMN snoozed_by TEXT`],
  // No window and no prices: their settings go. The price columns stay, written 0 and never read.
  [dropTimeBudget],
  // The person's favorites: when they starred an ask or fyi, to find it again. NULL when not one.
  [
    `ALTER TABLE asks ADD COLUMN favorite_at TEXT`,
    `CREATE INDEX asks_favorite ON asks (favorite_at, id)`,
  ],
  // The files a page brought, and what the server made of a page to open it, kept by its content.
  [
    `ALTER TABLE ask_files ADD COLUMN parts TEXT`,
    `CREATE TABLE laid_pages (key TEXT PRIMARY KEY, laid TEXT NOT NULL)`,
  ],
  // Answers taken back. An ask's own mark puts it first in line; a letter handed over was given to
  // a command or shown, though not read; one cancelled was taken back before it was read.
  [
    `ALTER TABLE asks ADD COLUMN taken_back_at TEXT`,
    `ALTER TABLE verdicts ADD COLUMN taken_back_at TEXT`,
    `CREATE INDEX verdicts_taken_back ON verdicts (ask_id) WHERE taken_back_at IS NOT NULL`,
    `ALTER TABLE letters ADD COLUMN handed_at TEXT`,
    `ALTER TABLE letters ADD COLUMN cancelled_at TEXT`,
    `CREATE INDEX letters_ask ON letters (ask_id)`,
  ],
];

/** The schema version this code expects. */
export const SCHEMA_VERSION = MIGRATIONS.length;

/** Bring the tables up to `target`, the latest unless a test asks for an older schema. */
export function migrate(sql: Sql, target = SCHEMA_VERSION): void {
  sql.transaction(() => {
    sql.run("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
    const row = sql.all<{ version: number }>("SELECT version FROM schema_version LIMIT 1")[0];
    let version = row?.version ?? 0;
    if (!row) sql.run("INSERT INTO schema_version (version) VALUES (0)");
    if (version > SCHEMA_VERSION) {
      throw new Error(
        `The data was written by a newer Showby (schema ${version}, this one knows ${SCHEMA_VERSION}). Update Showby.`,
      );
    }
    for (; version < target; version++) {
      for (const step of MIGRATIONS[version]!) {
        if (typeof step === "string") sql.run(step);
        else step(sql);
      }
      sql.run("UPDATE schema_version SET version = ?", version + 1);
    }
  });
}
