import type { Ask } from "@showby/protocol";
import { cn } from "cn";
import { ChevronDown, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useRouter } from "wouter";
import { PlainTop, Thumb } from "@/components/deck";
import { Linked } from "@/components/linked";
import { ProjectIcon } from "@/components/project-icon";
import { Waiting } from "@/components/waiting";
import { client } from "@/lib/client";
import { can, describe, keys, useAskList, useMe, useProjects } from "@/lib/data";
import { groupFyis, headline, newestUnseen, shownFyis, timeOfDay } from "@/lib/fyi";
import { lanePath } from "@/lib/projects";
import { rememberList } from "@/lib/record";

/** The list's address, showing only a project, or one of its lanes. */
function fyiHref(project?: string, lane?: string): string {
  const params = new URLSearchParams();
  if (project) params.set("project", project);
  if (project && lane) params.set("lane", lane);
  const query = params.toString();
  return `/fyi${query ? `?${query}` : ""}`;
}

export function FyiPage() {
  const me = useMe();
  const answer = can(me.data?.scopes, "answer");
  // URLSearchParams needs the raw query. Wouter's useSearch already decodes it.
  const router = useRouter();
  const search = new URLSearchParams(router.searchHook(router));
  const [path, navigate] = useLocation();
  const project = search.get("project") || undefined;
  const lane = (project && search.get("lane")) || undefined;
  // Hidden while an fyi shows, the page reads that address; only its own counts.
  if (path === "/fyi") rememberList(fyiHref(project, lane), "FYI");
  const projects = useProjects();
  const names = (projects.data ?? []).map((each) => each.name).toSorted();
  // A project named in the address but not (yet) listed still shows as chosen.
  if (project && !names.includes(project)) names.push(project);
  const list = useAskList([...keys.asks, "fyi", project, lane], { kind: "fyi", project, lane });
  const fyis = shownFyis(list.asks);

  // New on this visit: they keep their dot after the server has them as seen.
  // The page stays mounted between visits, so leaving it starts the next one.
  const [visit, nextVisit] = useState(0);
  const fresh = useRef({ visit, ids: new Set<number>() });
  if (fresh.current.visit !== visit) fresh.current = { visit, ids: new Set() };
  for (const ask of fyis) if (ask.state === "unseen") fresh.current.ids.add(ask.id);
  useLayoutEffect(() => () => nextVisit((at) => at + 1), []);

  // Shown, so seen: only those the filter shows. A hidden page marks nothing; it refetches when shown again.
  const newest = newestUnseen(fyis);
  useEffect(() => {
    if (!answer || newest === undefined || document.visibilityState !== "visible") return;
    void client.seeFyis({ through: newest, project, lane }).catch(() => {});
  }, [answer, newest, project, lane]);

  const count = fresh.current.ids.size;
  return (
    <>
      <PlainTop title="FYI" right={count > 0 ? `${count} new` : undefined} />
      {(names.length > 1 || project) && (
        <div className="shrink-0 border-b border-line">
          <div className="mx-auto flex w-full max-w-2xl gap-2 px-4 py-2.5 text-sm">
            <label className="relative flex min-h-11 max-w-56 min-w-0 items-center gap-1.5 rounded-lg border border-line bg-raised px-3 hover:border-dim">
              {project && <ProjectIcon project={project} size={16} />}
              <span className="truncate font-mono">{project ?? "All projects"}</span>
              <ChevronDown className="size-[15px] shrink-0" />
              <select
                aria-label="Project"
                value={project ?? ""}
                onChange={(event) => navigate(fyiHref(event.target.value || undefined))}
                className="absolute inset-0 opacity-0"
              >
                <option value="">All projects</option>
                {names.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {lane ? (
              <Link
                href={fyiHref(project)}
                aria-label={`Every lane, not only ${lane}`}
                className="flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg border border-line bg-raised px-3 font-mono hover:border-dim"
              >
                <span className="truncate">{lane}</span>
                <X className="size-[15px] shrink-0" />
              </Link>
            ) : (
              <span className="flex min-w-0 items-center text-dim">
                <span className="truncate">Pick a lane by its name below.</span>
              </span>
            )}
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(var(--fab-room,0px)+var(--deck-bottom))]">
        <div className="mx-auto w-full max-w-2xl">
          {list.isPending && <Waiting className="p-4 text-dim">Loading…</Waiting>}
          {list.isError && <p className="p-4">{describe(list.error).message}</p>}
          {list.isSuccess && fyis.length === 0 && project && (
            <p className="p-5 text-[15px] text-dim">
              No fyis from {lane ? `${project}/${lane}` : project}.{" "}
              <Link href="/fyi" className="text-foreground underline underline-offset-2">
                Show every project
              </Link>
            </p>
          )}
          {list.isSuccess && fyis.length === 0 && !project && (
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
                <div key={run.asks[0]!.id} className="border-b border-line">
                  <h3 className="px-4 pt-3 pb-1 pl-[34px] font-mono text-xs text-dim">
                    <Link
                      href={fyiHref(run.project, run.lane)}
                      title="Only this lane"
                      className="inline-flex max-w-full items-center gap-1.5 hover:text-foreground"
                    >
                      <ProjectIcon project={run.project} size={14} />
                      <span className="truncate">{lanePath(run)}</span>
                    </Link>
                  </h3>
                  <ul>
                    {run.asks.map((ask) => (
                      <FyiRow key={ask.id} ask={ask} fresh={fresh.current.ids.has(ask.id)} />
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          ))}
          {list.more && (
            <button
              type="button"
              onClick={list.showMore}
              disabled={list.loadingMore}
              className="m-4 min-h-11 rounded-lg border border-line bg-raised px-4 hover:border-dim"
            >
              {list.loadingMore ? "Loading…" : "Older"}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function FyiRow({ ask, fresh }: { ask: Ask; fresh: boolean }) {
  const { head, rest } = headline(ask.question);
  return (
    // The whole row opens the fyi; a web address in its line opens itself, above the row's link.
    <li className="relative flex gap-3 px-4 py-2 hover:bg-raised/60 active:bg-surface">
      <Link href={`/record/${ask.id}`} className="absolute inset-0">
        <span className="sr-only">
          {fresh && "New: "}
          {ask.question}
        </span>
      </Link>
      <span
        aria-hidden
        className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", fresh && "bg-foreground")}
      />
      <span className="min-w-0 flex-1 text-[15px] leading-snug break-words">
        {head && <span className="font-semibold">{head}</span>}
        {head && <span className="text-dim">: </span>}
        <span className={cn(head && "text-dim")}>
          <Linked text={rest} />
        </span>
      </span>
      {ask.files.length > 0 && (
        <span className="pointer-events-none relative shrink-0">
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
    </li>
  );
}
