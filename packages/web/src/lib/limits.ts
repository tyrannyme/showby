// The Limits form's edits: numbers kept as typed, held lanes as what was added and removed, so
// saving sends only what changed and keeps a lane held elsewhere meanwhile.
import { NOT_NOW_MAX_MINUTES, Settings, type SettingsChange } from "@showby/protocol";

export type LimitKey = "laneLimit" | "quickLimit" | "notNowMinutes";

export interface LimitEdits {
  /** The text typed into each number field the person touched. */
  texts: Partial<Record<LimitKey, string>>;
  added: string[];
  removed: string[];
}

export const NO_EDITS: LimitEdits = { texts: {}, added: [], removed: [] };

/** The number typed, or the line that says what the field needs. */
export function readLimit(key: LimitKey, text: string): number | { problem: string } {
  const value = Number(text);
  if (text.trim() !== "" && Settings.shape[key].safeParse(value).success) return value;
  if (key === "notNowMinutes") {
    return { problem: `Needs a number above 0, at most ${NOT_NOW_MAX_MINUTES}.` };
  }
  return { problem: "Needs a whole number above 0." };
}

/** The held lanes as the person sees them: the list now, with their own edits applied. */
export function heldAfter(heldLanes: string[], edits: LimitEdits): string[] {
  return [
    ...heldLanes.filter((pattern) => !edits.removed.includes(pattern)),
    ...edits.added.filter((pattern) => !heldLanes.includes(pattern)),
  ];
}

export function holdLane(edits: LimitEdits, pattern: string): LimitEdits {
  return edits.removed.includes(pattern)
    ? { ...edits, removed: edits.removed.filter((each) => each !== pattern) }
    : { ...edits, added: [...edits.added, pattern] };
}

export function unholdLane(edits: LimitEdits, pattern: string): LimitEdits {
  return edits.added.includes(pattern)
    ? { ...edits, added: edits.added.filter((each) => each !== pattern) }
    : { ...edits, removed: [...edits.removed, pattern] };
}

/**
 * The numbers that differ from `settings`, or null while a field holds something that is not a
 * valid number. Held lanes are left to the save, which applies them to the list as it is then.
 */
export function limitChange(settings: Settings, edits: LimitEdits): SettingsChange | null {
  const change: SettingsChange = {};
  for (const [key, text] of Object.entries(edits.texts) as [LimitKey, string][]) {
    const value = readLimit(key, text);
    if (typeof value !== "number") return null;
    if (value !== settings[key]) change[key] = value;
  }
  return change;
}
