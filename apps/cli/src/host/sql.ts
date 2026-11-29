// The core's Sql over bun:sqlite.
import { Database } from "bun:sqlite";
import type { Sql, SqlValue } from "@showby/core";

export interface LocalSql extends Sql {
  close(): void;
}

/**
 * Open (or create) the database at `path`. WAL lets readers run beside a
 * writer; the busy timeout makes a second process wait for the lock instead
 * of failing; every outer transaction starts with BEGIN IMMEDIATE so a
 * read-then-write cannot interleave with another process.
 */
export function openSql(path: string, busyTimeoutMs = 10_000): LocalSql {
  const db = new Database(path, { create: true });
  db.run(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyTimeoutMs))}`);
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA synchronous = NORMAL");
  db.run("PRAGMA foreign_keys = ON");

  // db.query caches each prepared statement by its text.
  const prepare = (query: string) => db.query<Record<string, SqlValue>, SqlValue[]>(query);
  let depth = 0;

  return {
    all<T = Record<string, SqlValue>>(query: string, ...params: SqlValue[]): T[] {
      return prepare(query).all(...params) as T[];
    },
    run(query: string, ...params: SqlValue[]): void {
      prepare(query).run(...params);
    },
    // The outer call is a real transaction; nested calls are savepoints inside
    // it, so an inner failure the caller catches undoes only the inner work,
    // and an outer failure undoes everything.
    transaction<T>(fn: () => T): T {
      const level = depth;
      const savepoint = `showby_${level}`;
      prepare(level === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`).run();
      depth = level + 1;
      let result: T;
      try {
        result = fn();
        if (result instanceof Promise) {
          throw new Error(
            "A transaction must be synchronous, but its function returned a promise.",
          );
        }
      } catch (error) {
        depth = level;
        if (level > 0) {
          prepare(`ROLLBACK TO ${savepoint}`).run();
          prepare(`RELEASE ${savepoint}`).run();
        } else if (db.inTransaction) {
          prepare("ROLLBACK").run();
        }
        throw error;
      }
      depth = level;
      try {
        prepare(level === 0 ? "COMMIT" : `RELEASE ${savepoint}`).run();
      } catch (error) {
        if (level === 0 && db.inTransaction) prepare("ROLLBACK").run();
        throw error;
      }
      return result;
    },
    close() {
      db.close();
    },
  };
}
