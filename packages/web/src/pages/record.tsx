// The record (H1, H2): every ask, filterable and paged, and one ask's page with
// its take, verdicts, history and the chain of takes of the same thing.
import { AskState, type Ask, type AskDetail, type Verdict } from "@showby/protocol";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { ChevronDown, ChevronLeft, Search } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { DeckStage, Meta, PlainTop, Thumb } from "@/components/deck";
import { ColumnQuestion, ColumnTop, DeskFrame, DeskTake, KeysFoot } from "@/components/desk";
import { ProjectIcon } from "@/components/project-icon";
import { FullView } from "@/components/full-view";
import { useKeys, useStage, type StageState } from "@/components/stage";
import { useDeck, useSize } from "@/lib/use-layout";
import { client } from "@/lib/client";
import { describe, keys, useProjects } from "@/lib/data";
import { clock, relative } from "@/lib/format";
import { actionFor, choiceKey, choiceName } from "@/lib/keys";
import { lanePath, searchFilter } from "@/lib/projects";
import { Waiting } from "@/components/waiting";

const STATES = AskState.options;

function StateMark({ state }: { state: Ask["state"] }) {
  return (
    <span
      className={cn(
        "font-mono text-xs",
        (state === "open" || state === "held" || state === "unseen") && "text-foreground",
        state === "answered" && "text-ok",
        state === "returned" && "text-danger",
        (state === "withdrawn" || state === "superseded" || state === "seen") && "text-dim",
      )}
    >
      {state}
    </span>
  );
}

export function verdictText(ask: Pick<Ask, "choices" | "files">, verdict: Verdict): string {
  const answer = verdict.answer;
  const line = "text" in answer && answer.text ? ` “${answer.text}”` : "";
  switch (answer.kind) {
    case "choice":
      return `${choiceKey(answer.choice)}: ${choiceName(ask, answer.choice) || "?"}${line}`;
    case "none":
      return `None of these${line}`;
    case "text":
      return `“${answer.text}”`;
    case "custom":
      return `${answer.control}: ${JSON.stringify(answer.value)}${line}`;
    case "not_now":
      return "Not now";
  }
}

export function RecordPage() {
  const deck = useDeck();
  const search = new URLSearchParams(useSearch());
  const [, navigate] = useLocation();
  const filters = {
    project: search.get("project") || undefined,
    lane: search.get("lane") || undefined,
    state: (STATES as readonly string[]).includes(search.get("state") ?? "")
      ? (search.get("state") as Ask["state"])
      : undefined,
    thing: search.get("thing") || undefined,
  };
  const [lane, setLane] = useState(filters.lane ?? "");
  const [thing, setThing] = useState(filters.thing ?? "");

  const list = useInfiniteQuery({
    queryKey: [...keys.asks, filters],
    queryFn: ({ pageParam }) => client.listAsks({ ...filters, before: pageParam, limit: 50 }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.next,
  });

  const apply = (next: Partial<typeof filters>) => {
    const merged = { ...filters, ...next };
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(merged)) if (value) params.set(key, value);
    const query = params.toString();
    navigate(`/record${query ? `?${query}` : ""}`);
  };

  const asks = list.data?.pages.flatMap((page) => page.asks) ?? [];
  const projects = useProjects();
  const names = (projects.data ?? []).map((project) => project.name).toSorted();
  // A project named in the address but not (yet) listed still shows as chosen.
  if (filters.project && !names.includes(filters.project)) names.push(filters.project);

  if (deck) {
    const searched =
      filters.lane !== undefined
        ? `${filters.project ?? ""}/${filters.lane}`
        : (filters.thing ?? "");
    return (
      <>
        <PlainTop title="Record" />
        <form
          className="flex shrink-0 gap-2 border-b border-line px-4 py-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            const value = new FormData(event.currentTarget).get("q")?.toString().trim() ?? "";
            const found = searchFilter(value);
            // A search without a project keeps the project chosen beside it.
            apply(found.project ? found : { ...found, project: filters.project });
          }}
        >
          <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-raised px-3">
            <Search className="size-[17px] shrink-0 text-dim" />
            <input
              key={searched}
              name="q"
              type="search"
              enterKeyHint="search"
              defaultValue={searched}
              placeholder="Lane or thing"
              aria-label="Project and lane, or thing"
              className="h-10 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-dim"
            />
          </label>
          <label className="relative flex min-h-11 max-w-32 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-sm">
            {filters.project && <ProjectIcon project={filters.project} size={16} />}
            <span className="truncate font-mono">{filters.project ?? "Project"}</span>
            <ChevronDown className="size-[15px] shrink-0" />
            <select
              aria-label="Project"
              value={filters.project ?? ""}
              onChange={(event) =>
                apply({ project: event.target.value || undefined, lane: undefined })
              }
              className="absolute inset-0 opacity-0"
            >
              <option value="">any project</option>
              {names.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="relative flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-raised px-3.5 text-sm">
            State: {filters.state ?? "any"}
            <ChevronDown className="size-[15px]" />
            <select
              aria-label="State"
              value={filters.state ?? ""}
              onChange={(event) =>
                apply({ state: (event.target.value || undefined) as Ask["state"] | undefined })
              }
              className="absolute inset-0 opacity-0"
            >
              <option value="">any</option>
              {STATES.map((state) => (
                <option key={state} value={state}>
                  {state}
                </option>
              ))}
            </select>
          </label>
        </form>
        <div className="min-h-0 flex-1 overflow-y-auto pb-[var(--deck-bottom)]">
          {list.isError && <p className="p-4">{describe(list.error).message}</p>}
          {list.isSuccess && asks.length === 0 && <p className="p-4 text-dim">No asks match.</p>}
          <ul>
            {asks.map((ask) => (
              <li key={ask.id}>
                <Link
                  href={`/record/${ask.id}`}
                  className="flex items-center gap-3 border-b border-line px-4 py-2.5 active:bg-surface"
                >
                  <Thumb ask={ask} index={0} className="h-[45px] w-20" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className="font-mono text-xs tabular">#{ask.id}</span>
                      <StateMark state={ask.state} />
                      <span className="ml-auto text-xs text-dim">{relative(ask.createdAt)}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-[15px] leading-[1.3]">
                      {ask.question}
                    </span>
                    <span className="flex items-center gap-1.5 font-mono text-xs text-dim">
                      <ProjectIcon project={ask.project} size={14} />
                      <span className="truncate">{lanePath(ask)}</span>
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {list.hasNextPage && (
            <button
              type="button"
              onClick={() => void list.fetchNextPage()}
              disabled={list.isFetchingNextPage}
              className="m-4 min-h-11 rounded-lg border border-line bg-raised px-4"
            >
              {list.isFetchingNextPage ? "Loading…" : "Older asks"}
            </button>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <PlainTop title="Record" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-4 md:px-6">
          <form
            className="flex flex-wrap items-end gap-3 text-xs"
            onSubmit={(event) => {
              event.preventDefault();
              apply({ lane: lane.trim() || undefined, thing: thing.trim() || undefined });
            }}
          >
            <label className="flex flex-col gap-1 text-dim">
              Project
              <span className="flex items-center gap-2">
                {filters.project && <ProjectIcon project={filters.project} size={20} />}
                <select
                  value={filters.project ?? ""}
                  onChange={(event) => apply({ project: event.target.value || undefined })}
                  className="h-9 w-40 rounded-md border border-line bg-raised px-2 font-mono text-sm text-foreground"
                >
                  <option value="">any</option>
                  {names.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </span>
            </label>
            <label className="flex flex-col gap-1 text-dim">
              Lane
              <input
                value={lane}
                onChange={(event) => setLane(event.target.value)}
                className="h-9 w-48 rounded-md border border-line bg-raised px-2 font-mono text-sm text-foreground"
              />
            </label>
            <label className="flex flex-col gap-1 text-dim">
              Thing
              <input
                value={thing}
                onChange={(event) => setThing(event.target.value)}
                className="h-9 w-48 rounded-md border border-line bg-raised px-2 text-sm text-foreground"
              />
            </label>
            <label className="flex flex-col gap-1 text-dim">
              State
              <select
                value={filters.state ?? ""}
                onChange={(event) =>
                  apply({ state: (event.target.value || undefined) as Ask["state"] | undefined })
                }
                className="h-9 rounded-md border border-line bg-raised px-2 text-sm text-foreground"
              >
                <option value="">any</option>
                {STATES.map((state) => (
                  <option key={state} value={state}>
                    {state}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              className="h-9 rounded-md border border-line bg-raised px-3 text-sm hover:border-dim"
            >
              Filter
            </button>
            {(filters.project || filters.lane || filters.state || filters.thing) && (
              <button
                type="button"
                className="h-9 px-2 text-sm text-dim hover:text-foreground"
                onClick={() => {
                  setLane("");
                  setThing("");
                  navigate("/record");
                }}
              >
                Clear
              </button>
            )}
          </form>

          {list.isError && <p>{describe(list.error).message}</p>}
          <table className="w-full table-fixed border-collapse text-left">
            <thead className="text-xs text-dim">
              <tr className="border-b border-line">
                <th className="w-16 py-2 font-normal">Id</th>
                <th className="w-24 py-2 font-normal">State</th>
                <th className="hidden w-52 py-2 font-normal md:table-cell">Project/lane</th>
                <th className="py-2 font-normal">Question</th>
                <th className="hidden w-16 py-2 text-right font-normal sm:table-cell">Price</th>
                <th className="hidden w-28 py-2 text-right font-normal lg:table-cell">Asked</th>
              </tr>
            </thead>
            <tbody>
              {asks.map((ask) => (
                <tr key={ask.id} className="border-b border-line/60 hover:bg-surface">
                  <td className="py-2 font-mono text-sm tabular">
                    <Link href={`/record/${ask.id}`} className="hover:underline">
                      #{ask.id}
                    </Link>
                  </td>
                  <td className="py-2">
                    <StateMark state={ask.state} />
                  </td>
                  <td className="hidden py-2 font-mono text-xs text-dim md:table-cell">
                    <span className="flex min-w-0 items-center gap-1.5 pr-2">
                      <ProjectIcon project={ask.project} size={16} />
                      <span className="truncate">{lanePath(ask)}</span>
                    </span>
                  </td>
                  <td className="truncate py-2">
                    <Link href={`/record/${ask.id}`} className="hover:underline">
                      {ask.question}
                    </Link>
                    {ask.thing && <span className="ml-2 text-xs text-dim">{ask.thing}</span>}
                  </td>
                  <td className="hidden py-2 text-right font-mono text-xs text-dim tabular sm:table-cell">
                    {clock(ask.price)}
                  </td>
                  <td className="hidden py-2 text-right text-xs text-dim lg:table-cell">
                    {relative(ask.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.isSuccess && asks.length === 0 && <p className="text-dim">No asks match.</p>}
          {list.hasNextPage && (
            <button
              type="button"
              onClick={() => void list.fetchNextPage()}
              disabled={list.isFetchingNextPage}
              className="self-start rounded-md border border-line bg-raised px-3 py-1.5 hover:border-dim"
            >
              {list.isFetchingNextPage ? "Loading…" : "Older asks"}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

export function RecordAskPage({ id }: { id: number }) {
  const detail = useQuery({ queryKey: keys.ask(id), queryFn: () => client.getAsk({ id }) });
  if (detail.isPending) return <Waiting className="p-6 text-dim">Loading ask #{id}…</Waiting>;
  if (detail.isError) {
    const { message, hint } = describe(detail.error);
    return (
      <div className="p-6">
        <p>{message}</p>
        {hint && <p className="text-dim">{hint}</p>}
      </div>
    );
  }
  return <AskRecord key={id} detail={detail.data} />;
}

function AskRecord({ detail }: { detail: AskDetail }) {
  const { ask, verdicts, history, takes } = detail;
  const stage = useStage(ask);
  const deck = useDeck();
  useKeys((event, inText) => {
    const action = actionFor(event, {
      choices: 0,
      files: ask.files.length,
      inText,
      mode: "review",
    });
    if (action && stage.handle(action)) event.preventDefault();
  });

  if (deck)
    return (
      <>
        <FullView stage={stage} />
        <DeckRecordAsk detail={detail} stage={stage} />
      </>
    );

  // The desk: the take on the left; the column holds its facts, verdicts and history (H2).
  return (
    <>
      <FullView stage={stage} />
      <DeskFrame
        take={<DeskTake stage={stage} />}
        column={
          <>
            <ColumnTop right={<StateMark state={ask.state} />}>
              <Link
                href="/record"
                className="flex h-11 items-center gap-1 px-1 text-[13px] text-dim hover:text-foreground"
              >
                <ChevronLeft className="size-[18px]" />
                Record
              </Link>
            </ColumnTop>
            <div className="min-h-0 flex-1 overflow-y-auto pb-4">
              <ColumnQuestion ask={ask} id />
              <div className="flex flex-col gap-5 px-5 pt-4 text-sm">
                {(ask.thing || ask.kind === "ask") && (
                  <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-dim">
                    {ask.thing && (
                      <span>
                        thing <span className="font-mono text-foreground">{ask.thing}</span>
                      </span>
                    )}
                    {ask.kind === "ask" && (
                      <span>
                        price{" "}
                        <span className="font-mono text-foreground tabular">
                          {clock(ask.price)}
                        </span>
                      </span>
                    )}
                  </p>
                )}
                {ask.choices.length > 0 && (
                  <Section title="Choices">
                    <ol className="flex flex-col gap-1">
                      {ask.choices.map((_, i) => (
                        <li key={i} className="flex gap-2">
                          <span className="font-mono text-dim">{choiceKey(i)}</span>
                          {choiceName(ask, i)}
                        </li>
                      ))}
                    </ol>
                  </Section>
                )}
                {(ask.replacedBy !== undefined ||
                  ask.replaces !== undefined ||
                  ask.returnReason) && (
                  <Section title="Links">
                    {ask.replaces !== undefined && (
                      <p>
                        Replaces{" "}
                        <Link className="font-mono underline" href={`/record/${ask.replaces}`}>
                          #{ask.replaces}
                        </Link>
                      </p>
                    )}
                    {ask.replacedBy !== undefined && (
                      <p>
                        Replaced by{" "}
                        <Link className="font-mono underline" href={`/record/${ask.replacedBy}`}>
                          #{ask.replacedBy}
                        </Link>
                      </p>
                    )}
                    {ask.returnReason && <p>Returned: {ask.returnReason}</p>}
                  </Section>
                )}
                <Section title="Verdicts">
                  {ask.kind === "fyi" ? (
                    <p className="text-dim">An fyi: nothing to answer.</p>
                  ) : verdicts.length === 0 ? (
                    <p className="text-dim">None yet.</p>
                  ) : (
                    <ol className="flex flex-col gap-1.5">
                      {verdicts.map((verdict) => (
                        <li
                          key={verdict.id}
                          className={cn(verdict.id !== ask.verdict?.id && "text-dim line-through")}
                        >
                          {verdictText(ask, verdict)}
                          <span className="ml-2 text-xs text-dim">{relative(verdict.at)}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </Section>
                <Section title="History">
                  <ol className="flex flex-col gap-1 font-mono text-xs">
                    {history.map((entry) => (
                      <li key={entry.seq} className="flex gap-3">
                        <span className="w-20 shrink-0 text-dim">{relative(entry.at)}</span>
                        <span>
                          {entry.type === "ask.created"
                            ? `${ask.kind === "fyi" ? "told" : "asked"} by ${lanePath(ask)}`
                            : entry.type.replace(/^ask\./, "")}
                        </span>
                      </li>
                    ))}
                  </ol>
                </Section>
                {takes.length > 1 && (
                  <Section title={`Takes of ${ask.thing ?? "this thing"}`}>
                    <ol className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-sm tabular">
                      {takes.map((take) => (
                        <li key={take}>
                          {take === ask.id ? (
                            <span className="border-b-2 border-foreground">#{take}</span>
                          ) : (
                            <Link
                              href={`/record/${take}`}
                              className="text-dim hover:text-foreground"
                            >
                              #{take}
                            </Link>
                          )}
                        </li>
                      ))}
                    </ol>
                  </Section>
                )}
              </div>
            </div>
            <div className="shrink-0 pb-3">
              <KeysFoot
                context={{
                  mode: "review",
                  choices: 0,
                  files: ask.files.length,
                  readOnly: true,
                }}
              />
            </div>
          </>
        }
      />
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs text-dim">{title}</h2>
      {children}
    </section>
  );
}

/** A time of day, for the history of one ask. */
function timeOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (Date.now() - date.getTime() > 86_400_000) return relative(iso);
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** One ask's page on the deck: its take, question, links, verdicts and history (H2). */
function DeckRecordAsk({ detail, stage }: { detail: AskDetail; stage: StageState }) {
  const { ask, verdicts, history, takes } = detail;
  const root = useRef<HTMLDivElement>(null);
  const room = useSize(root);
  return (
    <>
      <PlainTop title={`#${ask.id}`} back="/record" right={<StateMark state={ask.state} />} />
      <div ref={root} className="min-h-0 flex-1 overflow-y-auto pb-[var(--deck-bottom)]">
        <DeckStage
          stage={stage}
          limit={{ width: room.width, height: Math.max(0, room.height * 0.6) }}
        />
        <div className="px-4 pt-3">
          <Meta ask={ask} />
          <h1 className="mt-1 text-lg leading-[1.3] font-medium">{ask.question}</h1>
          {ask.note && <p className="mt-[3px] text-sm leading-[1.4] text-dim">{ask.note}</p>}
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            {ask.replaces !== undefined && (
              <span className="flex items-center">
                <span className="text-dim">Replaces</span>
                <Link
                  href={`/record/${ask.replaces}`}
                  className="flex min-h-11 items-center px-1 font-mono underline underline-offset-[3px]"
                >
                  #{ask.replaces}
                </Link>
              </span>
            )}
            {ask.replacedBy !== undefined && (
              <span className="flex items-center">
                <span className="text-dim">Replaced by</span>
                <Link
                  href={`/record/${ask.replacedBy}`}
                  className="flex min-h-11 items-center px-1 font-mono underline underline-offset-[3px]"
                >
                  #{ask.replacedBy}
                </Link>
              </span>
            )}
            {ask.thing && (
              <span className="flex min-h-11 items-center gap-4">
                <span className="text-dim">Thing</span>
                <span className="font-mono">{ask.thing}</span>
              </span>
            )}
          </div>
          {ask.returnReason && <p className="mt-1 text-sm">Returned: {ask.returnReason}</p>}
          {ask.choices.length > 0 && (
            <DeckSection title="Choices">
              {ask.choices.map((_, i) => (
                <div key={i} className="flex gap-3 border-b border-line py-2 text-sm">
                  <span className="w-11 font-mono text-key">{choiceKey(i)}</span>
                  {choiceName(ask, i)}
                </div>
              ))}
            </DeckSection>
          )}
          <DeckSection title="Verdicts">
            {ask.kind === "fyi" ? (
              <p className="py-2 text-sm text-dim">An fyi: nothing to answer.</p>
            ) : verdicts.length === 0 ? (
              <p className="py-2 text-sm text-dim">None yet.</p>
            ) : (
              verdicts.map((verdict) => (
                <div
                  key={verdict.id}
                  className={cn(
                    "flex gap-3 border-b border-line py-2 text-sm",
                    verdict.id !== ask.verdict?.id && "text-dim line-through",
                  )}
                >
                  <span className="w-11 shrink-0 pt-0.5 font-mono text-xs text-dim">
                    {timeOf(verdict.at)}
                  </span>
                  <span>{verdictText(ask, verdict)}</span>
                </div>
              ))
            )}
          </DeckSection>
          <DeckSection title="History">
            {history.map((entry) => (
              <div key={entry.seq} className="flex gap-3 border-b border-line py-2 text-sm">
                <span className="w-11 shrink-0 pt-0.5 font-mono text-xs text-dim">
                  {timeOf(entry.at)}
                </span>
                <span>
                  {entry.type === "ask.created"
                    ? `${ask.kind === "fyi" ? "Told" : "Asked"} by ${lanePath(ask)}`
                    : entry.type.replace(/^ask\./, "")}
                </span>
              </div>
            ))}
          </DeckSection>
          {takes.length > 1 && (
            <DeckSection title={`Takes of ${ask.thing ?? "this thing"}`}>
              <div className="flex flex-wrap gap-x-1 font-mono text-sm tabular">
                {takes.map((take) =>
                  take === ask.id ? (
                    <span key={take} className="flex min-h-11 items-center px-2 underline">
                      #{take}
                    </span>
                  ) : (
                    <Link
                      key={take}
                      href={`/record/${take}`}
                      className="flex min-h-11 items-center px-2 text-dim"
                    >
                      #{take}
                    </Link>
                  ),
                )}
              </div>
            </DeckSection>
          )}
        </div>
      </div>
    </>
  );
}

function DeckSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-4">
      <h2 className="mb-1 text-xs font-semibold tracking-[0.08em] text-dim uppercase">{title}</h2>
      {children}
    </section>
  );
}
