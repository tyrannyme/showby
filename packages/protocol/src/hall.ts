// The hall of fame: answered asks the person marked as models of a good ask. Agents read them
// before they make an ask of the same kind, and the lane that made one writes how it made it.
import { z } from "zod";
import { Ask, HallMark, LaneName, ProjectName } from "./model.ts";

export const HALL = {
  /** The person's line on why the ask is a model. */
  whyMax: 280,
  /** How it was made, in the maker's words: a few lines another agent can copy. */
  howMax: 1200,
} as const;

export const HallWhy = z
  .string()
  .trim()
  .max(HALL.whyMax, `Why it is a model is one line of at most ${HALL.whyMax} characters.`);

export const HallHow = z
  .string()
  .trim()
  .max(
    HALL.howMax,
    `How it was made is a few lines of at most ${HALL.howMax} characters: the method, not the story.`,
  );

/** The noun for each kind of file, one and many, as the hall says what an ask shows. */
export const FILE_NOUNS: Record<string, [string, string]> = {
  picture: ["picture", "pictures"],
  clip: ["clip", "clips"],
  sound: ["sound", "sounds"],
  page: ["page", "pages"],
};

/** What each `hall.changed` event's `change` means, in the record's words. */
export const HALL_CHANGES: Record<string, string> = {
  in: "put in the hall of fame",
  why: "why it is a model changed",
  out: "taken out of the hall of fame",
  how: "how it was made, written by its lane",
  "how cleared": "how it was made, cleared",
};

/** The words for an ask's history entry when it is a hall of fame change. */
export function hallWords(type: string, data: unknown): string | undefined {
  if (type !== "hall.changed") return undefined;
  const change = (data as { change?: unknown } | undefined)?.change;
  return (typeof change === "string" && HALL_CHANGES[change]) || "hall of fame changed";
}

export const HallEntry = HallMark.extend({ ask: Ask });
export type HallEntry = z.infer<typeof HallEntry>;

export const HallInput = z
  .object({
    /** Only this ask, when it is in the hall. */
    id: z.number().int().optional(),
    /** Only the asks made in this project, or this lane of it. */
    project: ProjectName.optional(),
    lane: LaneName.optional(),
  })
  .optional();

export const PutInHallInput = z.object({ id: z.number().int(), why: HallWhy.optional() });

export const WriteHowInput = z.object({
  id: z.number().int(),
  /** The lane writing it, which must be the lane that made the ask. The person names none. */
  project: ProjectName.optional(),
  lane: LaneName.optional(),
  /** Empty clears it. */
  how: HallHow,
});
