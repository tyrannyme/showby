// A small stand-in for the core and the blob store, enough to drive the app.
import { expect, onTestFinished, spyOn } from "bun:test";
import { type Blobs, type Core, createCore } from "@showby/core";
import {
  type Actor,
  type BlobRecord,
  type Letter,
  OPERATIONS,
  type OperationName,
  permits,
  scopesOf,
  ShowbyError,
} from "@showby/protocol";
import { createApp } from "../src/app.ts";
import { NOTIFIER } from "../src/push/notifier.ts";
import type { AppDeps } from "../src/contract.ts";
import { memorySql } from "./sqlite.ts";

// The app logs notifier errors so a failed push cannot break the request.
export function checkNotifierErrors() {
  if ("mock" in console.error) return;
  const errors = spyOn(console, "error");
  onTestFinished(() => {
    const failures = errors.mock.calls.filter(
      ([message]) =>
        message === "The notifier failed:" || message === "Could not write the notification log:",
    );
    errors.mockRestore();
    expect(failures).toEqual([]);
  });
}

export const PERSON_TOKEN = "person-secret-0123456789abcdef";
export const AGENT_TOKEN = "sby_agent_secret";
export const ORIGIN = "http://127.0.0.1:4747";

export interface FakeFile {
  blob: string;
  mime: string;
  name: string;
}

export function fakeCore() {
  const state = {
    seq: 0,
    calls: [] as { name: string; actor: Actor; input: unknown }[],
    lanes: new Map<number, string>(),
    letters: [] as (Letter & { acked?: boolean })[],
    blobs: new Map<string, BlobRecord>(),
    files: new Map<string, FakeFile>(),
    plugins: new Map<string, FakeFile>(),
    private: new Map<string, string>(),
    tokens: new Map<string, Actor>([
      [AGENT_TOKEN, { scopes: ["ask"], project: "repo", tokenId: 1 }],
    ]),
  };

  const handlers: Partial<Record<OperationName, (input: any, actor: Actor) => unknown>> = {
    ask(input) {
      OPERATIONS.ask.input.parse(input);
      if (input.lane === "boom") throw new Error("database file at a secret place is locked");
      for (const file of input.files) {
        if (!state.blobs.has(file.blob)) throw new ShowbyError("missing_blob", "Upload it first.");
      }
      state.seq++;
      return { ask: { id: state.seq }, replaced: [], warnings: [] };
    },
    withdraw(input) {
      if (input.id === 7) {
        throw new ShowbyError("superseded", "Ask 7 was replaced.", {
          hint: "Look at 8.",
          replacedBy: 8,
        });
      }
      state.seq++;
      return { id: input.id, state: "withdrawn" };
    },
    answer(input) {
      state.seq++;
      state.letters.push({
        id: state.letters.length + 1,
        project: "repo",
        lane: state.lanes.get(input.id) ?? "main",
        askId: input.id,
        question: "Ship it?",
        kind: "verdict",
        at: new Date(0).toISOString(),
      });
      return { id: input.id, state: "answered" };
    },
    inbox(input) {
      return {
        letters: state.letters.filter(
          (letter) =>
            !letter.acked &&
            letter.project === (input.project ?? "default") &&
            letter.lane === input.lane &&
            (input.ask === undefined || letter.askId === input.ask),
        ),
      };
    },
    ack(input) {
      let acked = 0;
      for (const letter of state.letters) {
        if (input.ids.includes(letter.id) && !letter.acked) {
          letter.acked = true;
          acked++;
        }
      }
      if (acked) state.seq++;
      return { acked };
    },
    events(input) {
      const after = input?.after ?? 0;
      return {
        events: state.seq > after ? [{ seq: state.seq, type: "ask.created" }] : [],
        next: state.seq,
      };
    },
  };

  // Signing in is real: a core over an in-memory database keeps the
  // sessions, pairings and passkeys, and answers their operations.
  const real = createCore({ sql: memorySql(), now: () => new Date() });
  real.migrate();
  // The fake agent token is token 1 there too, so sessions made from it have a live maker.
  real.createToken({ scopes: ["admin"] }, { name: "agent", scopes: ["ask"], lane: "repo/*" });
  const devices = Object.fromEntries(
    [
      "createSession",
      "authenticateSession",
      "requireLive",
      "sessionInfo",
      "endSession",
      "redeemPairing",
      "tokenLive",
      "challengeKey",
      "spendChallenge",
      "passkeyUserId",
      "passkeyCredentials",
      "passkeyFor",
      "addPasskey",
      "passkeySignIn",
      "adoptPersonToken",
    ].map((name) => [name, (real as unknown as Record<string, unknown>)[name]]),
  );
  for (const name of [
    "listSessions",
    "revokeSession",
    "renameSession",
    "startPairing",
    "listPasskeys",
    "removePasskey",
  ] as const) {
    handlers[name] = (input, actor) =>
      (real[name] as (a: Actor, i: unknown) => unknown)(actor, input);
  }

  const core: Record<string, unknown> = {
    ...devices,
    migrate() {},
    registerBlob(record: BlobRecord) {
      state.blobs.set(record.sha256, record);
    },
    getBlob: (sha256: string) => state.blobs.get(sha256) ?? null,
    authenticate: (secret: string) => state.tokens.get(secret) ?? null,
    inHall: () => false,
    fileBlob(askId: number, index: number) {
      const file = state.files.get(`${askId}/${index}`);
      const size = file && state.blobs.get(file.blob)?.size;
      return file && size !== undefined ? { ...file, size } : null;
    },
    pluginBlob(id: string, path: string) {
      const file = state.plugins.get(`${id}/${path}`);
      const size = file && state.blobs.get(file.blob)?.size;
      return file && size !== undefined ? { blob: file.blob, mime: file.mime, size } : null;
    },
    lastSeq: () => state.seq,
    getPrivate: (key: string) => state.private.get(key) ?? null,
    setPrivate(key: string, value: string | null) {
      if (value === null) state.private.delete(key);
      else state.private.set(key, value);
    },
    pushTargets: () => [],
    pushTarget: () => null,
    standingViews: () => [],
    recordPush() {},
    nextSnoozeEnd: () => null,
  };
  // What the notifier reads, so it never counts as a call a test made.
  const notifierReads: Partial<Record<OperationName, () => unknown>> = {
    getSettings: () => ({ notify: { enabled: false, minGapMinutes: 5, held: true } }),
    queue: () => ({ window: [], windowPrice: 0, waiting: { count: 0, price: 0 } }),
    held: () => ({ asks: [] }),
    quick: () => ({ asks: [] }),
  };
  for (const name of Object.keys(OPERATIONS) as OperationName[]) {
    core[name] = (actor: Actor, input: unknown) => {
      const read = notifierReads[name];
      if (actor === NOTIFIER && read) return read();
      const scope = OPERATIONS[name].scope;
      if (!permits(scope, actor.scopes)) {
        throw new ShowbyError("forbidden", `This needs the ${scopesOf(scope).join(" or ")} scope.`);
      }
      state.calls.push({ name, actor, input });
      return handlers[name]?.(input, actor) ?? { routed: name };
    };
  }
  return { core: core as unknown as Core, state };
}

export function memoryBlobs() {
  const stored = new Map<string, Uint8Array>();
  const blobs: Blobs = {
    async head(sha256) {
      const bytes = stored.get(sha256);
      return bytes ? { size: bytes.byteLength } : null;
    },
    async put(sha256, body) {
      // Reading the whole stream first means a failed stream stores nothing.
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      stored.set(sha256, bytes);
      return { size: bytes.byteLength };
    },
    async get(sha256, range) {
      const bytes = stored.get(sha256);
      if (!bytes) return null;
      const start = range?.offset ?? 0;
      const end = range?.length === undefined ? bytes.byteLength : start + range.length;
      return { body: new Blob([bytes.slice(start, end)]).stream(), size: bytes.byteLength };
    },
  };
  return { blobs, stored };
}

export function setup(overrides: Partial<AppDeps> = {}) {
  checkNotifierErrors();
  const { core, state } = fakeCore();
  const { blobs, stored } = memoryBlobs();
  const app = createApp({
    core,
    blobs,
    host: "local",
    version: "0.0.0-test",
    open: true,
    ...overrides,
  });
  return { app, state, stored, core };
}

/** A fetch that sends every request through the app, from the loopback host. */
export function appFetch(app: { fetch(request: Request): Promise<Response> }): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) =>
    app.fetch(new Request(input as string, init))) as typeof fetch;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
