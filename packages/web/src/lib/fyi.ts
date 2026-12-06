// The fyi list's rules (F3), apart from the page so they can be tested alone.
import type { Ask } from "@showby/protocol";

/** What the list shows: an fyi replaced by a newer one, or taken back, is only in the record. */
export function shownFyis(asks: readonly Ask[]): Ask[] {
  return asks.filter((ask) => ask.state === "unseen" || ask.state === "seen");
}

/** The newest unseen fyi among those shown, to mark everything up to it seen. */
export function newestUnseen(asks: readonly Ask[]): number | undefined {
  let newest: number | undefined;
  for (const ask of asks) {
    if (ask.state === "unseen" && (newest === undefined || ask.id > newest)) newest = ask.id;
  }
  return newest;
}
