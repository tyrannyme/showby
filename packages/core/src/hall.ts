// The hall of fame: answered asks the person marked as models of a good ask. Every signed-in
// caller reads it, whatever projects its token keeps to; only the person puts an ask in or takes
// it out; only the lane that made an ask writes how it made it, and the person may write, replace or
// clear it too, naming that lane.
import {
  type Actor,
  type Ask,
  DEFAULT_PROJECT,
  type EventType,
  type HallEntry,
  type HallMark,
  type Input,
  type Output,
  permits,
  ShowbyError,
  type Verdict,
} from "@showby/protocol";
import type { Sql, SqlValue } from "./ports.ts";
import { matchesPattern, present } from "./util.ts";

/** The migration that adds the hall. A taken-out ask keeps its row, with `out_at`. */
export const HALL_TABLES = [
  `CREATE TABLE hall (
    ask_id INTEGER PRIMARY KEY,
    since TEXT NOT NULL,
    why TEXT,
    how TEXT,
    how_at TEXT,
    out_at TEXT
  )`,
];

interface HallRow {
  ask_id: number;
  since: string;
  why: string | null;
  how: string | null;
  how_at: string | null;
  out_at: string | null;
}

interface AskPlace {
  id: number;
  project: string;
  lane: string;
  state: string;
  kind: string;
}

type Emit = (type: EventType, at: string, askId: number, where: AskPlace, data?: unknown) => void;

function markOf(row: HallRow): HallMark {
  return present({ since: row.since, why: row.why, how: row.how, howAt: row.how_at });
}

/**
 * The verdict as the hall shows it to anyone but the person: only what was chosen. Friends' views,
 * the person's own words and the files they attached stay on the page.
 */
function chosenOnly(verdict: Verdict): Verdict {
  const { answer } = verdict;
  const chosen =
    answer.kind === "choice"
      ? { kind: answer.kind, choice: answer.choice }
      : answer.kind === "picks"
        ? { kind: answer.kind, picks: answer.picks }
        : answer.kind === "custom"
          ? { kind: answer.kind, control: answer.control, value: answer.value }
          : { kind: answer.kind };
  return {
    id: verdict.id,
    askId: verdict.askId,
    at: verdict.at,
    answer: chosen as Verdict["answer"],
  };
}

function notIn(id: number): ShowbyError {
  return new ShowbyError("conflict", `Ask ${id} is not in the hall of fame.`, {
    hint: "Read the hall with: showby fame",
  });
}

export function createHall(deps: {
  sql: Sql;
  emit: Emit;
  /** The ask's row; throws `not_found` for none. */
  askRow: (id: number) => AskPlace;
  /** The ask as every operation returns it. */
  askOf: (id: number, now: string) => Ask;
}) {
  const { sql, emit, askRow, askOf } = deps;

  function row(id: number): HallRow | undefined {
    return sql.all<HallRow>("SELECT * FROM hall WHERE ask_id = ? AND out_at IS NULL", id)[0];
  }

  function entry(found: HallRow, now: string, actor: Actor): HallEntry {
    const ask = askOf(found.ask_id, now);
    if (ask.verdict && !permits("answer", actor.scopes)) ask.verdict = chosenOnly(ask.verdict);
    return { ...markOf(found), ask };
  }

  const handlers = {
    hall(actor: Actor, input: Input<"hall">, now: string): Output<"hall"> {
      const where = ["h.out_at IS NULL"];
      const params: SqlValue[] = [];
      for (const [key, test] of [
        ["id", "h.ask_id = ?"],
        ["project", "a.project = ?"],
        ["lane", "a.lane = ?"],
      ] as const) {
        const value = input?.[key];
        if (value === undefined) continue;
        where.push(test);
        params.push(value);
      }
      const rows = sql.all<HallRow>(
        `SELECT h.* FROM hall h JOIN asks a ON a.id = h.ask_id WHERE ${where.join(" AND ")}
         ORDER BY h.since DESC, h.ask_id DESC`,
        ...params,
      );
      return { entries: rows.map((each) => entry(each, now, actor)) };
    },

    /** Puts an answered ask in, or changes the why of one already in. */
    putInHall(actor: Actor, input: Input<"putInHall">, now: string): Output<"putInHall"> {
      const ask = askRow(input.id);
      if (ask.state !== "answered") {
        const what = ask.kind === "fyi" ? "an fyi, which has no answer" : `${ask.state}`;
        throw new ShowbyError(
          "conflict",
          `Ask ${ask.id} is ${what}. Only an answered ask goes in the hall of fame, since it shows what was chosen.`,
        );
      }
      const why = input.why === undefined ? undefined : input.why || null;
      const kept = sql.all<HallRow>("SELECT * FROM hall WHERE ask_id = ?", ask.id)[0];
      const already = kept !== undefined && kept.out_at === null;
      if (!kept) {
        sql.run("INSERT INTO hall (ask_id, since, why) VALUES (?, ?, ?)", ask.id, now, why ?? null);
      } else if (already) {
        // The same why again changes nothing, and says nothing.
        if (why === undefined || why === kept.why) return entry(kept, now, actor);
        sql.run("UPDATE hall SET why = ? WHERE ask_id = ?", why, ask.id);
      } else {
        // Back in: its how is kept, since the ask is the same ask.
        sql.run(
          "UPDATE hall SET since = ?, why = ?, out_at = NULL WHERE ask_id = ?",
          now,
          why === undefined ? kept.why : why,
          ask.id,
        );
      }
      emit("hall.changed", now, ask.id, ask, { change: already ? "why" : "in" });
      return entry(row(ask.id)!, now, actor);
    },

    takeOutOfHall(_actor: Actor, input: Input<"takeOutOfHall">, now: string) {
      const ask = askRow(input.id);
      if (!row(ask.id)) return { out: false };
      sql.run("UPDATE hall SET out_at = ? WHERE ask_id = ?", now, ask.id);
      emit("hall.changed", now, ask.id, ask, { change: "out" });
      return { out: true };
    },

    /** The maker lane writes, replaces or clears how it made the ask; so may the person, naming that
     * lane, or clear it naming none. */
    writeHow(actor: Actor, input: Input<"writeHow">, now: string): Output<"writeHow"> {
      const ask = askRow(input.id);
      const found = row(ask.id);
      if (!found) throw notIn(ask.id);
      const maker = `${ask.project}/${ask.lane}`;
      const how = input.how ?? "";
      if (input.lane === undefined) {
        if (how !== "" || !permits("answer", actor.scopes)) {
          throw new ShowbyError(
            "invalid",
            `Only the lane that made ask ${ask.id}, ${maker}, writes how it was made.`,
            {
              hint: `Run it from that lane, or name it: --project ${ask.project} --lane ${ask.lane}. The person may write, replace or clear it too, naming that lane.`,
            },
          );
        }
      } else {
        const project = input.project ?? DEFAULT_PROJECT;
        const fits =
          (actor.project === undefined || matchesPattern(actor.project, ask.project)) &&
          (actor.lane === undefined || matchesPattern(actor.lane, ask.lane));
        if (project !== ask.project || input.lane !== ask.lane) {
          throw new ShowbyError(
            "forbidden",
            `Only the lane that made ask ${ask.id}, ${maker}, may write how it was made; this is ${project}/${input.lane}.`,
          );
        }
        if (!fits) {
          throw new ShowbyError(
            "forbidden",
            `Only the lane that made ask ${ask.id}, ${maker}, may write how it was made, and this token may not use that lane.`,
          );
        }
      }
      // The same how again, or clearing none, changes nothing, and says nothing.
      if ((how || null) === found.how) return entry(found, now, actor);
      sql.run(
        "UPDATE hall SET how = ?, how_at = ? WHERE ask_id = ?",
        how || null,
        how ? now : null,
        ask.id,
      );
      emit("hall.changed", now, ask.id, ask, { change: how ? "how" : "how cleared" });
      return entry(row(ask.id)!, now, actor);
    },
  };

  return {
    handlers,
    /** Its mark while the ask is in the hall, for the ask's detail. */
    markFor(id: number): HallMark | undefined {
      const found = row(id);
      return found && markOf(found);
    },
    /** Whether the ask is in the hall: then any signed-in caller may read its files. */
    has: (id: number) => row(id) !== undefined,
  };
}
