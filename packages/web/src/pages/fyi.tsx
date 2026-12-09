// The fyis (F3): what the agents did, one line each, newest first. Looking at
// the list marks them seen; the ones that were new keep their dot for this visit.
// F4: grouped by day and by runs of one lane, so each row is only its time and line.
import type { Ask } from "@showby/protocol";
import { useInfiniteQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useRef } from "react";
import { Link } from "wouter";
import { PlainTop, Thumb } from "@/components/deck";
import { ProjectIcon } from "@/components/project-icon";
import { Waiting } from "@/components/waiting";
import { client } from "@/lib/client";
import { can, describe, keys, useMe } from "@/lib/data";
import { type FyiRun, groupFyis, headline, newestUnseen, shownFyis, timeOfDay } from "@/lib/fyi";
import { lanePath } from "@/lib/projects";

export function FyiPage() {
  const me = useMe();
  const answer = can(me.data?.scopes, "answer");
  const list = useInfiniteQuery({
    queryKey: [...keys.asks, "fyi"],
    queryFn: ({ pageParam }) => client.listAsks({ kind: "fyi", before: pageParam, limit: 50 }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.next,
  });
  const fyis = shownFyis(list.data?.pages.flatMap((page) => page.asks) ?? []);

  // New on this visit: they keep their dot after the server has them as seen.
  const fresh = useRef(new Set<number>());
  for (const ask of fyis) if (ask.state === "unseen") fresh.current.add(ask.id);

  // Shown, so seen. A hidden page marks nothing; it refetches when shown again.
  const newest = newestUnseen(fyis);
  useEffect(() => {
    if (!answer || newest === undefined || document.visibilityState !== "visible") return;
    void client.seeFyis({ through: newest }).catch(() => {});
  }, [answer, newest]);

  const count = fresh.current.size;
  return (
    <>
      <PlainTop title="FYI" right={count > 0 ? `${count} new` : undefined} />
      <div className="min-h-0 flex-1 overflow-y-auto pb-[var(--deck-bottom)]">
        <div className="mx-auto w-full max-w-2xl">
          {list.isPending && <Waiting className="p-4 text-dim">Loading…</Waiting>}
          {list.isError && <p className="p-4">{describe(list.error).message}</p>}
          {list.isSuccess && fyis.length === 0 && (
            <div className="flex flex-col gap-2 p-5 text-[15px]">
              <p>Nothing yet.</p>
              <p className="text-dim">
                Agents tell you what they did here, one line at a time, with{" "}
                <code className="font-mono text-[13px] text-foreground">
                  showby fyi "&lt;line&gt;"
                </code>
                . Fyis never notify and never need an answer.
              </p>
            </div>
          )}
          {groupFyis(fyis).map((day) => (
            <section key={day.date}>
              <h2 className="sticky top-0 z-10 border-b border-line bg-background/95 px-4 py-2 text-xs font-medium tracking-wide text-dim uppercase backdrop-blur">
                {day.label}
              </h2>
              {day.runs.map((run) => (
                <Run key={run.asks[0]!.id} run={run} fresh={fresh.current} />
              ))}
            </section>
          ))}
          {list.hasNextPage && (
            <button
              type="button"
              onClick={() => void list.fetchNextPage()}
              disabled={list.isFetchingNextPage}
              className="m-4 min-h-11 rounded-lg border border-line bg-raised px-4"
            >
              {list.isFetchingNextPage ? "Loading…" : "Older"}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function Run({ run, fresh }: { run: FyiRun; fresh: Set<number> }) {
  return (
    <div className="border-b border-line">
      <h3 className="flex items-center gap-1.5 px-4 pt-3 pb-1 pl-[34px] font-mono text-xs text-dim">
        <ProjectIcon project={run.project} size={14} />
        <span className="truncate">{lanePath(run)}</span>
      </h3>
      <ul>
        {run.asks.map((ask) => (
          <FyiRow key={ask.id} ask={ask} fresh={fresh.has(ask.id)} />
        ))}
      </ul>
    </div>
  );
}

function FyiRow({ ask, fresh }: { ask: Ask; fresh: boolean }) {
  const { head, rest } = headline(ask.question);
  return (
    <li>
      <Link
        href={`/record/${ask.id}`}
        className="flex gap-3 px-4 py-2 hover:bg-raised/60 active:bg-surface"
      >
        <span
          aria-label={fresh ? "New" : undefined}
          className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", fresh && "bg-foreground")}
        />
        <span className="min-w-0 flex-1 text-[15px] leading-snug break-words">
          {head && <span className="font-semibold">{head}</span>}
          {head && <span className="text-dim">: </span>}
          <span className={cn(head && "text-dim")}>{rest}</span>
        </span>
        {ask.files.length > 0 && (
          <span className="relative shrink-0">
            <Thumb ask={ask} index={0} className="h-11 w-16" />
            {ask.files.length > 1 && (
              <span className="absolute right-0.5 bottom-0.5 rounded-[2px] bg-background/85 px-1 font-mono text-[11px] leading-4 tabular">
                +{ask.files.length - 1}
              </span>
            )}
          </span>
        )}
        <span className="w-10 shrink-0 pt-[3px] text-right font-mono text-xs text-dim">
          {timeOfDay(ask.createdAt)}
        </span>
      </Link>
    </li>
  );
}
