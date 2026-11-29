import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { SqlValue } from "@showby/core";
import { createSql, type SqlStorageLike } from "../src/sql.ts";

/** A stand-in for a Durable Object's `ctx.storage`, over bun:sqlite. */
function fakeStorage() {
  const db = new Database(":memory:");
  let inTransaction = false;
  const storage: SqlStorageLike & { transactions: number } = {
    transactions: 0,
    sql: {
      exec(query: string, ...bindings: SqlValue[]) {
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
  test("runs statements and returns rows", () => {
    const sql = createSql(fakeStorage());
    sql.run("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
    sql.run("INSERT INTO t (name) VALUES (?)", "a");
    sql.run("INSERT INTO t (name) VALUES (?)", null);
    expect(sql.all("SELECT id, name FROM t ORDER BY id")).toEqual([
      { id: 1, name: "a" },
      { id: 2, name: null },
    ]);
  });

  test("a transaction rolls back when it throws", () => {
    const sql = createSql(fakeStorage());
    sql.run("CREATE TABLE t (n INTEGER)");
    expect(() =>
      sql.transaction(() => {
        sql.run("INSERT INTO t VALUES (1)");
        throw new Error("stop");
      }),
    ).toThrow("stop");
    expect(sql.all("SELECT n FROM t")).toEqual([]);
  });

  test("nested transactions join the outer one", () => {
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
  });

  test("an inner failure undoes the whole outer transaction", () => {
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
  });
});
