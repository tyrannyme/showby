import { AskState } from "@showby/protocol";

/** What the record list shows: words to find, a project and a state to keep to, and whether only
 * the person's favorites, which the list then calls Favorites. */
export type RecordFilters = { q?: string; project?: string; state?: AskState; favorites?: boolean };

/** The filters a record address names. Old addresses' lane and thing become words to find. */
export function readRecordFilters(raw: string): RecordFilters {
  const search = new URLSearchParams(raw);
  const state = search.get("state") ?? "";
  const words =
    search.get("q") ?? [search.get("lane"), search.get("thing")].filter(Boolean).join(" ");
  return {
    q: words.trim() || undefined,
    project: search.get("project") || undefined,
    state: (AskState.options as readonly string[]).includes(state)
      ? (state as AskState)
      : undefined,
    favorites: search.has("favorites") || undefined,
  };
}

/** The address of the record list with these filters. */
export function recordHref(filters: RecordFilters): string {
  const params = new URLSearchParams();
  if (filters.q?.trim()) params.set("q", filters.q.trim());
  if (filters.project) params.set("project", filters.project);
  if (filters.state) params.set("state", filters.state);
  if (filters.favorites) params.set("favorites", "1");
  const query = params.toString();
  return `/record${query ? `?${query}` : ""}`;
}

/** Why the list is empty, in the words of its filters. */
export function noMatch(filters: RecordFilters): string {
  const parts = [
    filters.q && `matching “${filters.q}”`,
    filters.project && `in ${filters.project}`,
    filters.state && `that are ${filters.state}`,
  ].filter(Boolean);
  if (filters.favorites) {
    return parts.length > 0
      ? `No favorites ${parts.join(" ")}.`
      : "No favorites yet. Tap the star on an ask or fyi to find it here again.";
  }
  return parts.length > 0 ? `No asks ${parts.join(" ")}.` : "No asks yet.";
}

// The list an ask was opened from, Record's or FYI's, so its way back returns to it as it was.
let lastList: { href: string; name: string } | null = null;

export function rememberList(href: string, name: string) {
  lastList = { href, name };
}

/** Opened from a link with no list before it, an fyi goes back to FYI and an ask to Record. */
export function listBack(fyi = false): { href: string; name: string } {
  return lastList ?? (fyi ? { href: "/fyi", name: "FYI" } : { href: "/record", name: "Record" });
}
