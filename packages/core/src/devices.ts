// Signed-in devices: sessions, pairings and passkeys. The core stores and
// checks secrets by their hashes; the server does what needs Web Crypto (a
// passkey's signature, a challenge's HMAC) and the request's address.
//
// Every session, pairing and passkey records its parent, for ever: the token,
// the person token, the session or the passkey that made it. Two acts end
// things:
// - Leaving: a device signs itself out, or its session lapses after 90 days
//   unused. Only that session stops working. It stays in the tree as a node,
//   so what it made still hangs from it and can be thrown out with it.
// - Throwing out: signing another device out (even one that has left or
//   lapsed), removing a passkey, revoking a token, a new person token. That
//   ends it and everything below it, however many levels down.
// Something works only while it is itself live and nothing above it has been
// thrown out. Anything that makes access checks that inside its transaction.
import {
  CODE_ALPHABET,
  normalizeCode,
  PAIRING_MINUTES,
  type MadeBy,
  type SessionState,
  type Passkey,
  type Scope,
  type Session,
  type SessionVia,
  SESSION_IDLE_DAYS,
  SESSION_PREFIX,
  ShowbyError,
  type Actor,
  type EventType,
  type OPERATIONS,
  type Output,
} from "@showby/protocol";
import type { Sql } from "./ports.ts";
import { sha256Hex } from "./sha256.ts";
import { base64url } from "./util.ts";

/**
 * The tables. They are migrations in schema.ts; DEVICE_TABLES has shipped, so
 * it never changes, and later changes are further migrations below it.
 */
export const DEVICE_TABLES: string[] = [
  `CREATE TABLE sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    scopes TEXT NOT NULL,
    project TEXT,
    lane TEXT,
    secret_hash TEXT NOT NULL UNIQUE,
    via TEXT NOT NULL,
    parent TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE INDEX sessions_parent ON sessions (parent)`,
  `CREATE TABLE pairings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent TEXT NOT NULL,
    scopes TEXT NOT NULL,
    project TEXT,
    lane TEXT,
    label TEXT,
    secret_hash TEXT NOT NULL UNIQUE,
    code_hash TEXT UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE INDEX pairings_parent ON pairings (parent)`,
  `CREATE TABLE pairing_failures (at TEXT NOT NULL)`,
  `CREATE TABLE passkeys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    credential_id TEXT NOT NULL UNIQUE,
    public_key TEXT NOT NULL,
    algorithm INTEGER NOT NULL,
    transports TEXT NOT NULL,
    origin TEXT NOT NULL,
    rp_id TEXT NOT NULL,
    label TEXT NOT NULL,
    scopes TEXT NOT NULL,
    project TEXT,
    lane TEXT,
    sign_count INTEGER NOT NULL,
    parent TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  )`,
  `CREATE INDEX passkeys_parent ON passkeys (parent)`,
  `CREATE TABLE spent_challenges (
    nonce TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL
  )`,
];

/**
 * Leaving keeps the tree: a session that leaves is marked "left", one thrown
 * out "thrown". Sessions ended before this change are marked thrown, which is
 * safe: those that left had already moved what they made up a level.
 */
export const DEVICE_TABLES_ENDED: string[] = [
  `ALTER TABLE sessions ADD COLUMN ended TEXT`,
  `UPDATE sessions SET ended = 'thrown' WHERE revoked_at IS NOT NULL`,
];

/**
 * Tokens join the tree, and push subscriptions and plugins remember who made
 * them. Tokens made before this have the person as their maker.
 */
export const DEVICE_TABLES_TREE: string[] = [
  `ALTER TABLE tokens ADD COLUMN parent TEXT NOT NULL DEFAULT 'person'`,
  `CREATE INDEX tokens_parent ON tokens (parent)`,
  `ALTER TABLE push_devices ADD COLUMN made_by TEXT`,
  `ALTER TABLE plugins ADD COLUMN made_by TEXT`,
];

/** Wrong short codes allowed, across all callers, before every code is voided. */
export const CODE_FAILURE_LIMIT = 8;
/** Live sessions, passkeys and tokens one maker may have made directly. */
export const MAX_PER_MAKER = 20;
/** How many devices, passkeys and tokens deep a chain may grow below the person token. */
export const MAX_DEPTH = 6;
/**
 * Live sessions in the whole copy, not counting those made with the person
 * token or a passkey, so the person can always sign in.
 */
export const MAX_SESSIONS = 200;
/** Passkeys in the whole copy. */
export const MAX_PASSKEYS = 50;
/** Live tokens in the whole copy, not counting those the person token made. */
export const MAX_TOKENS = 200;
/** Pairings outstanding at once, one per maker; past this a new one is refused. */
export const MAX_PAIRINGS = 20;
/** A session's last use is written at most this often. */
const TOUCH_MS = 60_000;
/** Thrown-out sessions are kept this long for the record, then dropped. */
const KEEP_ENDED_DAYS = 90;
const CODE_LENGTH = 8;
const USER_ID_KEY = "passkey.user";
const PERSON_MARK_KEY = "person.mark";
const CHALLENGE_KEY = "passkey.challenge-key";

/**
 * Who made something: "person" (the person token), "token:<id>",
 * "session:<id>" or "passkey:<id>".
 */
export type Parent = string;

interface SessionRow {
  id: number;
  label: string;
  scopes: string;
  project: string | null;
  lane: string | null;
  via: SessionVia;
  parent: Parent;
  created_at: string;
  last_used_at: string;
  revoked_at: string | null;
  ended: "left" | "thrown" | null;
}

interface PairingRow {
  id: number;
  parent: Parent;
  scopes: string;
  project: string | null;
  lane: string | null;
  label: string | null;
  expires_at: string;
}

interface PasskeyRow {
  id: number;
  credential_id: string;
  public_key: string;
  algorithm: number;
  transports: string;
  origin: string;
  rp_id: string;
  label: string;
  scopes: string;
  project: string | null;
  lane: string | null;
  sign_count: number;
  parent: Parent;
  created_at: string;
  last_used_at: string | null;
}

/** What a session made by pasting a token may do, and who made it. */
export interface Grant {
  scopes: readonly Scope[];
  /** The project pattern the grant was limited to, if any. */
  project?: string | null;
  lane?: string | null;
  via: SessionVia;
  label: string;
  parent: Parent;
}

/** A new session: its secret, for the cookie only, and who it acts as. */
export interface SignedIn {
  secret: string;
  actor: Actor;
}

/** A stored passkey, as the server needs it to check a signature. */
export interface StoredPasskey {
  id: number;
  publicKey: string;
  algorithm: number;
  signCount: number;
  /** The exact origin it was added at, and its relying party id. */
  origin: string;
  rpId: string;
}

/** What the server has verified about a new passkey. */
export interface NewPasskey {
  credentialId: string;
  publicKey: string;
  algorithm: number;
  transports: string[];
  label: string;
  signCount: number;
  origin: string;
  rpId: string;
}

/** Device methods the server calls. None of them is an operation. */
export interface DeviceMethods {
  /** Make a session for a grant the server has checked; refused if its maker no longer works. */
  createSession(grant: Grant): SignedIn;
  /** The actor for a session secret, or null when it no longer works. */
  authenticateSession(secret: string): Actor | null;
  /** The session's id and label, for `me`; null once it no longer works. */
  sessionInfo(id: number): { id: number; label: string } | null;
  /** True while a token is not revoked. */
  tokenLive(id: number): boolean;
  /**
   * Refuse with `unauthorized` unless the session or token the actor came
   * from still works. Every operation calls it inside its transaction.
   */
  requireLive(actor: Actor): void;
  /** Sign out: the session leaves. What it made keeps working. */
  endSession(id: number): void;
  /**
   * Spend a pairing's link secret or short code on a new session, or null.
   * The device's own label wins, then the one the pairing was made with.
   */
  redeemPairing(
    request: { secret?: string; code?: string },
    label: string | undefined,
    fallback: string,
  ): SignedIn | null;
  /** The key passkey challenges are signed with, base64url, made once. */
  challengeKey(): string;
  /** Mark a challenge's nonce used: true the first time, false ever after (until it expires). */
  spendChallenge(nonce: string, expiresAt: string): boolean;
  /** The id the person's passkeys are made under, base64url, made once. */
  passkeyUserId(): string;
  /** Every stored credential, for `excludeCredentials`. */
  passkeyCredentials(): { id: string; transports: string[] }[];
  /** A passkey that still works (nothing above it thrown out), or null. */
  passkeyFor(credentialId: string): StoredPasskey | null;
  /** Store a passkey the server verified. It grants the actor's scopes and limits. */
  addPasskey(actor: Actor, passkey: NewPasskey): Passkey;
  /** Sign in with a verified passkey; null when its counter went backwards or it no longer works. */
  passkeySignIn(id: number, signCount: number, label: string): SignedIn | null;
  /**
   * The server's person token, by a hash of it. When it differs from the last
   * one seen, everything made from the old one is thrown out. Called once at start.
   */
  adoptPersonToken(mark: string): void;
}

type DeviceOperation =
  | "listSessions"
  | "revokeSession"
  | "renameSession"
  | "startPairing"
  | "listPasskeys"
  | "removePasskey";
type DeviceHandlers = {
  [K in DeviceOperation]: (
    actor: Actor,
    input: ReturnType<(typeof OPERATIONS)[K]["input"]["parse"]>,
    now: string,
  ) => Output<K>;
};

export interface DeviceDeps {
  sql: Sql;
  now: () => Date;
  random: (bytes: number) => Uint8Array;
  emit: (type: EventType, at: string, extra?: { data?: unknown }) => void;
}

/** Who an actor is, as the parent of what it makes. */
export function parentOf(actor: Actor): Parent {
  if (actor.sessionId !== undefined) return `session:${actor.sessionId}`;
  if (actor.tokenId !== undefined) return `token:${actor.tokenId}`;
  return "person";
}

function cleanLabel(label: string): string {
  // oxlint-disable-next-line no-control-regex
  const plain = label.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ");
  return plain.trim().slice(0, 100) || "A browser";
}

function toActor(row: {
  id: number;
  scopes: string;
  project: string | null;
  lane: string | null;
}): Actor {
  const actor: Actor = { scopes: JSON.parse(row.scopes) as Scope[], sessionId: row.id };
  if (row.project !== null) actor.project = row.project;
  if (row.lane !== null) actor.lane = row.lane;
  return actor;
}

function later(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}

const DAY_MS = 24 * 60 * 60 * 1000;
const PAIRING_MS = PAIRING_MINUTES * 60_000;

/** Sessions in use were used after this: used within SESSION_IDLE_DAYS. */
function liveSince(now: string): string {
  return later(now, -SESSION_IDLE_DAYS * DAY_MS);
}

function split(parent: Parent): [string, number] {
  const at = parent.indexOf(":");
  return at < 0 ? [parent, 0] : [parent.slice(0, at), Number(parent.slice(at + 1))];
}

function stateOf(row: SessionRow, now: string): SessionState | "thrown" {
  if (row.ended === "thrown") return "thrown";
  if (row.ended === "left") return "left";
  return row.last_used_at > liveSince(now) ? "live" : "lapsed";
}

function refuseLimit(message: string, hint: string): never {
  throw new ShowbyError("conflict", message, { hint });
}

function noLongerWorks(): never {
  throw new ShowbyError("unauthorized", "This device or token no longer works here.", {
    hint: "It was signed out, revoked or removed. Sign in again.",
  });
}

const SIGN_OUT_HINT =
  "Signing in with the person token still works. Throw out devices you do not know or no longer use (Settings → Devices, or showby devices revoke <id>); that also ends everything they made.";

/**
 * Makers whose sessions only the holder of that same credential can make: the
 * person token and a passkey. They are never refused at the copy's limits; at
 * their own limit, their own least recently used session gives way.
 */
function renews(maker: Parent): boolean {
  return maker === "person" || maker.startsWith("passkey:");
}

export function createDevices(deps: DeviceDeps): {
  handlers: DeviceHandlers;
  methods: DeviceMethods;
  /** Revoke a token and throw out everything that came from it. */
  revokeToken(tokenId: number, now: string): { ended: number; pluginsOff: number };
  /** Check a new token's maker, scopes, limits and room; its parent and limits. */
  newToken(
    actor: Actor,
    input: { scopes: Scope[]; project?: string; lane?: string },
    now: string,
  ): { parent: Parent; project: string | null; lane: string | null };
  madeBy(parent: Parent): MadeBy;
  descendants(parent: Parent): number;
  /** The maker still works: for a push subscription or a plugin. */
  makerWorks(parent: Parent): boolean;
} {
  const { sql, random, emit } = deps;
  const iso = () => deps.now().toISOString();

  function anySession(id: number): SessionRow | undefined {
    return sql.all<SessionRow>("SELECT * FROM sessions WHERE id = ?", id)[0];
  }

  function passkeyRow(id: number): PasskeyRow | undefined {
    return sql.all<PasskeyRow>("SELECT * FROM passkeys WHERE id = ?", id)[0];
  }

  /**
   * Nothing on the way up from `parent` has been thrown out. A session that
   * left or lapsed is still a link in the chain; a missing row counts as
   * thrown out.
   */
  function notThrown(parent: Parent, now: string): boolean {
    for (let step = 0; step <= MAX_DEPTH + 2; step++) {
      const [kind, id] = split(parent);
      if (kind === "person") return true;
      if (kind === "token") {
        const row = sql.all<{ parent: Parent; revoked_at: string | null }>(
          "SELECT parent, revoked_at FROM tokens WHERE id = ?",
          id,
        )[0];
        if (!row || row.revoked_at !== null) return false;
        parent = row.parent;
      } else if (kind === "session") {
        const row = anySession(id);
        if (!row || stateOf(row, now) === "thrown") return false;
        parent = row.parent;
      } else if (kind === "passkey") {
        const row = passkeyRow(id);
        if (!row) return false;
        parent = row.parent;
      } else {
        return false;
      }
    }
    return false;
  }

  /** `maker` works now: itself live (a session not left or lapsed), and nothing above thrown out. */
  function works(maker: Parent, now: string): boolean {
    const [kind, id] = split(maker);
    if (kind === "session") {
      const row = anySession(id);
      return row !== undefined && stateOf(row, now) === "live" && notThrown(row.parent, now);
    }
    return notThrown(maker, now);
  }

  /** How many sessions, passkeys and tokens lie between `parent` and the person token above. */
  function depthBelow(parent: Parent): number {
    let depth = 0;
    for (;;) {
      const [kind, id] = split(parent);
      if (kind !== "session" && kind !== "passkey" && kind !== "token") return depth;
      depth++;
      const table = kind === "session" ? "sessions" : kind === "passkey" ? "passkeys" : "tokens";
      const row = sql.all<{ parent: Parent }>(`SELECT parent FROM ${table} WHERE id = ?`, id)[0];
      if (!row || depth > MAX_DEPTH + 2) return depth;
      parent = row.parent;
    }
  }

  function countOf(query: string, ...params: string[]): number {
    return sql.all<{ n: number }>(query, ...params)[0]!.n;
  }

  /** Live sessions, passkeys and tokens `maker` made directly. */
  function directCount(maker: Parent, now: string): number {
    return (
      countOf(
        "SELECT COUNT(*) AS n FROM sessions WHERE parent = ? AND ended IS NULL AND last_used_at > ?",
        maker,
        liveSince(now),
      ) +
      countOf("SELECT COUNT(*) AS n FROM passkeys WHERE parent = ?", maker) +
      countOf("SELECT COUNT(*) AS n FROM tokens WHERE parent = ? AND revoked_at IS NULL", maker)
    );
  }

  /**
   * A maker that renews (the person token, a passkey) makes room by letting
   * its own least recently used session go. Only the holder of that same
   * credential can cause this. One with nothing below it is deleted outright,
   * so signing in again and again leaves no rows behind.
   */
  function renewRoom(maker: Parent, now: string) {
    for (;;) {
      if (directCount(maker, now) < MAX_PER_MAKER) return;
      const oldest = sql.all<{ id: number }>(
        "SELECT id FROM sessions WHERE parent = ? AND ended IS NULL AND last_used_at > ? ORDER BY last_used_at, id LIMIT 1",
        maker,
        liveSince(now),
      )[0];
      if (!oldest) return;
      leaveSession(oldest.id, now);
      if (!hasChildren(`session:${oldest.id}`)) {
        sql.run("DELETE FROM sessions WHERE id = ?", oldest.id);
      }
    }
  }

  function hasChildren(parent: Parent): boolean {
    return (
      sql.all("SELECT 1 FROM sessions WHERE parent = ? LIMIT 1", parent).length > 0 ||
      sql.all("SELECT 1 FROM passkeys WHERE parent = ? LIMIT 1", parent).length > 0 ||
      sql.all("SELECT 1 FROM tokens WHERE parent = ? LIMIT 1", parent).length > 0
    );
  }

  /** The bounds a new session, passkey or token under `maker` must fit, refused in plain words. */
  function checkRoom(maker: Parent, kind: "session" | "passkey" | "token", now: string) {
    if (kind === "session" && renews(maker)) {
      renewRoom(maker, now);
      return;
    }
    // The person may make as many tokens as they like, for every agent.
    if (kind === "token" && maker === "person") return;
    if (directCount(maker, now) >= MAX_PER_MAKER) {
      refuseLimit(
        `${describe(maker)} already has ${MAX_PER_MAKER} signed-in devices and passkeys, the most it may have.`,
        SIGN_OUT_HINT,
      );
    }
    if (depthBelow(maker) + 1 > MAX_DEPTH) {
      refuseLimit(
        `This would be ${MAX_DEPTH + 1} steps away from the person token, and a chain may be ${MAX_DEPTH} long.`,
        "Make it from a device nearer the start: one signed in with the person token, or with a token it made.",
      );
    }
    if (kind === "session") {
      const live = sql.all<{ n: number }>(
        `SELECT COUNT(*) AS n FROM sessions WHERE ended IS NULL AND last_used_at > ?
         AND parent <> 'person' AND parent NOT LIKE 'passkey:%'`,
        liveSince(now),
      )[0]!.n;
      if (live >= MAX_SESSIONS) {
        refuseLimit(`This Showby already has ${MAX_SESSIONS} signed-in devices.`, SIGN_OUT_HINT);
      }
    } else if (kind === "token") {
      if (maker === "person") return;
      const live = sql.all<{ n: number }>(
        "SELECT COUNT(*) AS n FROM tokens WHERE revoked_at IS NULL AND parent <> 'person'",
      )[0]!.n;
      if (live >= MAX_TOKENS) {
        refuseLimit(`This Showby already has ${MAX_TOKENS} tokens made by devices.`, SIGN_OUT_HINT);
      }
    } else {
      const keys = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM passkeys")[0]!.n;
      if (keys >= MAX_PASSKEYS) {
        refuseLimit(
          `This Showby already has ${MAX_PASSKEYS} passkeys.`,
          "Remove passkeys you no longer use (Settings → Devices, or showby devices remove-passkey <id>), then try again.",
        );
      }
    }
  }

  function describe(maker: Parent): string {
    const by = madeBy(maker, iso());
    if (by.kind === "person") return "The person token";
    const name = by.label ? ` "${by.label}"` : "";
    return by.kind === "token"
      ? `Token ${by.id}${name}`
      : by.kind === "session"
        ? `Device ${by.id}${name}`
        : `Passkey ${by.id}${name}`;
  }

  function toSession(row: SessionRow, now: string, current?: number): Session {
    const session: Session = {
      id: row.id,
      label: row.label,
      scopes: JSON.parse(row.scopes) as Scope[],
      via: row.via,
      state: stateOf(row, now) as SessionState,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      madeBy: madeBy(row.parent, now),
      descendants: descendants(`session:${row.id}`, now),
    };
    if (row.project !== null) session.project = row.project;
    if (row.lane !== null) session.lane = row.lane;
    if (row.id === current) session.current = true;
    return session;
  }

  function toPasskey(row: PasskeyRow, now: string): Passkey {
    const passkey: Passkey = {
      id: row.id,
      label: row.label,
      scopes: JSON.parse(row.scopes) as Scope[],
      createdAt: row.created_at,
      madeBy: madeBy(row.parent, now),
      descendants: descendants(`passkey:${row.id}`, now),
    };
    if (row.project !== null) passkey.project = row.project;
    if (row.lane !== null) passkey.lane = row.lane;
    if (row.last_used_at !== null) passkey.lastUsedAt = row.last_used_at;
    return passkey;
  }

  /** The real maker in words for the listings, even one that has left. */
  function madeBy(parent: Parent, now: string): MadeBy {
    const [kind, id] = split(parent);
    if (kind === "token") {
      const name = sql.all<{ name: string }>("SELECT name FROM tokens WHERE id = ?", id)[0]?.name;
      return name === undefined ? { kind, id } : { kind, id, label: name };
    }
    if (kind === "session") {
      const row = anySession(id);
      if (!row) return { kind, id };
      const state = stateOf(row, now);
      return { kind, id, label: row.label, ...(state === "thrown" ? {} : { state }) };
    }
    if (kind === "passkey") {
      const label = passkeyRow(id)?.label;
      return label === undefined ? { kind, id } : { kind, id, label };
    }
    return { kind: "person" };
  }

  /** Live sessions, passkeys and tokens below `parent`, however deep, through sessions that left or lapsed. */
  function descendants(parent: Parent, now: string): number {
    let count = 0;
    for (const row of sql.all<SessionRow>(
      "SELECT * FROM sessions WHERE parent = ? AND (ended IS NULL OR ended = 'left')",
      parent,
    )) {
      if (stateOf(row, now) === "live") count++;
      count += descendants(`session:${row.id}`, now);
    }
    for (const row of sql.all<{ id: number }>("SELECT id FROM passkeys WHERE parent = ?", parent)) {
      count += 1 + descendants(`passkey:${row.id}`, now);
    }
    for (const row of sql.all<{ id: number }>(
      "SELECT id FROM tokens WHERE parent = ? AND revoked_at IS NULL",
      parent,
    )) {
      count += 1 + descendants(`token:${row.id}`, now);
    }
    return count;
  }

  /** Plugins switched off by the throw-out under way, for its result. */
  let switchedOff = 0;

  /**
   * What `maker` left outside the tree: its push subscriptions are removed,
   * and, when it is thrown out, the plugins it installed or changed are
   * switched off (never deleted), with an event saying so.
   */
  function clearOutside(maker: Parent, now: string, thrown: boolean) {
    sql.run("DELETE FROM push_devices WHERE made_by = ?", maker);
    if (!thrown) return;
    for (const row of sql.all<{ id: string }>(
      "SELECT id FROM plugins WHERE made_by = ? AND enabled = 1",
      maker,
    )) {
      sql.run("UPDATE plugins SET enabled = 0 WHERE id = ?", row.id);
      emit("plugin.changed", now, {
        data: { id: row.id, enabled: false, reason: "its maker was thrown out", by: maker },
      });
      switchedOff++;
    }
  }

  /** Run a throw-out and count the plugins it switched off. */
  function throwingOut<T>(work: () => T): T & { pluginsOff: number } {
    switchedOff = 0;
    const result = work();
    return { ...result, pluginsOff: switchedOff };
  }

  /** Revoke a token and throw out everything below it. */
  function throwOutToken(id: number, now: string) {
    sql.run("UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?", now, id);
    clearOutside(`token:${id}`, now, true);
    endChildren(`token:${id}`, now);
  }

  /** A session leaves: it stops working and its unused pairings end. What it made stays below it. */
  function leaveSession(id: number, now: string) {
    sql.run(
      "UPDATE sessions SET ended = 'left', revoked_at = ? WHERE id = ? AND ended IS NULL",
      now,
      id,
    );
    sql.run("DELETE FROM pairings WHERE parent = ?", `session:${id}`);
    clearOutside(`session:${id}`, now, false);
  }

  /** Throw out everything `parent` made: its pairings, sessions and passkeys, and theirs. */
  function endChildren(parent: Parent, now: string) {
    sql.run("DELETE FROM pairings WHERE parent = ?", parent);
    for (const row of sql.all<{ id: number }>(
      "SELECT id FROM sessions WHERE parent = ? AND (ended IS NULL OR ended = 'left')",
      parent,
    )) {
      throwOutSession(row.id, now);
    }
    for (const row of sql.all<{ id: number }>("SELECT id FROM passkeys WHERE parent = ?", parent)) {
      dropPasskey(row.id, now);
    }
    for (const row of sql.all<{ id: number }>(
      "SELECT id FROM tokens WHERE parent = ? AND revoked_at IS NULL",
      parent,
    )) {
      throwOutToken(row.id, now);
    }
  }

  /** Throw a session out, whatever its state, with everything below it. */
  function throwOutSession(id: number, now: string) {
    sql.run(
      "UPDATE sessions SET ended = 'thrown', revoked_at = COALESCE(revoked_at, ?) WHERE id = ?",
      now,
      id,
    );
    clearOutside(`session:${id}`, now, true);
    endChildren(`session:${id}`, now);
  }

  function dropPasskey(id: number, now: string): boolean {
    const found = passkeyRow(id) !== undefined;
    if (found) {
      sql.run("DELETE FROM passkeys WHERE id = ?", id);
      endChildren(`passkey:${id}`, now);
    }
    return found;
  }

  /** Drop rows nobody needs: thrown out long ago, or left or lapsed long ago with nothing below. */
  function prune(now: string) {
    const old = later(now, -KEEP_ENDED_DAYS * DAY_MS);
    sql.run("DELETE FROM sessions WHERE ended = 'thrown' AND revoked_at < ?", old);
    sql.run(
      `DELETE FROM sessions WHERE (ended = 'left' AND revoked_at < ? OR ended IS NULL AND last_used_at < ?)
       AND NOT EXISTS (SELECT 1 FROM sessions AS c WHERE c.parent = 'session:' || sessions.id)
       AND NOT EXISTS (SELECT 1 FROM passkeys AS k WHERE k.parent = 'session:' || sessions.id)
       AND NOT EXISTS (SELECT 1 FROM tokens AS t WHERE t.parent = 'session:' || sessions.id)`,
      old,
      later(liveSince(now), -KEEP_ENDED_DAYS * DAY_MS),
    );
  }

  function createSession(grant: Grant): SignedIn {
    return sql.transaction(() => {
      const now = iso();
      if (!works(grant.parent, now)) noLongerWorks();
      prune(now);
      checkRoom(grant.parent, "session", now);
      const secret = SESSION_PREFIX + base64url(random(32));
      const scopes = [...new Set(grant.scopes)];
      const id = sql.all<{ id: number }>(
        `INSERT INTO sessions (label, scopes, project, lane, secret_hash, via, parent, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        cleanLabel(grant.label),
        JSON.stringify(scopes),
        grant.project ?? null,
        grant.lane ?? null,
        sha256Hex(secret),
        grant.via,
        grant.parent,
        now,
        now,
      )[0]!.id;
      return {
        secret,
        actor: toActor({
          id,
          scopes: JSON.stringify(scopes),
          project: grant.project ?? null,
          lane: grant.lane ?? null,
        }),
      };
    });
  }

  function makeCode(): { code: string; hash: string } {
    for (;;) {
      let code = "";
      while (code.length < CODE_LENGTH) {
        // Rejection sampling keeps every character equally likely.
        for (const byte of random(16)) {
          if (byte < 248 && code.length < CODE_LENGTH) code += CODE_ALPHABET[byte % 31];
        }
      }
      const hash = sha256Hex(code);
      if (sql.all("SELECT id FROM pairings WHERE code_hash = ?", hash).length === 0) {
        return { code, hash };
      }
    }
  }

  /** Count a wrong code; past the limit, void every outstanding code. */
  function countFailure(now: string) {
    sql.run("DELETE FROM pairing_failures WHERE at <= ?", later(now, -PAIRING_MS));
    sql.run("INSERT INTO pairing_failures (at) VALUES (?)", now);
    const failures = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM pairing_failures")[0]!.n;
    if (failures >= CODE_FAILURE_LIMIT) {
      sql.run("UPDATE pairings SET code_hash = NULL");
      sql.run("DELETE FROM pairing_failures");
    }
  }

  function privateValue(key: string, make: () => string): string {
    return sql.transaction(() => {
      const stored = sql.all<{ value: string }>("SELECT value FROM private WHERE key = ?", key)[0];
      if (stored) return stored.value;
      const value = make();
      sql.run("INSERT INTO private (key, value) VALUES (?, ?)", key, value);
      return value;
    });
  }

  /** A live session row, if `id` still works. */
  function workingSession(id: number, now: string): SessionRow | undefined {
    const row = anySession(id);
    return row && stateOf(row, now) === "live" && notThrown(row.parent, now) ? row : undefined;
  }

  const handlers: DeviceHandlers = {
    listSessions(actor, _input, now) {
      // Live devices, and devices that left or lapsed while anything live
      // still hangs from them, so they can be thrown out with what they made.
      const rows = sql
        .all<SessionRow>("SELECT * FROM sessions WHERE ended IS NULL OR ended = 'left' ORDER BY id")
        .filter((row) => notThrown(row.parent, now))
        .filter((row) => stateOf(row, now) === "live" || descendants(`session:${row.id}`, now) > 0);
      return { sessions: rows.map((row) => toSession(row, now, actor.sessionId)) };
    },

    revokeSession(actor, input, now) {
      const own = input.id === actor.sessionId;
      if (!own && !actor.scopes.includes("admin")) {
        throw new ShowbyError(
          "forbidden",
          "Only an admin may sign out another device. Any device may sign itself out.",
          { hint: "Sign out on that device, or use one signed in with the admin scope." },
        );
      }
      const row = anySession(input.id);
      if (!row || stateOf(row, now) === "thrown")
        return { revoked: false, ended: 0, pluginsOff: 0 };
      // Signing itself out is leaving; signing out any other, even one that
      // has already left or lapsed, is throwing it out.
      if (own) {
        leaveSession(input.id, now);
        return { revoked: true, ended: 0, pluginsOff: 0 };
      }
      const ended = descendants(`session:${input.id}`, now);
      return throwingOut(() => {
        throwOutSession(input.id, now);
        return { revoked: true, ended };
      });
    },

    renameSession(actor, input, now) {
      const id = input.id ?? actor.sessionId;
      if (id === undefined) {
        throw new ShowbyError("invalid", "Only a signed-in browser has a session to rename.", {
          hint: "Pass the id of the session to rename.",
        });
      }
      const own = id === actor.sessionId;
      const personLevel = actor.scopes.includes("answer") || actor.scopes.includes("review");
      if (!actor.scopes.includes("admin") && !(own && personLevel)) {
        throw new ShowbyError(
          "forbidden",
          own
            ? "This device may not rename itself: that needs the answer or review scope."
            : "Only an admin may rename another device.",
        );
      }
      if (!workingSession(id, now)) {
        throw new ShowbyError("not_found", `There is no signed-in device ${id}.`);
      }
      sql.run("UPDATE sessions SET label = ? WHERE id = ?", cleanLabel(input.label), id);
      return toSession(anySession(id)!, now, actor.sessionId);
    },

    startPairing(actor, input, now) {
      // By default a new device gets the caller's scopes without ask and
      // without admin: a phone rarely needs to make tokens or install
      // plugins, and a stolen one is worse with them. Admin must be asked for.
      const scopes = input?.scopes
        ? [...new Set(input.scopes)]
        : actor.scopes.filter((scope) => scope !== "ask" && scope !== "admin");
      const missing = scopes.filter((scope) => !actor.scopes.includes(scope));
      if (missing.length > 0) {
        throw new ShowbyError(
          "forbidden",
          `A new device can only get scopes you hold, and you do not hold ${missing.join(", ")}.`,
          { hint: `Ask for some of: ${actor.scopes.join(", ")}.` },
        );
      }
      if (scopes.length === 0) {
        throw new ShowbyError("invalid", "A device signed in this way could do nothing.", {
          hint: "Name the scopes it should have, such as --scope answer, or --admin to include admin.",
        });
      }
      const parent = parentOf(actor);
      // Refuse now rather than hand out a pairing that cannot be redeemed.
      checkRoom(parent, "session", now);
      // A maker's new pairing replaces its own unused one; another maker's is never touched.
      sql.run("DELETE FROM pairings WHERE parent = ? OR expires_at <= ?", parent, now);
      const outstanding = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM pairings")[0]!.n;
      if (outstanding >= MAX_PAIRINGS) {
        refuseLimit(
          `${MAX_PAIRINGS} sign-in links and codes are waiting to be used, the most at once.`,
          "Try again in a few minutes, when they have run out. " + SIGN_OUT_HINT,
        );
      }
      const secret = base64url(random(24));
      const { code, hash } = makeCode();
      const expiresAt = later(now, PAIRING_MS);
      sql.run(
        `INSERT INTO pairings (parent, scopes, project, lane, label, secret_hash, code_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        parent,
        JSON.stringify(scopes),
        actor.project ?? null,
        actor.lane ?? null,
        input?.label ?? null,
        sha256Hex(secret),
        hash,
        now,
        expiresAt,
      );
      // The server puts its own origin in front of the path.
      return { code: `${code.slice(0, 4)}-${code.slice(4)}`, url: `/pair#${secret}`, expiresAt };
    },

    listPasskeys(_actor, _input, now) {
      const rows = sql
        .all<PasskeyRow>("SELECT * FROM passkeys ORDER BY id")
        .filter((row) => notThrown(row.parent, now));
      return { passkeys: rows.map((row) => toPasskey(row, now)) };
    },

    removePasskey(_actor, input, now) {
      const ended = descendants(`passkey:${input.id}`, now);
      return throwingOut(() => {
        const removed = dropPasskey(input.id, now);
        return { removed, ended: removed ? ended : 0 };
      });
    },
  };

  const methods: DeviceMethods = {
    createSession,

    authenticateSession(secret) {
      if (!secret.startsWith(SESSION_PREFIX)) return null;
      return sql.transaction(() => {
        const now = iso();
        const row = sql.all<SessionRow>(
          "SELECT * FROM sessions WHERE secret_hash = ?",
          sha256Hex(secret),
        )[0];
        if (!row || !workingSession(row.id, now)) return null;
        if (Date.parse(now) - Date.parse(row.last_used_at) >= TOUCH_MS) {
          sql.run("UPDATE sessions SET last_used_at = ? WHERE id = ?", now, row.id);
        }
        return toActor(row);
      });
    },

    sessionInfo(id) {
      const row = workingSession(id, iso());
      return row ? { id: row.id, label: row.label } : null;
    },

    tokenLive(id) {
      return notThrown(`token:${id}`, iso());
    },

    requireLive(actor) {
      if (actor.sessionId !== undefined) {
        if (!workingSession(actor.sessionId, iso())) noLongerWorks();
      } else if (actor.tokenId !== undefined) {
        if (!methods.tokenLive(actor.tokenId)) noLongerWorks();
      }
    },

    endSession(id) {
      sql.transaction(() => leaveSession(id, iso()));
    },

    redeemPairing(request, label, fallback) {
      return sql.transaction(() => {
        const now = iso();
        sql.run("DELETE FROM pairings WHERE expires_at <= ?", now);
        let row: PairingRow | undefined;
        if (request.secret !== undefined) {
          row = sql.all<PairingRow>(
            "SELECT * FROM pairings WHERE secret_hash = ?",
            sha256Hex(request.secret),
          )[0];
          if (!row) return null;
        } else {
          // Every wrong code is hashed and looked up the same way, so a wrong,
          // spent, expired or voided code takes the same path and answer.
          const code = normalizeCode(request.code ?? "");
          row = sql.all<PairingRow>(
            "SELECT * FROM pairings WHERE code_hash = ?",
            sha256Hex(code),
          )[0];
          if (!row) {
            countFailure(now);
            return null;
          }
        }
        // Using either secret spends both.
        sql.run("DELETE FROM pairings WHERE id = ?", row.id);
        // A pairing whose maker no longer works is worth nothing.
        if (!works(row.parent, now)) return null;
        const scopes = JSON.parse(row.scopes) as Scope[];
        // The name the maker chose (showby signin --label) wins over the one
        // the new device guesses for itself.
        const name = cleanLabel(row.label ?? label ?? fallback);
        const made = createSession({
          scopes,
          project: row.project,
          lane: row.lane,
          via: "pairing",
          label: name,
          parent: row.parent,
        });
        emit("device.paired", now, {
          data: { session: made.actor.sessionId, label: name, scopes },
        });
        return made;
      });
    },

    challengeKey() {
      return privateValue(CHALLENGE_KEY, () => base64url(random(32)));
    },

    spendChallenge(nonce, expiresAt) {
      return sql.transaction(() => {
        const now = iso();
        if (expiresAt <= now) return false;
        sql.run("DELETE FROM spent_challenges WHERE expires_at <= ?", now);
        if (sql.all("SELECT nonce FROM spent_challenges WHERE nonce = ?", nonce).length > 0) {
          return false;
        }
        sql.run("INSERT INTO spent_challenges (nonce, expires_at) VALUES (?, ?)", nonce, expiresAt);
        return true;
      });
    },

    passkeyUserId() {
      return privateValue(USER_ID_KEY, () => base64url(random(16)));
    },

    passkeyCredentials() {
      return sql
        .all<{ credential_id: string; transports: string }>(
          "SELECT credential_id, transports FROM passkeys ORDER BY id",
        )
        .map((row) => ({ id: row.credential_id, transports: JSON.parse(row.transports) }));
    },

    passkeyFor(credentialId) {
      const row = sql.all<PasskeyRow>(
        "SELECT * FROM passkeys WHERE credential_id = ?",
        credentialId,
      )[0];
      if (!row || !notThrown(row.parent, iso())) return null;
      return {
        id: row.id,
        publicKey: row.public_key,
        algorithm: row.algorithm,
        signCount: row.sign_count,
        origin: row.origin,
        rpId: row.rp_id,
      };
    },

    addPasskey(actor, passkey) {
      return sql.transaction(() => {
        const now = iso();
        const parent = parentOf(actor);
        if (!works(parent, now)) noLongerWorks();
        if (
          sql.all("SELECT id FROM passkeys WHERE credential_id = ?", passkey.credentialId).length
        ) {
          throw new ShowbyError("conflict", "That passkey is already added.");
        }
        checkRoom(parent, "passkey", now);
        // A passkey's sign-ins sit one level below it; one that could never
        // sign in is refused here instead.
        if (depthBelow(parent) + 2 > MAX_DEPTH) {
          refuseLimit(
            `A passkey added here could never sign in: its sign-ins would be more than ${MAX_DEPTH} steps from the person token.`,
            "Add the passkey from a device nearer the start: one signed in with the person token, or with a token it made.",
          );
        }
        const id = sql.all<{ id: number }>(
          `INSERT INTO passkeys (credential_id, public_key, algorithm, transports, origin, rp_id, label, scopes, project, lane, sign_count, parent, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          passkey.credentialId,
          passkey.publicKey,
          passkey.algorithm,
          JSON.stringify(passkey.transports),
          passkey.origin,
          passkey.rpId,
          cleanLabel(passkey.label),
          JSON.stringify([...new Set(actor.scopes)]),
          actor.project ?? null,
          actor.lane ?? null,
          passkey.signCount,
          parent,
          now,
        )[0]!.id;
        return toPasskey(passkeyRow(id)!, now);
      });
    },

    passkeySignIn(id, signCount, label) {
      return sql.transaction(() => {
        const row = passkeyRow(id);
        const now = iso();
        // Checked again here, after the server's checks, in the same transaction as the write.
        if (!row || !notThrown(row.parent, now)) return null;
        // A counter that does not go up means the key may have been copied.
        if ((row.sign_count !== 0 || signCount !== 0) && signCount <= row.sign_count) return null;
        sql.run(
          "UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?",
          signCount,
          now,
          id,
        );
        return createSession({
          scopes: JSON.parse(row.scopes) as Scope[],
          project: row.project,
          lane: row.lane,
          via: "passkey",
          label,
          parent: `passkey:${row.id}`,
        });
      });
    },

    adoptPersonToken(mark) {
      sql.transaction(() => {
        const stored = sql.all<{ value: string }>(
          "SELECT value FROM private WHERE key = ?",
          PERSON_MARK_KEY,
        )[0]?.value;
        if (stored === mark) return;
        if (stored !== undefined) {
          clearOutside("person", iso(), false);
          endChildren("person", iso());
        }
        sql.run(
          "INSERT INTO private (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          PERSON_MARK_KEY,
          mark,
        );
      });
    },
  };

  return {
    handlers,
    methods,
    revokeToken(tokenId, now) {
      const ended = descendants(`token:${tokenId}`, now);
      return throwingOut(() => {
        throwOutToken(tokenId, now);
        return { ended };
      });
    },
    newToken(actor, input, now) {
      const parent = parentOf(actor);
      const person = actor.sessionId === undefined && actor.tokenId === undefined;
      if (!person) {
        const missing = input.scopes.filter((scope) => !actor.scopes.includes(scope));
        if (missing.length > 0) {
          throw new ShowbyError(
            "forbidden",
            `A token can only get scopes you hold, and you do not hold ${missing.join(", ")}.`,
            { hint: `Ask for some of: ${actor.scopes.join(", ")}.` },
          );
        }
        for (const [what, mine, asked] of [
          ["project", actor.project, input.project],
          ["lane", actor.lane, input.lane],
        ] as const) {
          if (mine !== undefined && asked !== undefined && asked !== mine) {
            throw new ShowbyError(
              "forbidden",
              `You are limited to the ${what} "${mine}", so a token you make is limited to it too.`,
              { hint: `Leave out --${what}, or give "${mine}".` },
            );
          }
        }
      }
      if (!works(parent, now)) noLongerWorks();
      checkRoom(parent, "token", now);
      return {
        parent,
        project: actor.project ?? input.project ?? null,
        lane: actor.lane ?? input.lane ?? null,
      };
    },
    madeBy: (parent) => madeBy(parent, iso()),
    descendants: (parent) => descendants(parent, iso()),
    makerWorks: (parent) => works(parent, iso()),
  };
}
