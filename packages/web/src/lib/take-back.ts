// Putting an answered ask back in the queue, after its answer was sent: from the page where the
// person just answered (the last answer given here, for an hour) and from the ask's own page. An
// answer still held on the page (lib/hold.ts) is undone there instead, and was never sent.
import { type Ask, type QueueView, ShowbyError } from "@showby/protocol";
import { useSyncExternalStore } from "react";
import { client } from "./client.ts";
import { describe, keys, queryClient } from "./data.ts";
import { holds } from "./hold.ts";

/** How long the last answer given here can be taken back from the queue. Its own page always can. */
export const LAST_MS = 60 * 60_000;

export interface LastAnswer {
  id: number;
  /** The answer's own number, so a newer one from elsewhere is never the one taken back. */
  verdict?: number;
  /** It was "not now", which brings the ask back sooner instead. */
  notNow?: boolean;
  at: number;
}

export interface News {
  text: string;
  tone: "plain" | "warn";
}

let last: LastAnswer | undefined;
let news: News | undefined;
let busy = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const change = () => listeners.forEach((listener) => listener());

/** An answer given here was sent: it is the one the button takes back now. */
export function rememberAnswer(ask: Ask) {
  last = {
    id: ask.id,
    at: Date.now(),
    ...(ask.verdict && ask.state === "answered" ? { verdict: ask.verdict.id } : { notNow: true }),
  };
  change();
}

export function lastAnswer(now = Date.now()): LastAnswer | undefined {
  return last && now - last.at < LAST_MS ? last : undefined;
}

/** The ask the button puts back: the last answered here, its answer held, on its way or sent. */
export function useLastAnswered(): number | undefined {
  const sent = useSyncExternalStore(subscribe, () => last);
  const given = useSyncExternalStore(holds.subscribe, () => holds.given);
  return given.at(-1)?.ask.id ?? (sent && lastAnswer()?.id);
}

/** What came of putting an ask back, for the page it brings the person to; said once. */
export function useNews(): News | undefined {
  return useSyncExternalStore(subscribe, () => news);
}
export function tellNews(next: News | undefined) {
  news = next;
  change();
}

/** First in line where it is shown, before the server is read again. */
function showFirst(ask: Ask) {
  const first = (asks: readonly Ask[]) => [ask, ...asks.filter((each) => each.id !== ask.id)];
  if (ask.kind === "quick")
    queryClient.setQueryData<Ask[]>(keys.quick, (asks) => asks && first(asks));
  else
    queryClient.setQueryData<QueueView>(
      keys.queue,
      (view) => view && { ...view, window: first(view.window) },
    );
}

export function backWords(ask: Ask, told: boolean): string {
  const waits =
    ask.place === "paused" ? " It waits until its project is resumed or the focus ends." : "";
  return told
    ? `#${ask.id} is back in the queue. Its agent had read your answer, so it is told to stop.${waits}`
    : `#${ask.id} is back in the queue. No agent had read your answer.${waits}`;
}

/** Puts an answered ask back and says where to go to answer it again, if it can be answered now. */
export async function takeBack(id: number, verdict?: number): Promise<{ href?: string }> {
  const { ask, told } = await client.takeBack({ id, ...(verdict !== undefined && { verdict }) });
  if (last?.id === id) last = undefined;
  await Promise.all([
    queryClient.cancelQueries({ queryKey: keys.queue }),
    queryClient.cancelQueries({ queryKey: keys.quick }),
  ]);
  const waits = ask.place === "paused";
  if (!waits) showFirst(ask);
  tellNews({ text: backWords(ask, told), tone: "plain" });
  for (const key of [keys.queue, keys.quick, keys.asks, keys.ask(id)])
    void queryClient.invalidateQueries({ queryKey: key });
  return waits ? {} : { href: ask.kind === "quick" ? "/quick" : `/?ask=${id}` };
}

/** Resolves once no answer to this ask is on its way from this page. */
function sent(id: number): Promise<void> {
  if (!holds.gone.has(id)) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = holds.subscribe(() => {
      if (holds.gone.has(id)) return;
      stop();
      resolve();
    });
  });
}

/**
 * Takes back the last answer given here. One press takes back one answer: a second press while
 * it works, or after it did, does nothing. Says where to go, as `takeBack` does.
 */
export async function takeBackLast(): Promise<{ href?: string }> {
  if (busy) return {};
  busy = true;
  try {
    const onItsWay = holds.given.at(-1);
    if (onItsWay) await sent(onItsWay.ask.id);
    const answer = lastAnswer();
    if (!answer || (onItsWay && answer.id !== onItsWay.ask.id)) return {};
    if (!answer.notNow) return await takeBack(answer.id, answer.verdict);
    const ask = await client.unsnooze({ id: answer.id });
    last = undefined;
    tellNews({ text: `Brought #${ask.id} back.`, tone: "plain" });
    await queryClient.invalidateQueries({ queryKey: keys.queue });
    void queryClient.invalidateQueries({ queryKey: keys.quick });
    void queryClient.invalidateQueries({ queryKey: keys.asks });
    return { href: ask.kind === "quick" ? "/quick" : `/?ask=${ask.id}` };
  } catch (error) {
    // Refused for good: the button would only fail again. Out of reach: it stays, to try again.
    if (
      error instanceof ShowbyError &&
      ["conflict", "superseded", "not_found"].includes(error.code)
    )
      last = undefined;
    const { message, hint } = describe(error);
    tellNews({ text: hint ? `${message} ${hint}` : message, tone: "warn" });
    return {};
  } finally {
    busy = false;
  }
}
