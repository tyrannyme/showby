// Opening a page file. The server says where it opens (an address of its own, good for a while),
// what it is made of, and whether it runs by itself, such as a game, which waits for the person to
// start it. The page itself is never read here: only its frame does that.
import { type PageProgress, type PageView, PATHS } from "@showby/protocol";
import { early } from "./early.ts";

export type OpenPage = Pick<PageView, "url" | "runs">;

/** A page's address works for at least 12 hours; one kept longer than this is asked for again. */
const KEPT_MS = 6 * 60 * 60 * 1000;
const known = new Map<string, { page: OpenPage; at: number }>();

/** What is known without asking: a page opened before. */
export function openPageKnown(url: string): OpenPage | undefined {
  const kept = known.get(url);
  return kept && Date.now() - kept.at < KEPT_MS ? kept.page : undefined;
}

/** Where the page file at this address opens. Throws what the person should read. */
export async function openPage(url: string): Promise<OpenPage> {
  const before = openPageKnown(url);
  if (before) return before;
  const path = PATHS.page(url);
  const response =
    (await early(path)) ??
    (await fetch(path).catch(() => {
      throw new Error("Showby could not be reached. Check your connection.");
    }));
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new Error(body?.error?.message ?? `Showby answered with an error (${response.status}).`);
  }
  const { url: at, runs } = (await response.json()) as PageView;
  const page = { url: at, runs };
  known.set(url, { page, at: Date.now() });
  return page;
}

export const forgetPage = (url: string) => void known.delete(url);

/** A message from a page's frame about its loading, or null for any other. The page could send one
 * itself; it can only misreport its own loading. */
export function progressIn(data: unknown): PageProgress | null {
  const said = (data as { showbyPage?: Partial<PageProgress> } | null)?.showbyPage;
  if (!said || typeof said !== "object") return null;
  const { state, unit, done, total } = said;
  if (state !== "loading" && state !== "ready" && state !== "failed") return null;
  if (typeof done !== "number" || typeof total !== "number" || !(done >= 0)) return null;
  return {
    state,
    painted: said.painted === true,
    unit: unit === "bytes" ? "bytes" : "files",
    done: Math.min(done, total),
    total,
  };
}

/** Starts the page waiting on screen at this address; false when none waits. The full-size view
 * draws last, so its copy wins over the stage's. */
export function startPage(url: string): boolean {
  const button = [
    ...document.querySelectorAll<HTMLElement>(`[data-start-page="${CSS.escape(url)}"]`),
  ]
    .filter((each) => each.checkVisibility({ visibilityProperty: true }))
    .at(-1);
  button?.click();
  return !!button;
}
