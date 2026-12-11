// Half-typed answers by ask, kept as long as the page is loaded, so moving to
// another screen and back (or a notification moving the page) keeps them.

const drafts = new Map<number, string>();

export function draftOf(id: number): string {
  return drafts.get(id) ?? "";
}

export function keepDraft(id: number, text: string) {
  if (text) drafts.set(id, text);
  else drafts.delete(id);
}

export function dropDraft(id: number) {
  drafts.delete(id);
}

/** A new version takes the old one's draft, unless it has one of its own. */
export function carryDraft(from: number, to: number) {
  const draft = drafts.get(from);
  if (draft && !drafts.has(to)) drafts.set(to, draft);
}
