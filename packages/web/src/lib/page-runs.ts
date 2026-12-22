// Whether a page file is a thing that runs, such as a game, or a thing to read, such as a report.
// The first waits for the person to start it. Told from the file itself, so an agent marks nothing
// and an ask made before this knew works too. A wrong "runs" costs one press.

import { early } from "./early.ts";

const has = (html: string, ...words: string[]) => words.some((word) => html.includes(word));

/** It draws in a loop, makes sound, reads a gamepad or plays media as soon as it opens. */
export function runsByItself(html: string): boolean {
  if (/<(?:video|audio)\b[^>]*\bautoplay\b/i.test(html)) return true;
  if (!/<script\b/i.test(html)) return false;
  if (has(html, "AudioContext", "WebAssembly", "getGamepads")) return true;
  const canvas = /<canvas\b/i.test(html) || html.includes("getContext(");
  if (html.includes("requestAnimationFrame")) return canvas || has(html, "keydown", "keyup");
  // The loop may be in a script fetched from elsewhere.
  return canvas && /<script\b[^>]*\bsrc\s*=/i.test(html);
}

const known = new Map<string, boolean>();

/** What is known without asking: a page opened before. */
export const pageRunsKnown = (url: string) => known.get(url);

/** Reads the page file to tell. One that cannot be read counts as running, so it waits. */
export async function pageRuns(url: string): Promise<boolean> {
  const before = known.get(url);
  if (before !== undefined) return before;
  try {
    const response = (await early(url)) ?? (await fetch(url));
    if (!response.ok) return true;
    const runs = runsByItself(await response.text());
    known.set(url, runs);
    return runs;
  } catch {
    return true;
  }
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
