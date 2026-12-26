// The quick page: gut checks one card at a time. Right picks the first answer, left the second,
// up is not now. N opens a one-line note that goes with the answer. Each answer waits HOLD_MS on
// the page (lib/hold.ts), so Z takes it back before anyone sees it. A tap on the card's clip, or Space, plays
// and pauses it there; nothing plays by itself. A tap on its picture, or F, opens it full size, where
// the answer keys rest until it closes.
import type { Ask, ShowbyClient, VerdictInput } from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { Pause, PenLine, Play, X, ZoomIn } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { BarMenuButton, Meta, PlainTop, useOwnMenu } from "@/components/deck";
import { useDeck } from "@/lib/use-layout";
import { Key } from "@/components/key";
import { DictationProblem, keepFocus, MicButton } from "@/components/mic";
import { FullView } from "@/components/full-view";
import { useTransportState } from "@/components/take";
import { useClipPixels, useJoin } from "@/components/viewers";
import { useKeys, useStage, type StageState } from "@/components/stage";
import { Waiting } from "@/components/waiting";
import { client } from "@/lib/client";
import { describe, keys, queryClient, readAgain } from "@/lib/data";
import { useDictation } from "@/lib/dictation";
import { draftOf, dropDraft, keepDraft } from "@/lib/drafts";
import { actionFor } from "@/lib/keys";
import { motionMs, reducedMotion } from "@/lib/motion";
import { holds, releaseHolds, useHeld } from "@/lib/hold";
import { answerFor, NOTE_MAX, type Way, wayOf } from "@/lib/quick";
import { hasFullView } from "@/lib/zoom";
import { PutLastBackButton, textOf } from "@/components/put-answer-back";
import { rememberAnswer, takeBackLast, tellNews, useLastAnswered, useNews } from "@/lib/take-back";
import { useParkedMedia } from "@/lib/media-park";
import { closeShownNotifications } from "@/lib/pwa";

/** Nothing to judge. On a phone the menu button is otherwise the only way out. */
export function QuickEmpty() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 text-center">
      <p className="text-lg font-medium">Nothing quick waits.</p>
      <p className="text-sm text-dim">Agents send gut checks here with showby ask --quick.</p>
      <Link href="/" className="mt-4 flex h-9 items-center gap-2 rounded-md bg-raised px-3 text-sm">
        Back to the queue
      </Link>
    </div>
  );
}

/** How long the line about an ask put back stays under the card. */
const NEWS_MS = 8000;

/** An ask as it stands now: put back after an answer, it is waiting anew. */
const turnOf = (ask: Ask) => `${ask.id}:${ask.takenBack?.id ?? 0}`;

export function QuickPage() {
  const deck = useDeck();
  // On a phone the menu button sits in the row above the answers, never over them.
  useOwnMenu(deck);
  const list = useQuery({
    queryKey: keys.quick,
    queryFn: async () => (await client.quick()).asks,
  });
  const held = useHeld();
  const lastId = useLastAnswered();
  const news = useNews();
  useEffect(() => {
    if (!news) return;
    const timer = setTimeout(() => tellNews(undefined), NEWS_MS);
    return () => clearTimeout(timer);
  }, [news]);
  const [, go] = useLocation();
  // Sent, but the list may not have caught up yet.
  const [sent, setSent] = useState<string[]>([]);
  const [problem, setProblem] = useState<string>();

  const gone = new Set(held.map((h) => h.ask.id));
  const stack = (list.data ?? []).filter((ask) => !gone.has(ask.id) && !sent.includes(turnOf(ask)));
  const [top, next] = stack;

  // The note belongs to the card on top. It is kept as the ask's draft, so it survives a
  // reload, comes back with the card after not now, and returns with an answer taken back.
  const [note, setNote] = useState<{ id?: number; text: string }>({ text: "" });
  const noteText = top
    ? note.id === top.id
      ? note.text
      : draftOf(top.id, undefined, textOf(top.takenBack))
    : "";
  const [noting, setNotingNow] = useState(false);
  const noteField = useRef<HTMLInputElement>(null);
  // Leaving the field waits a moment, so a tap on an answer lands before the row folds away.
  const leavingNote = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leavingNote.current), []);
  const setNoting = (on: boolean) => {
    clearTimeout(leavingNote.current);
    if (on) setNotingNow(true);
    else leavingNote.current = setTimeout(() => setNotingNow(false), 150);
  };
  const writeNote = (text: string) => {
    if (!top) return;
    const line = text.slice(0, NOTE_MAX);
    setNote({ id: top.id, text: line });
    keepDraft(top.id, line);
  };
  const dictation = useDictation(writeNote);
  const noteOpen = !!top && (noting || noteText !== "");
  // The card on top, for its full-size view.
  const viewing = useRef<StageState | null>(null);
  const zoomable = !!top?.files[0] && hasFullView(top.files[0].kind);

  /** Opens the note and focuses it, inside the press, so a phone shows its keyboard. */
  function openNote() {
    if (!top) return;
    setNoting(true);
    noteField.current?.focus();
  }

  function dropNote() {
    dictation.abort();
    // Kept as empty, so the note of an answer taken back does not fill in again.
    if (top) keepDraft(top.id, "");
    setNote({ text: "" });
    noteField.current?.blur();
    setNotingNow(false);
  }

  function send(ask: Ask, verdict: VerdictInput, via: ShowbyClient) {
    setSent((ids) => [...ids, turnOf(ask)]);
    return via.answer({ id: ask.id, verdict }).then(
      async (after) => {
        rememberAnswer(after);
        closeShownNotifications();
        // Not now keeps the note for when the card comes back.
        if (verdict.kind !== "not_now") dropDraft(ask.id);
        void queryClient.invalidateQueries({ queryKey: keys.quick });
        // The badge and the menu count Quick from the queue; the last answers keep it shown.
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: keys.queue }).then(() => readAgain(keys.queue)),
          queryClient.invalidateQueries({ queryKey: keys.lastAnswers }),
        ]);
      },
      (error: unknown) => {
        setSent((ids) => ids.filter((turn) => turn !== turnOf(ask)));
        setProblem(`#${ask.id} was not answered: ${describe(error).message}`);
        void queryClient.invalidateQueries({ queryKey: keys.quick });
      },
    );
  }

  // Moving to another place in Showby sends what is held.
  useEffect(() => releaseHolds, []);

  function answer(way: Way) {
    if (!top) return;
    if (news) tellNews(undefined);
    setProblem(undefined);
    dictation.abort();
    const text = noteText;
    // A key pressed while a flung card is still flying answers it once: a second hold is refused.
    const ask = top;
    const { verdict, label } = answerFor(ask, way, text);
    holds.hold({ ask, verdict, label, send: (via) => send(ask, verdict, via) });
    // The draft stays until the answer is sent, so Undo brings the note back with the card.
    setNote({ text: "" });
    noteField.current?.blur();
    setNotingNow(false);
  }

  /** The last answer comes back: one held here was never sent, and one sent is taken back. */
  function undo() {
    setNote({ text: "" });
    if (holds.undo()) return;
    setProblem(undefined);
    if (lastId !== undefined) void takeBackLast().then(({ href }) => href && go(href));
  }

  useKeys((event, inText) => {
    const stage = viewing.current;
    if (stage && stage.full !== null) {
      // The full-size view has the keys: play, seek and close, never an answer.
      if (event.key === "f" || event.key === "F") {
        event.preventDefault();
        return stage.closeFull();
      }
      const action = actionFor(event, { choices: 0, files: 1, inText, mode: "review" });
      if (action && stage.handle(action)) event.preventDefault();
      return;
    }
    if (inText || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    const way = (
      { ArrowRight: "right", ArrowLeft: "left", ArrowDown: "up", Backspace: "up" } as const
    )[event.key as "ArrowRight"];
    if (way) {
      event.preventDefault();
      answer(way);
    } else if (event.key === "z" || event.key === "Z") {
      event.preventDefault();
      undo();
    } else if ((event.key === "n" || event.key === "N") && top) {
      event.preventDefault();
      openNote();
    } else if ((event.key === "f" || event.key === "F" || event.key === "Enter") && zoomable) {
      event.preventDefault();
      stage?.openFull(0);
    } else if (event.key === " " && top?.files[0]) {
      event.preventDefault();
      if (stage) playCard(stage);
    }
  });

  const last = held.at(-1);
  const warning = problem ?? (news?.tone === "warn" ? news.text : undefined);
  const lastNote = last && "text" in last.verdict ? last.verdict.text : undefined;
  return (
    <>
      <PlainTop title="Quick" right={stack.length > 0 ? `${stack.length} left` : undefined} />
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-3 pt-3">
          <div className="relative min-h-0 flex-1">
            {list.isPending ? (
              <Waiting className="p-4 text-dim">Loading the quick asks…</Waiting>
            ) : list.isError ? (
              <p className="p-4 text-dim">{describe(list.error).message}</p>
            ) : top ? (
              <>
                {next && <Card key={next.id} ask={next} behind />}
                <Card key={top.id} ask={top} onWay={answer} viewing={viewing} />
              </>
            ) : (
              <QuickEmpty />
            )}
          </div>
          <div className="flex min-h-11 items-center gap-2.5 py-1.5 text-sm" aria-live="polite">
            {last ? (
              <>
                <span className="shrink-0 font-mono">
                  {last.label} · #{last.ask.id}
                </span>
                {lastNote && <span className="min-w-0 truncate text-dim">“{lastNote}”</span>}
                {held.length > 1 && (
                  <span className="shrink-0 font-mono text-xs text-dim">
                    +{held.length - 1} waiting
                  </span>
                )}
              </>
            ) : warning ? (
              <span className="text-danger">{warning}</span>
            ) : news ? (
              <span className="min-w-0 text-dim">{news.text}</span>
            ) : (
              noting && (
                <span className="flex items-center gap-1.5 text-dim pointer-coarse:hidden">
                  <Key>Enter</Key> then <Key next>←</Key>
                  <Key next>→</Key> answers with the note
                </span>
              )
            )}
            <span className="ml-auto flex shrink-0 items-center gap-2">
              {last ? (
                <button
                  type="button"
                  onClick={undo}
                  className="flex h-9 items-center gap-2 rounded-md bg-raised px-3"
                >
                  Undo <Key next>Z</Key>
                </button>
              ) : (
                <PutLastBackButton
                  last={lastId === undefined ? undefined : { id: lastId, act: undo }}
                />
              )}
              {zoomable && !noteOpen && (
                <button
                  type="button"
                  onClick={() => viewing.current?.openFull(0)}
                  className="flex h-9 items-center gap-2 rounded-md bg-raised px-3 text-dim hover:text-foreground"
                >
                  <ZoomIn className="size-4" />
                  Zoom <Key>F</Key>
                </button>
              )}
              {top && !noteOpen && (
                <button
                  type="button"
                  onClick={openNote}
                  className="flex h-9 items-center gap-2 rounded-md bg-raised px-3 text-dim hover:text-foreground"
                >
                  <PenLine className="size-4" />
                  Note <Key>N</Key>
                </button>
              )}
              {deck && <BarMenuButton className="h-9 w-11 rounded-md border-0" />}
            </span>
          </div>
          {/* Mounted while there is a card, so a press can focus it and open a phone's keyboard. */}
          {top && (
            <div className={cn(noteOpen ? "flex flex-col gap-1 pb-2" : "sr-only")}>
              <label
                className={cn(
                  "flex h-11 items-center gap-1 rounded-lg border border-line bg-raised pr-1 pl-3",
                  noting && "field-open",
                )}
              >
                <PenLine className="size-4 shrink-0 text-dim" />
                <input
                  ref={noteField}
                  value={noteText}
                  maxLength={NOTE_MAX}
                  enterKeyHint="done"
                  autoComplete="off"
                  onChange={(event) => {
                    dictation.abort();
                    writeNote(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    // Enter or Esc leaves the line and keeps it; then the answer keys send it.
                    if (
                      (event.key === "Enter" && !event.nativeEvent.isComposing) ||
                      event.key === "Escape"
                    ) {
                      event.preventDefault();
                      event.stopPropagation();
                      event.currentTarget.blur();
                    }
                  }}
                  onFocus={() => setNoting(true)}
                  onBlur={() => setNoting(false)}
                  aria-label="A note to go with your answer"
                  placeholder={dictation.listening ? "Listening…" : "A note to go with your answer"}
                  className="min-w-0 flex-1 bg-transparent px-1.5 text-[15px] outline-none placeholder:text-dim"
                />
                <MicButton
                  dictation={dictation}
                  onClick={() => {
                    if (!dictation.listening) openNote();
                    dictation.toggle(noteText);
                  }}
                  className="size-9 rounded-md"
                />
                <button
                  type="button"
                  onPointerDown={keepFocus}
                  onMouseDown={keepFocus}
                  onClick={dropNote}
                  aria-label="Drop the note"
                  title="Drop the note"
                  className="flex size-9 shrink-0 items-center justify-center rounded-md text-dim hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </label>
              <DictationProblem dictation={dictation} />
            </div>
          )}
        </div>
        {/* With nothing to answer the answers go, rather than leave an empty bar. */}
        <div className={cn("pb-[var(--deck-bottom)]", top && "border-t border-line bg-surface")}>
          <div
            className={cn(
              "mx-auto grid w-full max-w-3xl grid-cols-[1fr_auto_1fr] gap-2 px-3 py-3",
              !top && "hidden",
            )}
          >
            <Answer onClick={() => answer("left")} label={top?.choices[1]?.label} keyCap="←" />
            <button
              type="button"
              onClick={() => answer("up")}
              className="flex h-[52px] items-center gap-2 rounded-lg border border-line bg-raised px-3.5 text-sm text-dim"
            >
              Not now <Key>↓</Key>
            </button>
            <Answer
              onClick={() => answer("right")}
              label={top?.choices[0]?.label}
              keyCap="→"
              right
            />
          </div>
        </div>
      </div>
    </>
  );
}

function Answer({
  onClick,
  label,
  keyCap,
  right,
}: {
  onClick: () => void;
  label?: string;
  keyCap: string;
  right?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex h-[52px] min-w-0 items-center justify-center gap-2 rounded-lg border border-line bg-raised px-3 text-base font-medium",
        right && "flex-row-reverse",
      )}
    >
      <Key next>{keyCap}</Key>
      <span className="truncate">{label}</span>
    </button>
  );
}

/** Plays or pauses the card's clip or sound. A sound has the browser's own controls, so it is
 * played itself, not through the transport. */
function playCard(stage: StageState) {
  if (stage.ask.files[0]?.kind !== "sound") return stage.transport.toggle();
  const sound = document.querySelector<HTMLAudioElement>(`audio[data-card="${stage.ask.id}"]`);
  if (sound?.paused) void sound.play().catch(() => {});
  else sound?.pause();
}

/** One card. A finger drags it; let go past a quarter of the way and it goes. Keys never move it.
 * A tap without a drag plays or pauses its clip, and opens its picture full size. */
function Card({
  ask,
  behind,
  onWay,
  viewing,
}: {
  ask: Ask;
  behind?: boolean;
  onWay?: (way: Way) => void;
  viewing?: React.RefObject<StageState | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; t: number; vx: number; vy: number } | null>(null);
  const start = useRef({ x: 0, y: 0 });
  const onMedia = useRef(false);
  const stage = useStage(ask);
  const viewed = stage.full !== null;
  useEffect(() => {
    if (!viewing) return;
    viewing.current = stage;
    return () => {
      if (viewing.current === stage) viewing.current = null;
    };
  });

  function place(dx: number, dy: number, moving: boolean) {
    const card = ref.current;
    if (!card) return;
    card.style.transition = moving ? "none" : "";
    card.style.transform = dx || dy ? `translate(${dx}px, ${dy}px) rotate(${dx / 20}deg)` : "";
    for (const stamp of card.querySelectorAll<HTMLElement>("[data-way]")) {
      const way = stamp.dataset.way;
      const share = way === "right" ? dx : way === "left" ? -dx : Math.abs(dx) < 60 ? -dy : 0;
      stamp.style.opacity = String(Math.max(0, Math.min(1, share / 100)));
    }
  }

  function letGo(event: React.PointerEvent) {
    const card = ref.current;
    const moved = drag.current;
    drag.current = null;
    if (!card || !moved) return;
    const dx = event.clientX - start.current.x;
    const dy = event.clientY - start.current.y;
    if (onMedia.current && Math.hypot(dx, dy) < 8 && hasFullView(ask.files[0]?.kind ?? "")) {
      place(0, 0, false);
      return ask.files[0]?.kind === "clip" ? stage.transport.toggle() : stage.openFull(0);
    }
    const way = wayOf({ dx, dy, vx: moved.vx, vy: moved.vy }, card.getBoundingClientRect());
    if (!way || !onWay) return place(0, 0, false);
    if (reducedMotion()) return onWay(way);
    const x = way === "right" ? innerWidth : way === "left" ? -innerWidth : dx;
    const y = way === "up" ? -innerHeight : dy;
    card.style.transition = `transform ${motionMs("slow")}ms var(--ease-out), opacity ${motionMs("slow")}ms`;
    card.style.transform = `translate(${x}px, ${y}px) rotate(${x / 20}deg)`;
    card.style.opacity = "0";
    setTimeout(() => onWay(way), motionMs("slow"));
  }

  const file = ask.files[0];
  return (
    <div
      ref={ref}
      aria-hidden={behind || undefined}
      className={cn(
        "absolute inset-0 flex touch-none flex-col overflow-hidden rounded-lg border border-line bg-surface select-none",
        behind && "pointer-events-none translate-y-2.5 scale-95 opacity-60",
        !behind && "transition-transform duration-(--motion-base) ease-(--ease-out)",
      )}
      onPointerDown={(event) => {
        if (behind || event.button !== 0) return;
        // The full-size view is a portal: its presses reach here through React, not the card.
        if (!event.currentTarget.contains(event.target as Node)) return;
        // A click on the clip's or sound's own controls, or on a button such as the ask's number,
        // is not a drag: capturing the pointer would take the click away from it.
        if ((event.target as HTMLElement).closest("audio, button, a")) return;
        onMedia.current = !!(event.target as HTMLElement).closest("[data-quick-media]");
        start.current = { x: event.clientX, y: event.clientY };
        drag.current = { x: event.clientX, y: event.clientY, t: event.timeStamp, vx: 0, vy: 0 };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const last = drag.current;
        if (!last) return;
        const dt = Math.max(1, event.timeStamp - last.t);
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          t: event.timeStamp,
          vx: (event.clientX - last.x) / dt,
          vy: (event.clientY - last.y) / dt,
        };
        place(event.clientX - start.current.x, event.clientY - start.current.y, true);
      }}
      onPointerUp={letGo}
      onPointerCancel={() => {
        drag.current = null;
        place(0, 0, false);
      }}
    >
      <div className="relative min-h-0 flex-1 bg-stage" data-quick-media={file ? "" : undefined}>
        {file ? (
          <Media stage={stage} still={behind} viewed={viewed} />
        ) : (
          <h1 className="flex size-full items-center justify-center p-6 text-center text-2xl font-medium">
            {ask.question}
          </h1>
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-1 px-4 pt-3 pb-3.5">
        {file && (
          <h1 className="text-[19px] leading-[1.3] font-medium break-words">{ask.question}</h1>
        )}
        <Meta ask={ask} />
      </div>
      {!behind && <FullView stage={stage} />}
      {!behind && (
        <>
          <Stamp way="right" label={ask.choices[0]?.label} />
          <Stamp way="left" label={ask.choices[1]?.label} />
          <Stamp way="up" label="Not now" />
        </>
      )}
    </div>
  );
}

function Stamp({ way, label }: { way: Way; label?: string }) {
  return (
    <span
      aria-hidden
      data-way={way}
      className={cn(
        "pointer-events-none absolute rounded-md border-[3px] bg-stage/80 px-2.5 py-1 text-2xl font-bold tracking-wide uppercase opacity-0",
        way === "right" && "top-5 left-5 -rotate-12 border-ok text-ok",
        way === "left" && "top-5 right-5 rotate-12 border-danger text-danger",
        way === "up" && "bottom-28 left-1/2 -translate-x-1/2 border-dim text-lg text-dim",
      )}
    >
      {label}
    </span>
  );
}

const NO_MEDIA = { current: null };

/** On a clip that is not playing. A press goes through it to the card, which can be dragged by it. */
function PlayMark({ stage }: { stage: StageState }) {
  useTransportState(stage.transport);
  const { playing } = stage.transport;
  return (
    <button
      type="button"
      aria-label={playing ? "Pause" : "Play"}
      onClick={() => stage.transport.toggle()}
      className={cn(
        "pointer-events-none absolute inset-0 m-auto flex size-16 items-center justify-center rounded-full bg-background/70",
        playing && "opacity-0 focus-visible:opacity-100",
      )}
    >
      {playing ? (
        <Pause className="size-7 fill-current" />
      ) : (
        <Play className="ml-0.5 size-7 fill-current" />
      )}
    </button>
  );
}

/** The one file, as large as fits. A clip or sound waits to be played, then loops.
 * The top card's picture is where its full-size view grows from and goes back to. */
function Media({
  stage,
  still,
  viewed,
}: {
  stage: StageState;
  /** The card behind. */
  still?: boolean;
  /** Its full-size view is open, and is the one heard. */
  viewed: boolean;
}) {
  const { ask, transport } = stage;
  const file = ask.files[0]!;
  const url = client.fileUrl(ask.id, 0);
  const media = useRef<HTMLMediaElement>(null);
  const pixels = useClipPixels(media as React.RefObject<HTMLVideoElement | null>);
  useJoin(file.kind === "clip" ? media : NO_MEDIA, transport, file.duration);
  useParkedMedia(media);
  if (file.kind === "clip") {
    return (
      <>
        <video
          ref={media as React.RefObject<HTMLVideoElement>}
          src={url}
          poster={file.poster ? `${url}/poster` : undefined}
          muted={viewed}
          playsInline
          preload={still ? "metadata" : "auto"}
          className="size-full"
          style={pixels}
        />
        {!still && <PlayMark stage={stage} />}
      </>
    );
  }
  if (file.kind === "sound") {
    return (
      <div className="flex size-full items-center justify-center p-6">
        <audio
          ref={media}
          data-card={ask.id}
          src={url}
          loop
          controls
          preload={still ? "none" : "auto"}
        />
      </div>
    );
  }
  return (
    <img
      src={url}
      data-stage-picture={still ? undefined : url}
      alt={file.label ?? file.name}
      draggable={false}
      className="size-full object-contain"
    />
  );
}
