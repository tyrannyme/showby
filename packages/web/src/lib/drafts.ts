// Half-typed answers stay in this tab across navigation and reloads. Only
// restore them after /me confirms the same session is still using the tab.
import type { Me } from "@showby/protocol";

const KEY = "showby.drafts";
const drafts = new Map<number, string>();
let owner: number | "open" | undefined;

export function restoreDrafts(me: Pick<Me, "open" | "session">) {
  const session = me.open ? "open" : me.session?.id;
  if (owner === session) return;
  owner = session;
  drafts.clear();
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (session !== undefined && saved?.owner === session && Array.isArray(saved.drafts)) {
      for (const pair of saved.drafts) {
        if (Array.isArray(pair) && Number.isSafeInteger(pair[0]) && typeof pair[1] === "string")
          drafts.set(pair[0], pair[1]);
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
    if (owner === undefined || !drafts.size) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify({ owner, drafts: [...drafts] }));
  } catch {
    // Storage is off or full. The answer field still works.
  }
}

// The queue can show a replacement before the feed tells us to carry its draft.
export function draftOf(id: number, replaces?: number): string {
  return drafts.get(id) ?? (replaces === undefined ? "" : (drafts.get(replaces) ?? ""));
}

export function keepDraft(id: number, text: string) {
  // Clearing the line is also an edit. A delayed replacement must not refill it.
  drafts.set(id, text);
  save();
}

export function clearDrafts() {
  owner = undefined;
  drafts.clear();
  save();
}

export function dropDraft(id: number) {
  if (drafts.delete(id)) save();
}

/** A new version takes the old one's draft, unless it has one of its own. */
export function carryDraft(from: number, to: number) {
  const draft = drafts.get(from);
  if (draft && !drafts.has(to)) drafts.set(to, draft);
  dropDraft(from);
}
