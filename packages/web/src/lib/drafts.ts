// Half-typed answers by ask, kept as long as the page is loaded, so moving to
// another screen and back (or a notification moving the page) keeps them.

const drafts = new Map<number, string>();

// The queue can show a replacement before the feed tells us to carry its draft.
export function draftOf(id: number, replaces?: number): string {
  return drafts.get(id) ?? (replaces === undefined ? "" : (drafts.get(replaces) ?? ""));
}

export function keepDraft(id: number, text: string) {
  // Clearing the line is also an edit. A delayed replacement must not refill it.
  drafts.set(id, text);
}

export function clearDrafts() {
  drafts.clear();
}

export function dropDraft(id: number) {
  drafts.delete(id);
}

/** A new version takes the old one's draft, unless it has one of its own. */
export function carryDraft(from: number, to: number) {
  const draft = drafts.get(from);
  if (draft && !drafts.has(to)) drafts.set(to, draft);
  drafts.delete(from);
}
