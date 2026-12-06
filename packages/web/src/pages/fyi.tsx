// The fyis (F3): what the agents did, one line each, newest first. Looking at
// the list marks them seen; the ones that were new keep their dot for this visit.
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
import { relative } from "@/lib/format";
import { newestUnseen, shownFyis } from "@/lib/fyi";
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
          <ul>
            {fyis.map((ask) => (
              <FyiRow key={ask.id} ask={ask} fresh={fresh.current.has(ask.id)} />
            ))}
          </ul>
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

function FyiRow({ ask, fresh }: { ask: Ask; fresh: boolean }) {
  return (
    <li>
      <Link
        href={`/record/${ask.id}`}
        className="flex gap-3 border-b border-line px-4 py-3 hover:bg-raised/60 active:bg-surface"
      >
        <span
          aria-label={fresh ? "New" : undefined}
          className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", fresh && "bg-foreground")}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 font-mono text-xs text-dim">
            <ProjectIcon project={ask.project} size={14} />
            <span className="truncate">{lanePath(ask)}</span>
            <span className="ml-auto shrink-0 pl-2">{relative(ask.createdAt)}</span>
          </span>
          <span className="mt-1 block text-[15px] leading-snug break-words">{ask.question}</span>
          {ask.files.length > 0 && (
            <span className="mt-2 flex flex-wrap gap-2">
              {ask.files.map((file) => (
                <Thumb key={file.index} ask={ask} index={file.index} className="h-[54px] w-24" />
              ))}
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}
