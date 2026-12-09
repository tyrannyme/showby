import type { Actor, OperationName, ServerOperationName } from "@showby/protocol";

export type SqlValue = string | number | null;

/**
 * A synchronous SQLite connection. Both hosts have one, which lets every rule
 * run inside one transaction with no awaits in the middle.
 */
export interface Sql {
  all<T = Record<string, SqlValue>>(query: string, ...params: SqlValue[]): T[];
  /** Run a statement for its effect. One statement per call. */
  run(query: string, ...params: SqlValue[]): void;
  /** Run `fn` atomically. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T;
}

export interface Blobs {
  head(sha256: string): Promise<{ size: number } | null>;
  /** Store a stream. Must leave nothing behind if the stream fails. */
  put(sha256: string, body: ReadableStream<Uint8Array>): Promise<{ size: number }>;
  /** Read all of a blob, or `length` bytes from `offset`. */
  get(
    sha256: string,
    range?: { offset: number; length?: number },
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  /**
   * Remove a blob, if the host can. Optional: the server only uses it to drop
   * the parts of an upload once they are joined. Removing a missing blob is
   * not an error.
   */
  delete?(sha256: string): Promise<void>;
}

export interface PushTarget {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  /** What the device is told about, from the token that subscribed it. */
  scopes: ("answer" | "review")[];
  label: string;
}

export interface CoreDeps {
  sql: Sql;
  now: () => Date;
  /** Random bytes for token secrets. Defaults to crypto.getRandomValues. */
  random?: (bytes: number) => Uint8Array;
}

/** The operations the core implements: all but the few the server answers itself. */
export type CoreOperationName = Exclude<OperationName, ServerOperationName>;

export const PERSON: Actor = { scopes: ["ask", "review", "answer", "watch", "admin"] };
