import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createCore, migrate, PERSON, type SqlValue } from "@showby/core";
import { createSql, type SqlStorageLike } from "../src/sql.ts";

/** A stand-in for a Durable Object's `ctx.storage`, over bun:sqlite. */
function fakeStorage() {
  const db = new Database(":memory:");
  let inTransaction = false;
  const storage: SqlStorageLike & { transactions: number; queries: string[] } = {
    transactions: 0,
    queries: [],
    sql: {
      exec(query: string, ...bindings: SqlValue[]) {
        storage.queries.push(query);
        const rows = db.query(query).all(...bindings);
        return { toArray: () => rows };
      },
    },
    transactionSync<T>(fn: () => T): T {
      // The real one refuses to nest a second BEGIN; so does this fake.
      if (inTransaction) throw new Error("transactionSync was nested");
      storage.transactions++;
      inTransaction = true;
      db.run("BEGIN");
      try {
        const result = fn();
        db.run("COMMIT");
        return result;
      } catch (error) {
        db.run("ROLLBACK");
        throw error;
      } finally {
        inTransaction = false;
      }
    },
  };
  return storage;
}

describe("the Durable Object Sql adapter", () => {
  test("it runs statements, returns rows, and rolls back a transaction, nested ones joining the outer", () => {
    {
      // runs statements and returns rows
      const sql = createSql(fakeStorage());
      sql.run("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
      sql.run("INSERT INTO t (name) VALUES (?)", "a");
      sql.run("INSERT INTO t (name) VALUES (?)", null);
      expect(sql.all("SELECT id, name FROM t ORDER BY id")).toEqual([
        { id: 1, name: "a" },
        { id: 2, name: null },
      ]);
    }
    {
      // a transaction rolls back when it throws
      const sql = createSql(fakeStorage());
      sql.run("CREATE TABLE t (n INTEGER)");
      expect(() =>
        sql.transaction(() => {
          sql.run("INSERT INTO t VALUES (1)");
          throw new Error("stop");
        }),
      ).toThrow("stop");
      expect(sql.all("SELECT n FROM t")).toEqual([]);
    }
    {
      // nested transactions join the outer one
      const storage = fakeStorage();
      const sql = createSql(storage);
      sql.run("CREATE TABLE t (n INTEGER)");
      const result = sql.transaction(() => {
        sql.run("INSERT INTO t VALUES (1)");
        return sql.transaction(() => {
          sql.run("INSERT INTO t VALUES (2)");
          return sql.all<{ n: number }>("SELECT n FROM t").length;
        });
      });
      expect(result).toBe(2);
      expect(storage.transactions).toBe(1);
    }
    {
      // an inner failure undoes the whole outer transaction
      const sql = createSql(fakeStorage());
      sql.run("CREATE TABLE t (n INTEGER)");
      expect(() =>
        sql.transaction(() => {
          sql.run("INSERT INTO t VALUES (1)");
          sql.transaction(() => {
            throw new Error("inner");
          });
        }),
      ).toThrow("inner");
      expect(sql.all("SELECT n FROM t")).toEqual([]);
      // And the adapter is usable again afterwards.
      sql.transaction(() => sql.run("INSERT INTO t VALUES (3)"));
      expect(sql.all("SELECT n FROM t")).toEqual([{ n: 3 }]);
    }
  });

  test("the migration to projects runs through the adapter, one statement at a time, with no PRAGMA", () => {
    const storage = fakeStorage();
    const sql = createSql(storage);
    migrate(sql, 2);
    sql.run(
      "INSERT INTO asks (lane, question, choices, state, price, created_at, queued_at) VALUES ('garden/remote', 'q', '[]', 'open', 5, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')",
    );
    storage.queries.length = 0;
    const core = createCore({ sql, now: () => new Date("2026-11-28T00:00:00.000Z") });
    core.migrate();
    expect(storage.queries.some((q) => /^\s*PRAGMA/i.test(q))).toBe(false);
    expect(storage.queries.some((q) => /;\s*\S/.test(q))).toBe(false);
    expect(core.listAsks(PERSON, undefined).asks.map((a) => [a.project, a.lane])).toEqual([
      ["garden", "remote"],
    ]);
  });
});
