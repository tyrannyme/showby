import { Database } from "bun:sqlite";
import type { Sql, SqlValue } from "@showby/core";

export interface LocalSql extends Sql {
  close(): void;
}

/** WAL lets readers run beside a writer; the busy timeout waits for the lock; BEGIN IMMEDIATE
 * keeps a read-then-write from interleaving with another process. */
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
    // Nested calls are savepoints, so an inner failure the caller catches undoes only the inner work.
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
