// The core's `Sql` over a Durable Object's SQLite storage.
import type { Sql, SqlValue } from "@showby/core";

/** The parts of `ctx.storage` this adapter uses. A real DurableObjectStorage fits. */
export interface SqlStorageLike {
  sql: { exec(query: string, ...bindings: SqlValue[]): { toArray(): unknown[] } };
  transactionSync<T>(fn: () => T): T;
}

export function createSql(storage: SqlStorageLike): Sql {
  let depth = 0;
  return {
    all<T>(query: string, ...params: SqlValue[]): T[] {
      return storage.sql.exec(query, ...params).toArray() as T[];
    },
    run(query: string, ...params: SqlValue[]): void {
      // Reading the cursor to the end makes sure the statement has run.
      storage.sql.exec(query, ...params).toArray();
    },
    transaction<T>(fn: () => T): T {
      // Nested calls join the outer transaction, as the port asks.
      if (depth > 0) return fn();
      depth++;
      try {
        return storage.transactionSync(fn);
      } finally {
        depth--;
      }
    },
  };
}
