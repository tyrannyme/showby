// The Pace form's edits: numbers kept as typed, held lanes as what was added and removed, so
// saving sends only what changed and keeps a lane held elsewhere meanwhile.
import { NOT_NOW_MAX_MINUTES, Settings, type SettingsChange } from "@showby/protocol";

type Price = keyof Settings["price"];
export type PaceKey = "windowSeconds" | "laneLimit" | "quickLimit" | "notNowMinutes" | Price;

export interface PaceEdits {
  /** The text typed into each number field the person touched. */
  texts: Partial<Record<PaceKey, string>>;
  added: string[];
  removed: string[];
}

export const NO_EDITS: PaceEdits = { texts: {}, added: [], removed: [] };

const isPrice = (key: PaceKey): key is Price => key in Settings.shape.price.shape;

export function paceValue(settings: Settings, key: PaceKey): number {
  return isPrice(key) ? settings.price[key] : settings[key];
}

/** The number typed, or the line that says what the field needs. */
export function readPace(key: PaceKey, text: string): number | { problem: string } {
  const schema = isPrice(key) ? Settings.shape.price.shape[key] : Settings.shape[key];
  const value = Number(text);
  if (text.trim() !== "" && schema.safeParse(value).success) return value;
  if (key === "laneLimit" || key === "quickLimit")
    return { problem: "Needs a whole number above 0." };
  if (key === "notNowMinutes") {
    return { problem: `Needs a number above 0, at most ${NOT_NOW_MAX_MINUTES}.` };
  }
  if (key === "windowSeconds") return { problem: "Needs a number above 0." };
  return { problem: "Needs a number of 0 or more." };
}

/** The held lanes as the person sees them: the list now, with their own edits applied. */
export function heldAfter(heldLanes: string[], edits: PaceEdits): string[] {
  return [
    ...heldLanes.filter((pattern) => !edits.removed.includes(pattern)),
    ...edits.added.filter((pattern) => !heldLanes.includes(pattern)),
  ];
}

export function holdLane(edits: PaceEdits, pattern: string): PaceEdits {
  return edits.removed.includes(pattern)
    ? { ...edits, removed: edits.removed.filter((each) => each !== pattern) }
    : { ...edits, added: [...edits.added, pattern] };
}

export function unholdLane(edits: PaceEdits, pattern: string): PaceEdits {
  return edits.added.includes(pattern)
    ? { ...edits, added: edits.added.filter((each) => each !== pattern) }
    : { ...edits, removed: [...edits.removed, pattern] };
}

/**
 * The numbers that differ from `settings`, or null while a field holds something that is not a
 * valid number. Held lanes are left to the save, which applies them to the list as it is then.
 */
export function paceChange(settings: Settings, edits: PaceEdits): SettingsChange | null {
  const change: SettingsChange = {};
  const price: Partial<Settings["price"]> = {};
  for (const [key, text] of Object.entries(edits.texts) as [PaceKey, string][]) {
    const value = readPace(key, text);
    if (typeof value !== "number") return null;
    if (value === paceValue(settings, key)) continue;
    if (isPrice(key)) price[key] = value;
    else change[key] = value;
  }
  if (Object.keys(price).length > 0) change.price = price;
  return change;
}
