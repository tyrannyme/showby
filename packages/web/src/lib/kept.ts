// The main pages, which stay mounted once visited (app.tsx), and the address each shows.

export type Kept = "/" | "/quick" | "/review" | "/fyi" | "/record" | "/hall" | "/settings";

const PAGES = ["/", "/quick", "/review", "/fyi", "/record", "/hall"] as const;

/** The kept page an address shows, if any. Settings is one page for all its parts. */
export function keptSlot(path: string): Kept | null {
  if (/^\/settings(\/[^/]*)?$/.test(path)) return "/settings";
  return PAGES.find((page) => page === path) ?? null;
}

/** The part of settings an address opens, as `/settings/:part?` reads it. */
export function settingsPart(path: string): string | undefined {
  return path.split("/")[2] || undefined;
}
