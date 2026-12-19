// The hall of fame: the asks the person marked as models of a good ask, newest first. Each card
// shows the ask as it was made and answered, why the person put it in, and how its maker made it.
import { type Ask, FILE_NOUNS, type HallEntry } from "@showby/protocol";
import { cn } from "cn";
import { FileText, Trophy } from "lucide-react";
import { useState } from "react";
import { Link } from "wouter";
import { PlainTop } from "@/components/deck";
import { dayOf } from "@/components/hall";
import { ProjectIcon } from "@/components/project-icon";
import { Failed, Waiting } from "@/components/waiting";
import { client } from "@/lib/client";
import { can, useHall, useMe } from "@/lib/data";
import { valueWords } from "@/lib/empty";
import { choiceKey, choiceName, PICK_ANY, pickWords, picksOf } from "@/lib/keys";
import { lanePath } from "@/lib/projects";
import { useDeck } from "@/lib/use-layout";

/** "7 pictures · 7 choices", as `showby fame` says it. */
function shows(ask: Ask): string {
  const kinds = new Map<string, number>();
  for (const file of ask.files) kinds.set(file.kind, (kinds.get(file.kind) ?? 0) + 1);
  const files = [...kinds].map(([kind, n]) => {
    const [one, many] = FILE_NOUNS[kind] ?? ["file", "files"];
    return `${n} ${n === 1 ? one : many}`;
  });
  const labels = ask.choices.map((choice) => choice.label.toLowerCase());
  const n = ask.choices.length;
  const choices =
    n === 2 && labels[0] === "yes" && labels[1] === "no"
      ? "yes or no"
      : `${n} ${n === 1 ? "choice" : "choices"}${ask.multi ? `, ${PICK_ANY}` : ""}`;
  return [files.length > 0 ? files.join(" · ") : "words only", choices].join(" · ");
}

/** What the person chose, in the card's words. */
function chosen(ask: Ask): { key?: string; words: string } {
  const answer = ask.verdict?.answer;
  if (!answer || answer.kind === "not_now") return { words: "Not answered" };
  if (answer.kind === "choice") {
    return { key: choiceKey(answer.choice), words: choiceName(ask, answer.choice) };
  }
  if (answer.kind === "picks") return { words: pickWords(ask, answer.picks) };
  if (answer.kind === "none")
    return { words: answer.text ? `None: ${answer.text}` : "None of these" };
  if (answer.kind === "text") return { words: answer.text ?? "Answered with files" };
  return { words: valueWords(answer.value) };
}

const label = "text-[11px] tracking-[0.08em] text-dim uppercase";

/** A picture, or its file's name on the card's backing when it does not load. */
function Picture({ url, name }: { url: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="flex size-full items-center justify-center px-2 text-center text-xs break-all text-dim">
        {name}
      </span>
    );
  }
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="size-full object-cover"
    />
  );
}

function Files({ ask, wide }: { ask: Ask; wide: boolean }) {
  const picked = picksOf(ask.verdict?.answer).map((pick) => ask.choices[pick]?.file);
  const labelOf = (index: number) => {
    const at = ask.choices.findIndex((choice) => choice.file === index);
    return at < 0
      ? (ask.files[index]?.label ?? ask.files[index]?.name ?? "")
      : `${choiceKey(at)}  ${choiceName(ask, at)}`;
  };
  if (ask.files.length === 0) {
    return (
      <ol className="flex w-full max-w-64 flex-col gap-1 rounded-sm border border-line px-3 py-2.5 text-[13px]">
        {ask.choices.map((choice, i) => (
          <li key={i}>
            <span className="mr-1.5 font-mono text-dim">{choiceKey(i)}</span>
            {choice.label}
          </li>
        ))}
        <li className="mt-0.5 text-xs text-dim">words only, no files</li>
      </ol>
    );
  }
  return (
    <div className="flex snap-x gap-2.5 overflow-x-auto pb-1">
      {ask.files.map((file, index) => {
        const url = client.fileUrl(ask.id, index);
        const box = cn(
          "relative overflow-hidden rounded-[3px] border-2 bg-stage",
          picked.includes(index) ? "border-ok" : "border-transparent",
          wide ? "h-[108px] w-[186px]" : "h-[124px] w-[220px]",
        );
        const media =
          file.kind === "picture" ? (
            <Picture url={url} name={file.name} />
          ) : file.kind === "clip" ? (
            <video
              src={url}
              poster={file.poster ? client.posterUrl(ask.id, index) : undefined}
              preload="none"
              controls
              playsInline
              className="relative z-10 size-full object-contain"
            />
          ) : file.kind === "sound" ? (
            <div className="relative z-10 flex size-full items-center px-2">
              <audio src={url} preload="none" controls className="w-full" />
            </div>
          ) : (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="relative z-10 flex size-full flex-col items-center justify-center gap-1.5 px-2 text-center text-xs text-dim hover:text-foreground"
            >
              <FileText className="size-6" />
              <span className="line-clamp-2 break-all">{file.name}</span>
            </a>
          );
        return (
          <figure key={index} className="shrink-0 snap-start">
            <div className={box}>{media}</div>
            <figcaption
              className={cn(
                "mt-1 max-w-[186px] truncate text-[13px] whitespace-pre",
                picked.includes(index) ? "text-foreground" : "text-dim",
              )}
            >
              {labelOf(index)}
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

function Card({ entry, wide, open }: { entry: HallEntry; wide: boolean; open: boolean }) {
  const { ask } = entry;
  const pick = chosen(ask);
  const how = (
    <div className="min-w-0">
      <h3 className={label}>
        How it was made
        {entry.how && (
          <span className="normal-case tracking-normal">
            {" "}
            · in the words of <span className="font-mono">{lanePath(ask)}</span>, not checked by you
          </span>
        )}
      </h3>
      {entry.how ? (
        <p className="mt-1.5 text-[15px] leading-relaxed whitespace-pre-line">{entry.how}</p>
      ) : (
        <p className="mt-1.5 text-[15px] text-dim">
          Not written yet by <span className="font-mono">{lanePath(ask)}</span>.
        </p>
      )}
    </div>
  );
  return (
    <article
      className={cn(
        "relative flex min-w-0 flex-col gap-3.5 rounded-md border border-line bg-surface p-4 sm:p-5",
        wide && "lg:col-span-2",
      )}
    >
      {/* The Record is only for a device that may watch: elsewhere a card opens nothing. */}
      {open && (
        <Link href={`/record/${ask.id}`} className="absolute inset-0 rounded-md">
          <span className="sr-only">Open ask {ask.id}</span>
        </Link>
      )}
      <header className="pointer-events-none relative min-w-0">
        <div className="flex min-w-0 items-center gap-2.5 text-[13px] text-dim">
          <span className="font-mono text-foreground">#{ask.id}</span>
          <span className="flex min-w-0 items-center gap-1.5">
            <ProjectIcon project={ask.project} size={16} />
            <span className="truncate font-mono">{lanePath(ask)}</span>
          </span>
          <span className="hidden shrink-0 sm:inline">· in since {dayOf(entry.since)}</span>
          <span className="ml-auto hidden shrink-0 sm:inline">{shows(ask)}</span>
        </div>
        <p className="mt-0.5 text-[13px] text-dim sm:hidden">
          in since {dayOf(entry.since)} · {shows(ask)}
        </p>
        <h2 className="mt-1.5 text-[21px] leading-[1.3] font-medium break-words">{ask.question}</h2>
      </header>
      <Files ask={ask} wide={wide} />
      <div
        className={cn("pointer-events-none relative grid gap-4", wide && "lg:grid-cols-2 lg:gap-8")}
      >
        <div className="flex min-w-0 flex-col gap-3.5">
          <div>
            <h3 className={label}>Chose</h3>
            <p className="mt-1 text-[17px] text-ok">
              {pick.key && <span className="mr-1.5 font-mono">{pick.key}</span>}
              {pick.words}
            </p>
          </div>
          <div>
            <h3 className={label}>Why it is a model</h3>
            {entry.why ? (
              <p className="mt-1.5 border-l-2 border-key pl-3 text-[17px] leading-snug">
                {entry.why}
              </p>
            ) : (
              <p className="mt-1.5 text-dim">No line on why.</p>
            )}
          </div>
        </div>
        {how}
      </div>
    </article>
  );
}

export function HallPage() {
  const deck = useDeck();
  const hall = useHall();
  const watch = can(useMe().data?.scopes, "watch");
  const entries = hall.data;
  const lead =
    "Asks you marked as models of a good ask. Agents read them before they make one like it.";
  const body = hall.isPending ? (
    <Waiting className="p-6 text-dim">Loading the hall of fame…</Waiting>
  ) : hall.isError ? (
    <Failed error={hall.error} />
  ) : entries && entries.length > 0 ? (
    <div className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-2 lg:gap-5 lg:p-8">
      {deck && <p className="text-sm text-dim">{lead}</p>}
      {entries.map((entry, i) => (
        <Card key={entry.ask.id} entry={entry} wide={i === 0} open={watch} />
      ))}
    </div>
  ) : (
    <div className="mx-auto flex max-w-xl flex-col gap-3 px-6 py-12 text-[15px] leading-relaxed">
      <Trophy className="size-7 text-dim" />
      <h2 className="text-lg font-medium">The hall of fame is empty</h2>
      <p className="text-dim">
        Put an ask here when it is a model of a good ask: the question, the pictures, the choices.
        Agents read the hall before they make an ask of the same kind, and the agent that made it
        writes how it did.
      </p>
      {watch && (
        <p className="text-dim">
          To put one in, open an answered ask in the{" "}
          <Link
            href="/record?state=answered"
            className="text-foreground underline underline-offset-[3px]"
          >
            Record
          </Link>{" "}
          and press <span className="font-mono text-foreground">H</span>, or tap Put in the hall of
          fame.
        </p>
      )}
    </div>
  );
  if (deck) {
    return (
      <>
        <PlainTop title="Hall of fame" right={entries?.length || undefined} />
        <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(var(--fab-room,0px)+var(--deck-bottom))]">
          {body}
        </div>
      </>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-[60px] shrink-0 items-center gap-4 border-b border-line px-8">
        <h1 className="text-xl font-medium">Hall of fame</h1>
        <p className="min-w-0 truncate text-sm text-dim">{lead}</p>
        {!!entries?.length && (
          <span className="ml-auto rounded-sm border border-line px-1.5 font-mono text-xs text-dim">
            {entries.length}
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
    </div>
  );
}
