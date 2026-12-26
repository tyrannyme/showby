// Half-typed answers stay in this tab across navigation and reloads: the line, and the remarks
// on choices. Only restore them after /me confirms the same session is still using the tab.
import type { Me, Remark } from "@showby/protocol";

const KEY = "showby.drafts";
const drafts = new Map<number, string>();
/** Each ask's remarks by choice. */
const remarks = new Map<number, Map<number, string>>();
let owner: number | "open" | undefined;

export function restoreDrafts(me: Pick<Me, "open" | "session">) {
  const session = me.open ? "open" : me.session?.id;
  if (owner === session) return;
  owner = session;
  drafts.clear();
  remarks.clear();
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (session !== undefined && saved?.owner === session && Array.isArray(saved.drafts)) {
      for (const pair of saved.drafts) {
        if (Array.isArray(pair) && Number.isSafeInteger(pair[0]) && typeof pair[1] === "string")
          drafts.set(pair[0], pair[1]);
      }
      for (const [id, pairs] of Array.isArray(saved.remarks) ? saved.remarks : []) {
        if (!Number.isSafeInteger(id) || !Array.isArray(pairs)) continue;
        const kept = pairs.filter(
          (pair: unknown) =>
            Array.isArray(pair) && Number.isSafeInteger(pair[0]) && typeof pair[1] === "string",
        );
        if (kept.length) remarks.set(id, new Map(kept));
      }
    } else {
      sessionStorage.removeItem(KEY);
    }
  } catch {
    // Storage is off or unreadable. Keep drafts in memory.
  }
}

function save() {
  try {
    if (owner === undefined || (!drafts.size && !remarks.size)) sessionStorage.removeItem(KEY);
    else {
      const byAsk = [...remarks].map(([id, each]) => [id, [...each]]);
      sessionStorage.setItem(KEY, JSON.stringify({ owner, drafts: [...drafts], remarks: byAsk }));
    }
  } catch {
    // Storage is off or full. The answer field still works.
  }
}

// The queue can show a replacement before the feed tells us to carry its draft.
// `takenBack` is the line of an answer the person took back, until they change it here.
export function draftOf(id: number, replaces?: number, takenBack = ""): string {
  return drafts.get(id) ?? (replaces === undefined ? undefined : drafts.get(replaces)) ?? takenBack;
}

export function keepDraft(id: number, text: string) {
  // Clearing the line is also an edit. A delayed replacement must not refill it.
  drafts.set(id, text);
  save();
}

/** The remarks half-typed on an ask's choices, by choice. */
export function remarksOf(id: number): ReadonlyMap<number, string> {
  return remarks.get(id) ?? new Map();
}

/** The answers whose remarks were filled in again, so one the person removes stays removed. */
const refilled = new Set<number>();

/** An answer taken back brings its remarks back too, once, unless there are newer ones here. */
export function refillRemarks(id: number, verdict: number, before: readonly Remark[]) {
  if (refilled.has(verdict)) return;
  refilled.add(verdict);
  if (remarks.has(id)) return;
  for (const { choice, text } of before) keepRemark(id, choice, text);
}

/** The remarks to send: those with words, in the order of the choices. */
export function remarksToSend(id: number): Remark[] {
  return [...remarksOf(id)]
    .map(([choice, text]) => ({ choice, text: text.trim() }))
    .filter((remark) => remark.text)
    .toSorted((x, y) => x.choice - y.choice);
}

export function keepRemark(id: number, choice: number, text: string) {
  const each = remarks.get(id) ?? new Map<number, string>();
  if (text) each.set(choice, text);
  else each.delete(choice);
  if (each.size) remarks.set(id, each);
  else remarks.delete(id);
  save();
}

export function clearDrafts() {
  owner = undefined;
  drafts.clear();
  remarks.clear();
  save();
}

/** The ask was answered: its line and its remarks go. */
export function dropDraft(id: number) {
  const line = drafts.delete(id);
  if (remarks.delete(id) || line) save();
}

/** A new version takes the old one's draft, unless it has one of its own. */
export function carryDraft(from: number, to: number) {
  const draft = drafts.get(from);
  if (draft && !drafts.has(to)) drafts.set(to, draft);
  dropDraft(from);
}
