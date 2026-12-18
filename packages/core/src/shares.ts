// Sharing one ask with a friend. A link hangs from the device that made it, as a token does, and
// works while it is live, its ask is open and nothing above it was thrown out. The friend spends it
// on a guest session that can read that ask and give one opinion on it, and nothing else.
import {
  type Actor,
  type AskState,
  type Choice,
  type EventType,
  type FriendView,
  GUEST_PREFIX,
  readShareSecret,
  SHARE_SECRET,
  type Opinion,
  type OpinionInput,
  type Output,
  SHARE,
  shareSnoozeEnd,
  type ShareLink,
  ShowbyError,
  type TakeFile,
} from "@showby/protocol";
import type { Parent } from "./devices.ts";
import type { Sql } from "./ports.ts";
import { sha256Hex } from "./sha256.ts";
import { base64url, present } from "./util.ts";

/** The migration that adds links and their guests. */
export const SHARE_TABLES = [
  `CREATE TABLE shares (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ask_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    secret_hash TEXT NOT NULL UNIQUE,
    parent TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    opinion TEXT,
    opinion_at TEXT
  )`,
  `CREATE INDEX shares_ask ON shares (ask_id)`,
  `CREATE TABLE share_guests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    share_id INTEGER NOT NULL,
    secret_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX share_guests_share ON share_guests (share_id)`,
];

interface ShareRow {
  id: number;
  ask_id: number;
  label: string;
  parent: Parent;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  opinion: string | null;
  opinion_at: string | null;
}

/** A friend's view as it stands, with what the notifier says about it. */
export interface StandingView {
  share: number;
  askId: number;
  project: string;
  question: string;
  label: string;
  /** The choice's label, or "None of these". */
  pick?: string;
  text?: string;
  at: string;
}

interface AskFacts {
  id: number;
  project: string;
  lane: string;
  question: string;
  note: string | null;
  choices: string;
  state: AskState;
  kind: string;
  snoozed_until: string | null;
}

export interface ShareDeps {
  sql: Sql;
  random: (bytes: number) => Uint8Array;
  now: () => string;
  emit: (type: EventType, at: string, askId: number, where: AskFacts, data?: unknown) => void;
  files: (askId: number) => TakeFile[];
  /** Nothing above this maker was thrown out. */
  notThrown: (parent: Parent) => boolean;
}

const HOUR_MS = 60 * 60 * 1000;
const later = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

const ASK_PLACES =
  "Ask the person who sent it for a new link, if they still want to know what you think.";

function ended(message: string): ShowbyError {
  return new ShowbyError("unauthorized", message, { hint: ASK_PLACES });
}

function toLink(row: ShareRow): ShareLink {
  return { id: row.id, label: row.label, createdAt: row.created_at, expiresAt: row.expires_at };
}

function toOpinion(row: ShareRow): Opinion {
  const given = JSON.parse(row.opinion!) as OpinionInput;
  return present({
    share: row.id,
    label: row.label,
    choice: given.choice,
    text: given.text,
    at: row.opinion_at!,
  });
}

export function createShares(deps: ShareDeps) {
  const { sql } = deps;

  const askFacts = (id: number) =>
    sql.all<AskFacts>("SELECT * FROM asks WHERE id = ?", id)[0] as AskFacts;
  const shareRow = (id: number) =>
    sql.all<ShareRow>("SELECT * FROM shares WHERE id = ?", id)[0] as ShareRow | undefined;

  /** Why a link no longer works, or null while it does. */
  function whyEnded(share: ShareRow | undefined, now: string): ShowbyError | null {
    if (!share) return ended("This link does not work: it was copied wrong, or it has ended.");
    const ask = askFacts(share.ask_id);
    if (ask?.state === "answered") {
      return ended("The question this link showed has been answered, so the link has ended.");
    }
    if (ask?.state !== "open") {
      return ended("The question this link showed was taken back, so the link has ended.");
    }
    if (share.revoked_at !== null) return ended("The person who sent this link turned it off.");
    if (share.expires_at <= now) {
      return ended(`This link ran out: a link lasts ${SHARE.days} days.`);
    }
    if (!deps.notThrown(share.parent)) return ended("This link has ended.");
    return null;
  }

  function liveLinks(askId: number, now: string): ShareRow[] {
    return sql
      .all<ShareRow>(
        "SELECT * FROM shares WHERE ask_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY id",
        askId,
        now,
      )
      .filter((row) => deps.notThrown(row.parent));
  }

  function view(share: ShareRow): Output<"sharedAsk"> {
    const ask = askFacts(share.ask_id);
    return present({
      askId: ask.id,
      question: ask.question,
      note: ask.note,
      choices: JSON.parse(ask.choices) as Choice[],
      files: deps.files(ask.id),
      label: share.label,
      expiresAt: share.expires_at,
      opinion: share.opinion === null ? null : toOpinion(share),
    });
  }

  function guestRow(actor: Actor): ShareRow {
    return shareRow(actor.shareId!)!;
  }

  const handlers = {
    shareAsk(input: { id: number; label: string }, now: string, parent: Parent) {
      const ask = askFacts(input.id);
      const label = input.label.replace(/\s+/g, " ");
      const live = liveLinks(ask.id, now);
      if (live.length >= SHARE.maxLinks) {
        throw new ShowbyError(
          "conflict",
          `Ask ${ask.id} already has ${SHARE.maxLinks} links, the most one ask may have.`,
          { hint: "Revoke a link you no longer need (Share, then Revoke), then share again." },
        );
      }
      const same = live.find((row) => row.label.toLowerCase() === label.toLowerCase());
      if (same) {
        throw new ShowbyError("conflict", `${same.label} already has a link to ask ${ask.id}.`, {
          hint: `Revoke that link to make a new one, or give another name.`,
        });
      }
      const secret = shareSecret(deps.random);
      const expiresAt = later(now, SHARE.days * 24 * HOUR_MS);
      const id = sql.all<{ id: number }>(
        `INSERT INTO shares (ask_id, label, secret_hash, parent, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
        ask.id,
        label,
        sha256Hex(secret),
        parent,
        now,
        expiresAt,
      )[0]!.id;
      // Put away until the first opinion, like "not now"; a later "not now" already given stands.
      const until = shareSnoozeEnd(now);
      const snoozes = ask.snoozed_until === null || ask.snoozed_until < until;
      if (snoozes) sql.run("UPDATE asks SET snoozed_until = ? WHERE id = ?", until, ask.id);
      deps.emit("ask.shared", now, ask.id, ask, {
        share: id,
        label,
        by: parent,
        ...(snoozes ? { until } : {}),
      });
      // The server puts its own origin in front of the path.
      return { share: toLink(shareRow(id)!), url: `/shared#${secret}` };
    },

    revokeShare(input: { id: number }, now: string) {
      const row = shareRow(input.id);
      if (!row) throw new ShowbyError("not_found", `There is no link ${input.id}.`);
      if (row.revoked_at !== null) return { revoked: false };
      sql.run("UPDATE shares SET revoked_at = ? WHERE id = ?", now, row.id);
      const ask = askFacts(row.ask_id);
      deps.emit("ask.unshared", now, ask.id, ask, { share: row.id, label: row.label });
      return { revoked: true };
    },

    sharedAsk(actor: Actor) {
      return view(guestRow(actor));
    },

    giveOpinion(actor: Actor, input: OpinionInput, now: string) {
      const share = guestRow(actor);
      const ask = askFacts(share.ask_id);
      const choices = JSON.parse(ask.choices) as Choice[];
      if (input.choice !== undefined && choices.length === 0) {
        throw new ShowbyError(
          "invalid",
          "This question has no choices: say what you think in a line.",
        );
      }
      if (typeof input.choice === "number" && !choices[input.choice]) {
        throw new ShowbyError(
          "invalid",
          `There is no choice ${input.choice}; the choices are 0 to ${choices.length - 1}.`,
        );
      }
      const opinion = present({ choice: input.choice, text: input.text });
      sql.run(
        "UPDATE shares SET opinion = ?, opinion_at = ? WHERE id = ?",
        JSON.stringify(opinion),
        now,
        share.id,
      );
      const choiceLabel =
        typeof input.choice === "number" ? choices[input.choice]!.label : undefined;
      deps.emit("ask.opinion", now, ask.id, ask, {
        share: share.id,
        label: share.label,
        ...opinion,
        ...(choiceLabel === undefined ? {} : { choiceLabel }),
      });
      // The first opinion ends the snooze sharing set; the ask rejoins the line where its age puts it.
      const links = sql.all<{ created_at: string }>(
        "SELECT created_at FROM shares WHERE ask_id = ?",
        ask.id,
      );
      if (
        ask.snoozed_until !== null &&
        links.some((link) => shareSnoozeEnd(link.created_at) === ask.snoozed_until)
      ) {
        sql.run("UPDATE asks SET snoozed_until = NULL WHERE id = ?", ask.id);
        deps.emit("ask.unsnoozed", now, ask.id, ask, { by: "opinion" });
      }
      return view(shareRow(share.id)!);
    },
  };

  /** A guest's access from its cookie, or why it has none. */
  function guest(secret: string): { actor: Actor; askId: number } | { error: ShowbyError } {
    const now = deps.now();
    const share = secret.startsWith(GUEST_PREFIX)
      ? sql.all<ShareRow>(
          `SELECT s.* FROM share_guests g JOIN shares s ON s.id = g.share_id WHERE g.secret_hash = ?`,
          sha256Hex(secret),
        )[0]
      : undefined;
    const error = whyEnded(share, now);
    return error ? { error } : { actor: { scopes: [], shareId: share!.id }, askId: share!.ask_id };
  }

  return {
    handlers,
    whyEnded: (shareId: number) => whyEnded(shareRow(shareId), deps.now()),
    guest,

    /** Spends a link's secret on a guest session. The link stays usable, for the friend's other devices. */
    openShare(secret: string): { secret: string; actor: Actor } | { error: ShowbyError } {
      return sql.transaction(() => {
        const now = deps.now();
        const share = sql.all<ShareRow>(
          "SELECT * FROM shares WHERE secret_hash = ?",
          sha256Hex(readShareSecret(secret)),
        )[0];
        const error = whyEnded(share, now);
        if (error) return { error };
        const guestSecret = GUEST_PREFIX + base64url(deps.random(32));
        sql.run(
          "INSERT INTO share_guests (share_id, secret_hash, created_at) VALUES (?, ?, ?)",
          share!.id,
          sha256Hex(guestSecret),
          now,
        );
        // Only someone holding the link can cause this, so its oldest guest gives way.
        sql.run(
          `DELETE FROM share_guests WHERE share_id = ? AND id NOT IN
             (SELECT id FROM share_guests WHERE share_id = ? ORDER BY id DESC LIMIT ?)`,
          share!.id,
          share!.id,
          SHARE.guestsPerLink,
        );
        return { secret: guestSecret, actor: { scopes: [], shareId: share!.id } };
      });
    },

    /** The friends' views standing on an ask, as an answer sends them: with each pick's label. */
    viewsFor(askId: number): FriendView[] {
      const choices = JSON.parse(askFacts(askId).choices) as Choice[];
      return sql
        .all<ShareRow>(
          "SELECT * FROM shares WHERE ask_id = ? AND opinion IS NOT NULL ORDER BY id",
          askId,
        )
        .map((row) => {
          const { label, choice, text, at } = toOpinion(row);
          const choiceLabel = typeof choice === "number" ? choices[choice]?.label : undefined;
          return present({ label, choice, choiceLabel, text, at });
        });
    },

    /** Every view standing now, oldest first: on open asks, through links that still work. */
    standingViews(): StandingView[] {
      const rows = sql.all<ShareRow & { project: string; question: string; choices: string }>(
        `SELECT s.*, a.project, a.question, a.choices FROM shares s JOIN asks a ON a.id = s.ask_id
         WHERE s.opinion IS NOT NULL AND s.revoked_at IS NULL AND s.expires_at > ? AND a.state = 'open'
         ORDER BY s.opinion_at, s.id`,
        deps.now(),
      );
      return rows
        .filter((row) => deps.notThrown(row.parent))
        .map((row) => {
          const { share, label, choice, text, at } = toOpinion(row);
          const choices = JSON.parse(row.choices) as Choice[];
          const pick =
            choice === "none"
              ? "None of these"
              : typeof choice === "number"
                ? choices[choice]?.label
                : undefined;
          return present({
            share,
            askId: row.ask_id,
            project: row.project,
            question: row.question,
            label,
            pick,
            text,
            at,
          });
        });
    },

    /** The ask's opinions, and its links while it is open. */
    fieldsFor(askId: number, state: AskState) {
      const rows = sql.all<ShareRow>(
        "SELECT * FROM shares WHERE ask_id = ? AND opinion IS NOT NULL ORDER BY id",
        askId,
      );
      const links = state === "open" ? liveLinks(askId, deps.now()) : [];
      return {
        opinions: rows.length > 0 ? rows.map(toOpinion) : undefined,
        shares: links.length > 0 ? links.map(toLink) : undefined,
      };
    },
  };
}

/** A new link's secret (`SHARE_SECRET`). Rejection sampling keeps every character equally likely. */
function shareSecret(random: (bytes: number) => Uint8Array): string {
  const { alphabet, groups, group } = SHARE_SECRET;
  const limit = 256 - (256 % alphabet.length);
  let chars = "";
  while (chars.length < groups * group) {
    for (const byte of random(32)) {
      if (byte < limit && chars.length < groups * group) chars += alphabet[byte % alphabet.length];
    }
  }
  return chars.match(new RegExp(`.{${group}}`, "g"))!.join("-");
}
