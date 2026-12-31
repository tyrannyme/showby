import { Image as ImageIcon, Play, Video, X } from "lucide-react";
import type { Ask } from "@showby/protocol";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useRouter } from "wouter";
import { PlainTop, Thumb } from "@/components/deck";
import { ProjectIcon } from "@/components/project-icon";
import { PageShape } from "@/components/waiting";
import { client } from "@/lib/client";
import { can, describe, fyiList, useAskList, useMe } from "@/lib/data";
import {
  fyiHref,
  groupFyis,
  leadPicture,
  newestUnseen,
  shortLine,
  shownFyis,
  type FyiBlock,
} from "@/lib/fyi";
import { rememberList } from "@/lib/record";

export function FyiPage() {
  const me = useMe();
  const answer = can(me.data?.scopes, "answer");
  // URLSearchParams needs the raw query. Wouter's useSearch already decodes it.
  const router = useRouter();
  const search = router.searchHook(router);
  const [path] = useLocation();
  // A hidden list keeps its own rows and scroll when the next address has different filters.
  const [shown, setShown] = useState(search);
  if (path === "/fyi" && search !== shown) setShown(search);
  const request = fyiList(shown);
  const { project, lane } = request.filters;
  // Hidden while an fyi shows, the page reads that address; only its own counts.
  if (path === "/fyi") rememberList(fyiHref(project, lane), "FYI");
  const list = useAskList(request);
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
      {project && (
        <div className="shrink-0 border-b border-line">
          <div className="mx-auto flex w-full max-w-5xl gap-2 px-4 py-2 text-sm md:px-8">
            <Only href="/fyi" label={`Every project, not only ${project}`}>
              <ProjectIcon project={project} size={16} />
              <span className="truncate">{project}</span>
            </Only>
            {lane && (
              <Only href={fyiHref(project)} label={`Every lane, not only ${lane}`}>
                <span className="truncate">{lane}</span>
              </Only>
            )}
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(var(--fab-room,0px)+var(--deck-bottom))]">
        <div className="mx-auto w-full max-w-5xl px-4 pt-5 pb-10 md:px-8 md:pt-8">
          {list.isPending && <PageShape />}
          {list.isError && <p>{describe(list.error).message}</p>}
          {list.isSuccess && fyis.length === 0 && project && (
            <p className="text-[15px] text-dim">
              No fyis from {lane ? `${project}/${lane}` : project}.{" "}
              <Link href="/fyi" className="text-foreground underline underline-offset-2">
                Show every project
              </Link>
            </p>
          )}
          {list.isSuccess && fyis.length === 0 && !project && (
            <div className="flex flex-col gap-2 text-[15px]">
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
            <section key={day.date} className="mb-9">
              <h2 className="mb-4 text-xl font-semibold md:text-[22px]">{day.label}</h2>
              <div className="flex flex-col gap-8">
                {day.blocks.map((block) => (
                  <Block
                    key={block.project}
                    block={block}
                    fresh={fresh.current.ids}
                    all={project !== undefined}
                  />
                ))}
              </div>
            </section>
          ))}
          {list.more && (
            <button
              type="button"
              onClick={list.showMore}
              disabled={list.loadingMore}
              className="min-h-11 rounded-lg border border-line bg-raised px-4 hover:border-dim"
            >
              {list.loadingMore ? "Loading…" : "Older"}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

/** What the list is kept to; a press shows the rest again. */
function Only({
  href,
  label,
  children,
}: {
  href: string;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-label={label}
      title={label}
      className="flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg border border-line bg-raised px-3 hover:border-dim"
    >
      {children}
      <X className="size-[15px] shrink-0" />
    </Link>
  );
}

/** How many headlines a block shows before the rest fold. */
const SHOWN = 5;

/** One project's day: its newest picture beside a few words on each fyi. */
function Block({
  block,
  fresh,
  all,
}: {
  block: FyiBlock;
  fresh: ReadonlySet<number>;
  /** The page is kept to this project, so nothing folds. */
  all: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { project, asks } = block;
  const lead = leadPicture(asks);
  const shown = all || open ? asks : asks.slice(0, SHOWN);
  const folded = asks.slice(shown.length);
  return (
    <div className="flex flex-col gap-3 md:flex-row md:gap-7">
      {lead && (
        <Link
          href={`/record/${lead.ask.id}`}
          aria-label={shortLine(lead.ask.question)}
          className="relative block shrink-0 self-start max-md:w-full md:w-[min(440px,45%)]"
        >
          <Thumb ask={lead.ask} index={lead.index} className="aspect-video w-full rounded-lg" />
          {lead.ask.files[lead.index]!.kind === "clip" && (
            <span className="absolute bottom-2.5 left-2.5 flex size-8 items-center justify-center rounded-full bg-black/65 text-white">
              <Play className="ml-0.5 size-4 fill-current" />
            </span>
          )}
        </Link>
      )}
      <div className="min-w-0 flex-1">
        <h3>
          <Link
            href={fyiHref(project)}
            title={`Only ${project}`}
            className="inline-flex min-h-8 max-w-full items-center gap-2.5 text-sm text-dim hover:text-foreground max-md:min-h-11"
          >
            <ProjectIcon project={project} size={22} />
            <span className="truncate">{project}</span>
          </Link>
        </h3>
        <ul className="md:mt-1">
          {shown.map((ask) => (
            <li key={ask.id}>
              <Link
                href={`/record/${ask.id}`}
                title={ask.question}
                className="relative flex items-center py-[5px] leading-snug underline-offset-4 hover:underline max-md:min-h-11"
              >
                {fresh.has(ask.id) && <NewDot />}
                <span className="line-clamp-2 min-w-0 break-words">{shortLine(ask.question)}</span>
                <Holds ask={ask} />
              </Link>
            </li>
          ))}
        </ul>
        {folded.length > 0 && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="relative flex items-center py-[5px] text-dim hover:text-foreground max-md:min-h-11"
          >
            {folded.some((ask) => fresh.has(ask.id)) && <NewDot />}
            and {folded.length} more
          </button>
        )}
      </div>
    </div>
  );
}

/** Marks an fyi that has pictures or clips to see. */
function Holds({ ask }: { ask: Ask }) {
  const has = (kind: string) => ask.files.some((file) => file.kind === kind);
  return (
    <span className="ml-2 flex shrink-0 gap-1.5 text-dim">
      {has("picture") && <ImageIcon role="img" aria-label="Has a picture" className="size-4" />}
      {has("clip") && <Video role="img" aria-label="Has a video" className="size-4" />}
    </span>
  );
}

/** In the margin, so the words keep one left edge. */
function NewDot() {
  return (
    <span className="absolute top-1/2 -left-3 size-1.5 -translate-y-1/2 rounded-full bg-key">
      <span className="sr-only">New: </span>
    </span>
  );
}
