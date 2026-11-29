// The core's Sql port over an in-memory bun:sqlite database.
import { Database } from "bun:sqlite";
import type { Sql, SqlValue } from "@showby/core";

export function memorySql(): Sql {
  const db = new Database(":memory:");
  let depth = 0;
  return {
    all<T>(query: string, ...params: SqlValue[]): T[] {
      return db.query(query).all(...params) as T[];
    },
    run(query: string, ...params: SqlValue[]) {
      db.query(query).run(...params);
    },
    transaction<T>(fn: () => T): T {
      if (depth > 0) return fn();
      depth++;
      try {
        return db.transaction(fn)();
      } finally {
        depth--;
      }
    },
  };
}
