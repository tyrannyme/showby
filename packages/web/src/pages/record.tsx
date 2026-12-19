import {
  AskState,
  hallWords,
  snoozeWords,
  type Ask,
  type AskDetail,
  type Verdict,
} from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { Collapsible } from "@base-ui/react/collapsible";
import {
  AudioLines,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Play,
  Search,
  X,
  Paperclip,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useRouter } from "wouter";
import { DeckStage, Meta, PlainTop, Thumb } from "@/components/deck";
import { Opinions, PickedBy } from "@/components/opinions";
import { ColumnQuestion, ColumnTop, DeskFrame, DeskTake, KeysFoot } from "@/components/desk";
import { ProjectIcon } from "@/components/project-icon";
import { FullView } from "@/components/full-view";
import { type StageState, useKeys, useStage } from "@/components/stage";
import { Key } from "@/components/key";
import { openShare, ShareButton } from "@/components/share";
import { headline } from "@/lib/fyi";
import { hasFullView } from "@/lib/zoom";
import { useDeck, useSize } from "@/lib/use-layout";
import { client } from "@/lib/client";
import { can, describe, keys, useAskList, useMe, useProjects } from "@/lib/data";
import { bytes, clock, relative } from "@/lib/format";
import { actionFor, choiceKey, choiceName, PICK_ANY, pickWords } from "@/lib/keys";
import { lanePath } from "@/lib/projects";
import {
  noMatch,
  readRecordFilters,
  recordHref,
  listBack,
  rememberList,
  type RecordFilters,
} from "@/lib/record";
import { Failed, Waiting } from "@/components/waiting";
import { Linked } from "@/components/linked";
import { Note } from "@/components/note";
import { HallBox } from "@/components/hall";

const STATES = AskState.options;

const STATE_TONE: Partial<Record<Ask["state"], string>> = {
  answered: "text-ok",
  returned: "text-danger",
  withdrawn: "text-dim",
  superseded: "text-dim",
  seen: "text-dim",
};

function StateMark({ state }: { state: Ask["state"] }) {
  return (
    <span className={cn("font-mono text-xs", STATE_TONE[state] ?? "text-foreground")}>{state}</span>
  );
}

const options = (values: readonly string[]) =>
  values.map((value) => (
    <option key={value} value={value}>
      {value}
    </option>
  ));

function historyWords(
  ask: Ask,
  { type, data }: { type: string; data?: unknown },
  told: string,
  asked: string,
): string {
  if (type === "ask.created") return `${ask.kind === "fyi" ? told : asked} by ${lanePath(ask)}`;
  const hall = hallWords(type, data) ?? snoozeWords(type, data, timeOf);
  if (hall) return hall;
  // Sharing names the friend, so the record says whose view came when.
  const label = (data as { label?: unknown } | undefined)?.label;
  if (typeof label === "string") {
    if (type === "ask.shared") return `shared with ${label}`;
    if (type === "ask.unshared") return `${label}'s link ended`;
    if (type === "ask.opinion") return `${label}'s view`;
    if (type === "ask.opinion_removed") return `${label} took back their view`;
  }
  return type.replace(/^ask\./, "");
}

function verdictText(ask: Pick<Ask, "choices" | "files">, verdict: Verdict): string {
  const answer = verdict.answer;
  const line = "text" in answer && answer.text ? ` “${answer.text}”` : "";
  const files = answer.kind !== "not_now" && answer.files ? answer.files.length : 0;
  if (answer.kind === "text" && !answer.text) return files === 1 ? "A file" : `${files} files`;
  if (answer.kind === "choice")
    return `${choiceKey(answer.choice)}: ${choiceName(ask, answer.choice) || "?"}${line}`;
  if (answer.kind === "picks") return `${pickWords(ask, answer.picks)}${line}`;
  if (answer.kind === "none") return `None of these${line}`;
  if (answer.kind === "text") return `“${answer.text}”`;
  if (answer.kind === "custom") return `${answer.control}: ${JSON.stringify(answer.value)}${line}`;
  return "Not now";
}

export function RecordPage() {
  const deck = useDeck();
  // URLSearchParams needs the raw query. Wouter's useSearch already decodes it.
  const router = useRouter();
  const [path, navigate] = useLocation();
  const filters = readRecordFilters(router.searchHook(router));
  // The page stays mounted, hidden, while an ask shows; it keeps the filters it last showed.
  const [shown, setShown] = useState(filters);
  const href = recordHref(filters);
  if (path === "/record" && href !== recordHref(shown)) setShown(filters);
  if (path === "/record") rememberList(href, "Record");

  // The box follows the address, but never takes back a space typed before the next word.
  const [text, setText] = useState(shown.q ?? "");
  const [textFor, setTextFor] = useState(shown.q);
  if (textFor !== shown.q) {
    setTextFor(shown.q);
    if ((shown.q ?? "") !== text.trim()) setText(shown.q ?? "");
  }
  const go = (next: Partial<RecordFilters>, replace = false) =>
    navigate(recordHref({ ...shown, ...next }), { replace });
  useEffect(() => {
    if (text.trim() === (shown.q ?? "")) return;
    const timer = setTimeout(
      () => navigate(recordHref({ ...shown, q: text }), { replace: true }),
      250,
    );
    return () => clearTimeout(timer);
  }, [text, shown, navigate]);

  const list = useAskList([...keys.asks, "record", shown], {
    search: shown.q,
    project: shown.project,
    state: shown.state,
  });
  // A new search keeps the rows it replaces, dimmed, until its own arrive.
  const last = useRef<Ask[]>([]);
  if (list.isSuccess) last.current = list.asks;
  const asks = list.isSuccess ? list.asks : last.current;
  const stale = !list.isSuccess && asks.length > 0;
  const filtered = !!(shown.q || shown.project || shown.state);

  const projects = useProjects();
  const names = (projects.data ?? []).map((project) => project.name).toSorted();
  // A project named in the address but not (yet) listed still shows as chosen.
  if (shown.project && !names.includes(shown.project)) names.push(shown.project);

  const box = deck
    ? "min-h-11 rounded-lg border border-line bg-raised px-3"
    : "h-9 rounded-md border border-line bg-raised px-2.5 hover:border-dim";
  const controls = (
    <form
      role="search"
      className={cn("flex flex-wrap gap-2", deck && "shrink-0 border-b border-line px-4 py-2.5")}
      onSubmit={(event) => {
        event.preventDefault();
        go({ q: text }, true);
      }}
    >
      <label
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 focus-within:border-dim",
          box,
          // A phone gives the words their own row, and the pickers share the next.
          deck ? "basis-full" : "basis-56 max-w-xl",
        )}
      >
        <Search className="size-[17px] shrink-0 text-dim" />
        <input
          type="search"
          enterKeyHint="search"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={
            deck ? "Search words or #id" : "Search questions, notes, things, lanes, files, #id"
          }
          aria-label="Search the record"
          className={cn(
            "min-w-0 flex-1 bg-transparent outline-none placeholder:text-dim",
            deck ? "h-10 text-[15px]" : "h-8 text-sm",
          )}
        />
      </label>
      <label
        className={cn(
          "relative flex min-w-0 items-center gap-1.5 text-sm",
          deck ? "flex-1" : "max-w-48 shrink-0",
          box,
        )}
      >
        {shown.project && <ProjectIcon project={shown.project} size={16} />}
        <span className="flex-1 truncate font-mono">{shown.project ?? "All projects"}</span>
        <ChevronDown className="size-[15px] shrink-0" />
        <select
          aria-label="Project"
          value={shown.project ?? ""}
          onChange={(event) => go({ project: event.target.value || undefined })}
          className="absolute inset-0 opacity-0"
        >
          <option value="">All projects</option>
          {options(names)}
        </select>
      </label>
      <label
        className={cn(
          "relative flex items-center gap-1.5 text-sm",
          deck ? "flex-1" : "shrink-0",
          box,
        )}
      >
        <span className="flex-1">{shown.state ?? "Any state"}</span>
        <ChevronDown className="size-[15px] shrink-0" />
        <select
          aria-label="State"
          value={shown.state ?? ""}
          onChange={(event) =>
            go({ state: (event.target.value || undefined) as Ask["state"] | undefined })
          }
          className="absolute inset-0 opacity-0"
        >
          <option value="">Any state</option>
          {options(STATES)}
        </select>
      </label>
      {filtered && (
        <Link
          href="/record"
          className={cn(
            "flex shrink-0 items-center gap-1 text-sm text-dim hover:text-foreground",
            deck ? "min-h-11 px-1" : "h-9 px-1",
          )}
        >
          <X className="size-[15px]" />
          Clear
        </Link>
      )}
    </form>
  );

  const status = (
    <>
      {list.isError && <p className={cn(deck && "p-4")}>{describe(list.error).message}</p>}
      {list.isPending && asks.length === 0 && (
        <Waiting className={cn("text-dim", deck && "p-4")}>Loading…</Waiting>
      )}
      {list.isSuccess && asks.length === 0 && (
        <p className={cn("text-dim", deck && "p-4")}>
          {noMatch(shown)}{" "}
          {filtered && (
            <Link href="/record" className="text-foreground underline underline-offset-2">
              Show every ask
            </Link>
          )}
        </p>
      )}
    </>
  );
  const older = list.more && (
    <button
      type="button"
      onClick={list.showMore}
      disabled={list.loadingMore}
      className={
        deck
          ? "m-4 min-h-11 rounded-lg border border-line bg-raised px-4"
          : "self-start rounded-md border border-line bg-raised px-3 py-1.5 hover:border-dim"
      }
    >
      {list.loadingMore ? "Loading…" : "Older asks"}
    </button>
  );

  if (deck) {
    return (
      <>
        <PlainTop title="Record" />
        {controls}
        <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(var(--fab-room,0px)+var(--deck-bottom))]">
          {status}
          <ul className={cn(stale && "opacity-50")}>
            {asks.map((ask) => (
              <li key={ask.id}>
                <Link
                  href={`/record/${ask.id}`}
                  className="flex items-center gap-3 border-b border-line px-4 py-2.5 active:bg-surface"
                >
                  {/* An ask with no file, as most fyis, shows no empty box. */}
                  {ask.files.length > 0 && <Thumb ask={ask} index={0} className="h-[45px] w-20" />}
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
          {older}
        </div>
      </>
    );
  }

  return (
    <>
      <PlainTop title="Record" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-4 md:px-6">
          {controls}
          {asks.length > 0 && (
            <table
              className={cn("w-full table-fixed border-collapse text-left", stale && "opacity-50")}
            >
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
                      {ask.kind === "fyi" ? "fyi" : clock(ask.price)}
                    </td>
                    <td className="hidden py-2 text-right text-xs text-dim lg:table-cell">
                      {relative(ask.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {status}
          {older}
        </div>
      </div>
    </>
  );
}

export function RecordAskPage({ id }: { id: number }) {
  const detail = useQuery({ queryKey: keys.ask(id), queryFn: () => client.getAsk({ id }) });
  if (detail.isPending) return <Waiting className="p-6 text-dim">Loading ask #{id}…</Waiting>;
  if (detail.isError) return <Failed error={detail.error} />;
  if (detail.data.ask.kind === "fyi") return <FyiRecord key={id} detail={detail.data} />;
  return <AskRecord key={id} detail={detail.data} />;
}

/** An fyi reads as a short post: its line once, quiet facts, then its files in order. */
function FyiRecord({ detail }: { detail: AskDetail }) {
  const { ask, history } = detail;
  const stage = useStage(ask);
  const deck = useDeck();
  const [, navigate] = useLocation();
  const back = listBack(true);
  useKeys((event, inText) => {
    if (inText || stage.full !== null) return;
    if (event.key === "Escape") {
      event.preventDefault();
      navigate(back.href);
      return;
    }
    const action = actionFor(event, {
      choices: 0,
      files: ask.files.length,
      inText,
      mode: "review",
    });
    if ((action?.type === "full" || action?.type === "file") && stage.handle(action)) {
      event.preventDefault();
    }
  });
  const { head, rest } = headline(ask.question);
  const link = "underline decoration-line underline-offset-[3px] hover:text-foreground";

  return (
    <>
      <FullView stage={stage} />
      {deck ? (
        <PlainTop title={back.name} back={back.href} />
      ) : (
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-3">
          <Link
            href={back.href}
            className="flex h-11 items-center gap-1 px-1 text-[13px] text-dim hover:text-foreground"
          >
            <ChevronLeft className="size-[18px]" />
            {back.name}
          </Link>
          <span className="ml-auto flex items-center gap-1.5 text-xs text-dim">
            <Key>Esc</Key> back
            {ask.files.some((file) => hasFullView(file.kind)) && (
              <>
                <Key className="ml-2">Enter</Key> full size
              </>
            )}
          </span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(var(--fab-room,0px)+var(--deck-bottom))]">
        <article className={cn("mx-auto w-full max-w-2xl", deck ? "px-4 pt-4 pb-6" : "px-6 py-10")}>
          <h1
            className={cn(
              "leading-snug font-semibold tracking-[-0.01em] break-words",
              deck ? "text-xl" : "text-2xl",
            )}
          >
            {head ? (
              <>
                {head}
                <span className="text-dim">: </span>
                <span className="font-normal">
                  <Linked text={rest} />
                </span>
              </>
            ) : (
              <Linked text={rest} />
            )}
          </h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-dim">
            <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
              <ProjectIcon project={ask.project} size={16} />
              <span className="break-all">{lanePath(ask)}</span>
            </span>
            <span title={new Date(ask.createdAt).toLocaleString()}>{relative(ask.createdAt)}</span>
            {ask.thing && (
              <Link
                href={recordHref({ q: ask.thing })}
                title="Search the record for this thing"
                className={cn("font-mono text-xs", link)}
              >
                {ask.thing}
              </Link>
            )}
            {links(ask).map(([words, id]) => (
              <span key={words}>
                {words.toLowerCase()}{" "}
                <Link href={`/record/${id}`} className={cn("font-mono text-xs", link)}>
                  #{id}
                </Link>
              </span>
            ))}
            <span className="font-mono text-xs tabular">#{ask.id}</span>
          </p>
          {ask.files.length > 0 && (
            <div className="mt-6 flex flex-col gap-5">
              {ask.files.map((_, index) => (
                <FyiFile key={index} stage={stage} index={index} />
              ))}
            </div>
          )}
          <Collapsible.Root className="mt-8 border-t border-line pt-2 text-xs text-dim">
            <Collapsible.Trigger className="flex min-h-9 items-center gap-1 hover:text-foreground">
              <ChevronRight className="fold-chevron size-3.5" />
              History
            </Collapsible.Trigger>
            <Collapsible.Panel className="fold">
              <ol className="flex flex-col gap-1 pt-1 pb-2 pl-[18px] font-mono">
                {history.map((entry) => (
                  <li key={entry.seq} className="flex gap-3">
                    <span className="w-20 shrink-0">{relative(entry.at)}</span>
                    <span className="text-foreground">
                      {historyWords(ask, entry, "told", "asked")}
                    </span>
                  </li>
                ))}
              </ol>
            </Collapsible.Panel>
          </Collapsible.Root>
        </article>
      </div>
    </>
  );
}

/** A picture or a clip at reading width, opening full size; any other file as a link. */
function FyiFile({ stage, index }: { stage: StageState; index: number }) {
  const { ask } = stage;
  const file = ask.files[index]!;
  const url = client.fileUrl(ask.id, index);
  const caption = (
    <span className="flex min-w-0 items-baseline gap-2 text-[13px]">
      {file.label && <span className="text-foreground">{file.label}</span>}
      <span className="min-w-0 truncate font-mono text-xs text-dim">{file.name}</span>
    </span>
  );
  if (file.kind === "picture" || file.kind === "clip") {
    const clip = file.kind === "clip";
    return (
      <figure className="flex flex-col gap-1.5">
        <button
          type="button"
          onClick={() => stage.openFull(index)}
          aria-label={`Open ${file.name} full size`}
          className={cn(
            "group relative overflow-hidden rounded-md bg-stage outline-offset-2",
            // A clip's still is small, so it takes the column; a picture keeps its own size.
            clip ? "w-full" : "self-start",
          )}
        >
          {clip && !file.poster ? (
            <video
              src={`${url}#t=0.1`}
              preload="metadata"
              muted
              playsInline
              className="pointer-events-none block max-h-[70vh] w-full"
            />
          ) : (
            <img
              src={clip ? client.posterUrl(ask.id, index) : url}
              alt={file.label ?? file.name}
              decoding="async"
              draggable={false}
              className={cn(
                "block max-h-[70vh] cursor-zoom-in",
                clip ? "w-full object-contain" : "max-w-full",
              )}
            />
          )}
          {clip && (
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="flex size-14 items-center justify-center rounded-full bg-background/70 group-hover:bg-background/85">
                <Play className="ml-0.5 size-6 fill-current" />
              </span>
            </span>
          )}
        </button>
        <figcaption>{caption}</figcaption>
      </figure>
    );
  }
  const Icon = file.kind === "sound" ? AudioLines : FileText;
  const row =
    "flex min-h-11 items-center gap-3 rounded-md border border-line bg-surface px-3 text-left hover:border-dim";
  const body = (
    <>
      <Icon className="size-[18px] shrink-0 text-dim" />
      {caption}
    </>
  );
  return hasFullView(file.kind) ? (
    <button type="button" onClick={() => stage.openFull(index)} className={row}>
      {body}
    </button>
  ) : (
    <a href={url} target="_blank" rel="noreferrer" className={row}>
      {body}
    </a>
  );
}

function AskRecord({ detail }: { detail: AskDetail }) {
  const { ask, verdicts, history, takes } = detail;
  const stage = useStage(ask);
  const deck = useDeck();
  const root = useRef<HTMLDivElement>(null);
  const room = useSize(root);
  // An open ask can be shown to a friend from here too, as when sharing put it back.
  const me = useMe().data;
  const sharable =
    ask.state === "open" && ask.kind === "ask" && can(me?.scopes, "answer") && !me?.open;
  const share = sharable && <ShareButton ask={ask} onShare={(again) => openShare(ask, again)} />;
  // An answered ask can be put in the hall of fame, by the person only.
  const hall = ask.state === "answered" && can(me?.scopes, "answer");
  useKeys((event, inText) => {
    const action = actionFor(event, {
      choices: 0,
      files: ask.files.length,
      inText,
      mode: "review",
    });
    if (action?.type === "share" && sharable) openShare(ask);
    else if (!action || !stage.handle(action)) return;
    event.preventDefault();
  });

  // The deck draws each fact as a row with its time first; the desk as a plain list.
  const row = "flex gap-3 border-b border-line py-2 text-sm";
  const time = "w-11 shrink-0 pt-0.5 font-mono text-xs text-dim";
  const part = (title: string, body: React.ReactNode) => (
    <section className={deck ? "mt-4" : "flex flex-col gap-2"}>
      <h2
        className={cn("text-xs text-dim", deck && "mb-1 font-semibold tracking-[0.08em] uppercase")}
      >
        {title}
      </h2>
      {body}
    </section>
  );
  const facts = (
    <>
      {ask.choices.length > 0 &&
        part(
          ask.multi ? `Choices · ${PICK_ANY}` : "Choices",
          <ol className={cn(!deck && "flex flex-col gap-1")}>
            {ask.choices.map((choice, i) => (
              <li key={i} className={deck ? row : "flex gap-2"}>
                <span className={deck ? "w-11 font-mono text-key" : "font-mono text-dim"}>
                  {choiceKey(i)}
                </span>
                <span>
                  {choiceName(ask, i)}
                  <PickedBy ask={ask} choice={i} className="ml-2" />
                  {choice.description && (
                    <span className="block text-[13px] text-dim">{choice.description}</span>
                  )}
                </span>
              </li>
            ))}
          </ol>,
        )}
      {/* The desk shows them under the question. */}
      {deck &&
        ask.opinions &&
        part("Friends' views", <Opinions ask={ask} heading={false} className="pt-1" />)}
      {!deck &&
        (links(ask).length > 0 || ask.returnReason) &&
        part(
          "Links",
          <>
            {links(ask).map(([words, id]) => (
              <p key={words}>
                {words}{" "}
                <Link className="font-mono underline" href={`/record/${id}`}>
                  #{id}
                </Link>
              </p>
            ))}
            {ask.returnReason && <p>Returned: {ask.returnReason}</p>}
          </>,
        )}
      {part(
        "Verdicts",
        verdicts.length === 0 ? (
          <p className={cn("text-dim", deck && "py-2 text-sm")}>None yet.</p>
        ) : (
          <ol className={cn(!deck && "flex flex-col gap-1.5")}>
            {verdicts.map((verdict) => (
              <li
                key={verdict.id}
                className={cn(
                  deck && row,
                  verdict.id !== ask.verdict?.id && "text-dim line-through",
                )}
              >
                {deck && <span className={time}>{timeOf(verdict.at)}</span>}
                <span className="break-words">
                  <Linked text={verdictText(ask, verdict)} />
                  <AnswerFiles verdict={verdict} />
                  {verdict.views && (
                    <span className="block text-[13px] text-dim">
                      Sent with {verdict.views.map((view) => `${view.label}'s`).join(", ")}{" "}
                      {verdict.views.length === 1 ? "view" : "views"}
                    </span>
                  )}
                </span>
                {!deck && <span className="ml-2 text-xs text-dim">{relative(verdict.at)}</span>}
              </li>
            ))}
          </ol>
        ),
      )}
      {hall && <HallBox ask={ask} mark={detail.hall} deck={deck} />}
      {part(
        "History",
        <ol className={cn(!deck && "flex flex-col gap-1 font-mono text-xs")}>
          {history.map((entry) => (
            <li key={entry.seq} className={deck ? row : "flex gap-3"}>
              <span className={deck ? time : "w-20 shrink-0 text-dim"}>
                {deck ? timeOf(entry.at) : relative(entry.at)}
              </span>
              <span>
                {historyWords(ask, entry, deck ? "Told" : "told", deck ? "Asked" : "asked")}
              </span>
            </li>
          ))}
        </ol>,
      )}
      {takes.length > 1 &&
        part(
          `Takes of ${ask.thing ?? "this thing"}`,
          <ol
            className={cn(
              "flex flex-wrap font-mono text-sm tabular",
              deck ? "gap-x-1" : "gap-x-3 gap-y-1",
            )}
          >
            {takes.map((take) => (
              <li key={take}>
                {take === ask.id ? (
                  <span
                    className={
                      deck
                        ? "flex min-h-11 items-center px-2 underline"
                        : "border-b-2 border-foreground"
                    }
                  >
                    #{take}
                  </span>
                ) : (
                  <Link
                    href={`/record/${take}`}
                    className={
                      deck
                        ? "flex min-h-11 items-center px-2 text-dim"
                        : "text-dim hover:text-foreground"
                    }
                  >
                    #{take}
                  </Link>
                )}
              </li>
            ))}
          </ol>,
        )}
    </>
  );

  if (deck)
    return (
      <>
        <FullView stage={stage} />
        <PlainTop
          title={`#${ask.id}`}
          back={listBack().href}
          right={<StateMark state={ask.state} />}
        />
        <div
          ref={root}
          className="min-h-0 flex-1 overflow-y-auto pb-[calc(var(--fab-room,0px)+var(--deck-bottom))]"
        >
          <DeckStage
            stage={stage}
            limit={{ width: room.width, height: Math.max(0, room.height * 0.6) }}
          />
          <div className="px-4 pt-3">
            <Meta ask={ask} />
            <h1 className="mt-1 text-lg leading-[1.3] font-medium break-words">
              <Linked text={ask.question} />
            </h1>
            {ask.note && <Note text={ask.note} className="mt-[3px] text-sm leading-[1.4]" />}
            {share}
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              {links(ask).map(([words, id]) => (
                <span key={words} className="flex items-center">
                  <span className="text-dim">{words}</span>
                  <Link
                    href={`/record/${id}`}
                    className="flex min-h-11 items-center px-1 font-mono underline underline-offset-[3px]"
                  >
                    #{id}
                  </Link>
                </span>
              ))}
              {ask.thing && (
                <span className="flex min-h-11 items-center gap-4">
                  <span className="text-dim">Thing</span>
                  <Link
                    href={recordHref({ q: ask.thing })}
                    title="Search the record for this thing"
                    className="font-mono underline underline-offset-[3px]"
                  >
                    {ask.thing}
                  </Link>
                </span>
              )}
            </div>
            {ask.returnReason && <p className="mt-1 text-sm">Returned: {ask.returnReason}</p>}
            {facts}
          </div>
        </div>
      </>
    );

  return (
    <>
      <FullView stage={stage} />
      <DeskFrame
        take={<DeskTake stage={stage} />}
        column={
          <>
            <ColumnTop right={<StateMark state={ask.state} />}>
              <Link
                href={listBack().href}
                className="flex h-11 items-center gap-1 px-1 text-[13px] text-dim hover:text-foreground"
              >
                <ChevronLeft className="size-[18px]" />
                {listBack().name}
              </Link>
            </ColumnTop>
            <div className="min-h-0 flex-1 overflow-y-auto pb-4">
              <ColumnQuestion ask={ask} id>
                {share}
              </ColumnQuestion>
              <div className="flex flex-col gap-5 px-5 pt-4 text-sm">
                {(ask.thing || ask.kind === "ask") && (
                  <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-dim">
                    {ask.thing && (
                      <span>
                        thing{" "}
                        <Link
                          href={recordHref({ q: ask.thing })}
                          title="Search the record for this thing"
                          className="font-mono text-foreground hover:underline"
                        >
                          {ask.thing}
                        </Link>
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
                {facts}
              </div>
            </div>
            <div className="shrink-0 pb-3">
              <KeysFoot
                context={{
                  mode: "review",
                  choices: 0,
                  files: ask.files.length,
                  readOnly: true,
                  share: !!sharable,
                  hall,
                }}
              />
            </div>
          </>
        }
      />
    </>
  );
}

/** The asks this one replaces and is replaced by, as far as there are any. */
function links(ask: Ask): [string, number][] {
  return [
    ["Replaces", ask.replaces],
    ["Replaced by", ask.replacedBy],
  ].filter((link): link is [string, number] => link[1] !== undefined);
}

/** A time of day, for the history of one ask. */
function timeOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (Date.now() - date.getTime() > 86_400_000) return relative(iso);
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** What the person attached to an answer: each opens in a new tab. */
function AnswerFiles({ verdict }: { verdict: Verdict }) {
  const { answer } = verdict;
  if (answer.kind === "not_now" || !answer.files) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
      {answer.files.map((file, index) => (
        <a
          key={index}
          href={client.answerFileUrl(verdict.id, index)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-w-0 items-center gap-1.5 text-sm underline decoration-current/40 underline-offset-[3px] hover:decoration-current"
        >
          <Paperclip className="size-3.5 shrink-0" />
          <span className="truncate">{file.name}</span>
          {file.size !== undefined && (
            <span className="shrink-0 font-mono text-xs text-dim no-underline">
              {bytes(file.size)}
            </span>
          )}
        </a>
      ))}
    </span>
  );
}
