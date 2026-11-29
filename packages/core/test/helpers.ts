// A Sql port over an in-memory bun:sqlite database, a clock the test moves,
// and small builders for asks.
import { Database } from "bun:sqlite";
import { ShowbyError, type Actor, type AskInput, type FileInput } from "@showby/protocol";
import { createCore, PERSON, sha256Hex, type Core, type Sql, type SqlValue } from "../src/index.ts";

export function memorySql(): Sql & { db: Database } {
  const db = new Database(":memory:");
  let depth = 0;
  return {
    db,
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

export interface Rig {
  core: Core;
  sql: Sql & { db: Database };
  /** Move the clock forward. */
  advance(seconds: number): void;
  now(): string;
  /** Register a blob and return its file input. */
  file(
    name: string,
    extra?: Partial<FileInput> & { blobMime?: string; blobDuration?: number },
  ): FileInput;
  ask(input: Partial<AskInput> & { lane?: string }, actor?: Actor): ReturnType<Core["ask"]>;
}

let counter = 0;

export function rig(start = "2026-11-28T09:00:00.000Z"): Rig {
  const sql = memorySql();
  let clock = Date.parse(start);
  const core = createCore({ sql, now: () => new Date(clock) });
  core.migrate();
  const r: Rig = {
    core,
    sql,
    advance(seconds) {
      clock += seconds * 1000;
    },
    now: () => new Date(clock).toISOString(),
    file(name, extra = {}) {
      const { blobMime, blobDuration, ...input } = extra;
      const blob = sha256Hex(`${name}-${counter++}`);
      core.registerBlob({ sha256: blob, size: 100, mime: blobMime, duration: blobDuration });
      return { name, blob, ...input };
    },
    ask(input, actor = PERSON) {
      return core.ask(actor, {
        lane: "lane-a",
        question: "Does this look right?",
        files: [r.file("still.png", { blobMime: "image/png" })],
        ...input,
      });
    },
  };
  return r;
}

/** A clip of the given length, priced at length + 5 by default. */
export function clip(r: Rig, seconds: number): FileInput {
  return r.file("take.mp4", { blobMime: "video/mp4", blobDuration: seconds });
}

/** The ShowbyError `fn` throws; fails the test when it throws nothing. */
export function refusal(fn: () => unknown): ShowbyError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ShowbyError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}
