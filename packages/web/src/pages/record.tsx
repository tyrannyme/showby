// The record (H1, H2): every ask, filterable and paged, and one ask's page with
// its take, verdicts, history and the chain of takes of the same thing.
import { AskState, type Ask, type AskDetail, type Verdict } from "@showby/protocol";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { AskHeader, Stage, useKeys, useStage } from "@/components/stage";
import { client } from "@/lib/client";
import { describe, keys } from "@/lib/data";
import { clock, relative } from "@/lib/format";
import { actionFor, choiceKey, choiceName } from "@/lib/keys";

const STATES = AskState.options;

function StateMark({ state }: { state: Ask["state"] }) {
  return (
    <span
      className={cn(
        "font-mono text-xs",
        state === "open" && "text-foreground",
        state === "held" && "text-foreground",
        state === "answered" && "text-ok",
        state === "returned" && "text-danger",
        (state === "withdrawn" || state === "superseded") && "text-dim",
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
  const search = new URLSearchParams(useSearch());
  const [, navigate] = useLocation();
  const filters = {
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

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-4 md:px-6">
      <form
        className="flex flex-wrap items-end gap-3 text-xs"
        onSubmit={(event) => {
          event.preventDefault();
          apply({ lane: lane.trim() || undefined, thing: thing.trim() || undefined });
        }}
      >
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
        {(filters.lane || filters.state || filters.thing) && (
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
            <th className="hidden w-44 py-2 font-normal md:table-cell">Lane</th>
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
              <td className="hidden truncate py-2 font-mono text-xs text-dim md:table-cell">
                {ask.lane}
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
  );
}

export function RecordAskPage({ id }: { id: number }) {
  const detail = useQuery({ queryKey: keys.ask(id), queryFn: () => client.getAsk({ id }) });
  if (detail.isPending) return <p className="p-6 text-dim">Loading ask #{id}…</p>;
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
  useKeys((event, inText) => {
    const action = actionFor(event, {
      choices: 0,
      files: ask.files.length,
      inText,
      mode: "review",
    });
    if (action && stage.handle(action)) event.preventDefault();
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 px-4 py-3 md:flex-row md:px-6">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <div className="flex items-center gap-3 text-xs">
          <Link href="/record" className="text-dim hover:text-foreground">
            ← The record
          </Link>
          <StateMark state={ask.state} />
        </div>
        <AskHeader ask={ask} />
        <Stage stage={stage} className="min-h-[50vh] flex-1" />
      </div>
      <aside className="flex shrink-0 flex-col gap-5 text-sm md:w-80 md:overflow-y-auto">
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
        {(ask.replacedBy !== undefined || ask.replaces !== undefined || ask.returnReason) && (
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
          {verdicts.length === 0 ? (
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
                <span>{entry.type.replace(/^ask\./, "")}</span>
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
                    <Link href={`/record/${take}`} className="text-dim hover:text-foreground">
                      #{take}
                    </Link>
                  )}
                </li>
              ))}
            </ol>
          </Section>
        )}
      </aside>
    </div>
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
