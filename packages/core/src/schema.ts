// The tables, as a list of migrations. Each migration is a list of single
// statements, so it runs on Bun's SQLite and a Durable Object's alike. Add a
// new migration at the end; never change one that has shipped.
import type { Sql } from "./ports.ts";

const MIGRATIONS: string[][] = [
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
];

/** The schema version this code expects. */
export const SCHEMA_VERSION = MIGRATIONS.length;

export function migrate(sql: Sql): void {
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
    for (; version < SCHEMA_VERSION; version++) {
      for (const statement of MIGRATIONS[version]!) sql.run(statement);
      sql.run("UPDATE schema_version SET version = ?", version + 1);
    }
  });
}
