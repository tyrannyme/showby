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
