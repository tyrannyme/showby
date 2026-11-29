import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSql, type LocalSql } from "../../src/host/sql.ts";

let dir: string;
let sql: LocalSql;

function setup() {
  dir = mkdtempSync(join(tmpdir(), "showby-sql-"));
  sql = openSql(join(dir, "showby.db"));
  sql.run("CREATE TABLE t (v TEXT NOT NULL)");
}

afterEach(() => {
  sql?.close();
  rmSync(dir, { recursive: true, force: true });
});

const values = () => sql.all<{ v: string }>("SELECT v FROM t ORDER BY rowid").map((r) => r.v);

describe("Sql adapter", () => {
  test("runs, reads and sets the pragmas", () => {
    setup();
    sql.run("INSERT INTO t (v) VALUES (?)", "a");
    expect(values()).toEqual(["a"]);
    expect(sql.all("PRAGMA journal_mode")).toEqual([{ journal_mode: "wal" }]);
    expect(sql.all("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
  });

  test("nested transactions roll back together when the outer one fails", () => {
    setup();
    expect(() =>
      sql.transaction(() => {
        sql.run("INSERT INTO t (v) VALUES ('outer')");
        sql.transaction(() => sql.run("INSERT INTO t (v) VALUES ('inner')"));
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(values()).toEqual([]);
  });

  test("a failed inner transaction that is caught undoes only its own work", () => {
    setup();
    const result = sql.transaction(() => {
      sql.run("INSERT INTO t (v) VALUES ('outer')");
      try {
        sql.transaction(() => {
          sql.run("INSERT INTO t (v) VALUES ('inner')");
          throw new Error("inner");
        });
      } catch {
        // Carry on.
      }
      sql.transaction(() => sql.run("INSERT INTO t (v) VALUES ('again')"));
      return 7;
    });
    expect(result).toBe(7);
    expect(values()).toEqual(["outer", "again"]);
    // The adapter is usable afterwards.
    sql.transaction(() => sql.run("INSERT INTO t (v) VALUES ('after')"));
    expect(values()).toEqual(["outer", "again", "after"]);
  });

  test("foreign keys are enforced", () => {
    setup();
    sql.run("CREATE TABLE p (id INTEGER PRIMARY KEY)");
    sql.run("CREATE TABLE c (p INTEGER NOT NULL REFERENCES p(id))");
    expect(() => sql.run("INSERT INTO c (p) VALUES (1)")).toThrow();
  });

  test("two processes do not lose an update", async () => {
    setup();
    sql.run("CREATE TABLE counter (id INTEGER PRIMARY KEY, n INTEGER NOT NULL)");
    sql.run("INSERT INTO counter (id, n) VALUES (1, 0)");
    const fixture = join(import.meta.dir, "increment.fixture.ts");
    const runs = [1, 2].map(() =>
      Bun.spawn([process.execPath, fixture, join(dir, "showby.db"), "300"], {
        stdout: "inherit",
        stderr: "inherit",
      }),
    );
    expect(await Promise.all(runs.map((p) => p.exited))).toEqual([0, 0]);
    expect(sql.all("SELECT n FROM counter")).toEqual([{ n: 600 }]);
  }, 30_000);
});
