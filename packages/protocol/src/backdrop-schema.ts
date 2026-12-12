import { z } from "zod";
import { BACKDROP_ANCHORS, EMPTY_HEADLINE_MAX, EMPTY_LINE_MAX } from "./backdrop.ts";

export const BackdropScheme = z.enum(["dark", "light"]);
export type BackdropScheme = z.infer<typeof BackdropScheme>;

export const BackdropOptions = z.object({
  fit: z.enum(["cover", "contain"]),
  anchor: z.enum(BACKDROP_ANCHORS),
  pixels: z.enum(["auto", "crisp", "smooth"]),
  /** From 0 to 1; null lets the page work it out so the words read at 4.5:1. */
  scrim: z.number().min(0).max(1).nullable(),
});
export type BackdropOptions = z.infer<typeof BackdropOptions>;

export const Backdrop = BackdropOptions.extend({
  /** Where to fetch it, with its version in it, so a changed picture is never served stale. */
  url: z.string(),
  mime: z.string(),
  size: z.number().int().nonnegative(),
  at: z.string(),
});
export type Backdrop = z.infer<typeof Backdrop>;

const Words = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep it to ${max} characters or fewer.`)
    .regex(/^[^\n\r]*$/, "Use one line, without line breaks.")
    .nullable();

export const EmptyWordsInput = z.object({
  headline: Words(EMPTY_HEADLINE_MAX).optional(),
  line: Words(EMPTY_LINE_MAX).optional(),
});

export const EmptyPage = z.object({
  dark: Backdrop.optional(),
  /** Without one, the light scheme uses the dark picture. */
  light: Backdrop.optional(),
  headline: z.string().optional(),
  line: z.string().optional(),
});
export type EmptyPage = z.infer<typeof EmptyPage>;

export const SetBackdropInput = BackdropOptions.partial().extend({
  /** "both" sets the dark picture and lets the light scheme use it too. */
  scheme: z.enum(["dark", "light", "both"]).default("both"),
  /** An uploaded picture. Leave it out to change only the options of the current one. */
  blob: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
