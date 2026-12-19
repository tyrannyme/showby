// An agent puts asks back until a time, as the person's own "not now" does, and brings them
// back early. A snooze the person set is theirs: an agent never shortens it or ends it.
import { z } from "zod";
import { Ask, LaneName, NOT_NOW_MAX_MINUTES, ProjectName } from "./model.ts";

/** Some asks by id, or every unanswered ask of one lane: never both, never neither. */
const Which = z.object({
  ids: z.array(z.number().int()).min(1).max(200).optional(),
  project: ProjectName.optional(),
  lane: LaneName.optional(),
});

const oneWay = (which: z.infer<typeof Which>) =>
  (which.ids === undefined) !== (which.lane === undefined);
const ONE_WAY = { message: "Name the asks by id, or one lane with lane (and project), not both." };

/** Until a time, or for minutes from when the server takes it: one of the two. */
export const SnoozeInput = Which.extend({
  until: z.iso.datetime({ offset: true }).optional(),
  minutes: z.number().positive().max(NOT_NOW_MAX_MINUTES).optional(),
})
  .refine(oneWay, ONE_WAY)
  .refine((input) => (input.until === undefined) !== (input.minutes === undefined), {
    message: "Give until or minutes, one of the two.",
  });
export const UnsnoozeInput = Which.refine(oneWay, ONE_WAY);

export const SnoozeResult = z.object({
  /** The asks changed, as they stand now. */
  asks: z.array(Ask),
  /** Asks named or in the lane that were left as they were, and why. */
  left: z.array(z.object({ ask: Ask, why: z.string() })),
});
export type SnoozeResult = z.infer<typeof SnoozeResult>;

/** A history line for a snooze event, or undefined for any other. `time` writes a moment. */
export function snoozeWords(
  type: string,
  data: unknown,
  time: (iso: string) => string = (iso) => iso,
): string | undefined {
  const { until, by } = (data ?? {}) as { until?: unknown; by?: unknown };
  if (type === "ask.snoozed") {
    const when = typeof until === "string" ? ` until ${time(until)}` : "";
    return by === "agent" ? `put back by an agent${when}` : `put back by the person${when}`;
  }
  if (type === "ask.unsnoozed") {
    if (by === "agent") return "brought back by an agent";
    if (by === "person") return "brought back by the person";
    return "came back by itself";
  }
  return undefined;
}
