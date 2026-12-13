import { ShowbyError, type Ask, type VerdictInput } from "@showby/protocol";
import { cn } from "cn";
import { useQuery } from "@tanstack/react-query";
import {
  Ban,
  ChevronRight,
  Clock,
  Eye,
  Megaphone,
  Mic,
  PauseCircle,
  PenLine,
  Send,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import {
  Along,
  bringBack,
  DeckNotice,
  type NoticeTone,
  FocusBar,
  DeckStage,
  DeckTop,
  Meta,
  MenuButton,
  PutBackList,
  Question,
  setDeck,
  Thumb,
  TopCount,
  useDeckField,
  useSnoozed,
} from "@/components/deck";
import {
  ColumnQuestion,
  ColumnTop,
  DeskFrame,
  DeskRow,
  DeskTake,
  KeysFoot,
} from "@/components/desk";
import { Key } from "@/components/key";
import {
  FirstRun,
  FirstRunScreen,
  PasskeyOffer,
  useFirstRunScreen,
} from "@/components/this-device";
import { FullView } from "@/components/full-view";
import { PutBack } from "@/components/put-back";
import { useArriving, useKeys, useStage } from "@/components/stage";
import { PluginControls, PluginPanels } from "@/plugins";
import { followingAsk, warmAhead } from "@/lib/ahead";
import { client, onEvent } from "@/lib/client";
import {
  can,
  changeProjects,
  describe,
  keys,
  queryClient,
  refreshAnswered,
  useMe,
  useProjects,
} from "@/lib/data";
import { relative } from "@/lib/format";
import { returnsWords } from "@/lib/put-back";
import { draftOf, dropDraft, keepDraft } from "@/lib/drafts";
import { useDictation } from "@/lib/dictation";
import {
  afterChange,
  answers,
  goneWords,
  notSentWords,
  QUIET_MS,
  requestedMove,
  type Cause,
} from "@/lib/front";
import { actionFor, choiceKey, choiceName, KEYS } from "@/lib/keys";
import {
  moveFocus,
  noticeShows,
  replacedWords,
  shapeQueue,
  shouldReportDuration,
  type QueueScreen,
} from "@/lib/queue-view";
import { replacementLookup } from "@/lib/replacements";
import { lastInput, motionMs, type InputKind } from "@/lib/motion";
import { useChangedBy, useDelayed, useLine } from "@/lib/use-motion";
import { Failed, Waiting } from "@/components/waiting";
import type { LayoutMode } from "@/lib/layout";
import { useLayout, useSize } from "@/lib/use-layout";
import { usePushState } from "@/lib/push";
import { emptyWords, type WayOut } from "@/lib/projects";
import { emptyRoom } from "@/lib/empty";
import {
  EmptyPanels,
  EmptyScene,
  LastAnswers,
  ListHead,
  personWords,
  type SceneWords,
  useBackdrop,
} from "@/components/empty";

/** How long the ask on screen has its files to itself before the next one's are fetched. */
const AHEAD_MS = 300;

/** The events that take an ask out of the queue. */
const GONE = new Set([
  "ask.withdrawn",
  "ask.answered",
  "ask.snoozed",
  "ask.superseded",
  "ask.held",
  "ask.returned",
]);

// `after` is the ask the line is about: the line waits for the ask that follows it.
type Notice = { id: number; tone: NoticeTone; text: string; back?: number; after?: number };

function verdictWords(ask: Ask, verdict: VerdictInput): string {
  const line = "text" in verdict && verdict.text ? `, “${verdict.text}”` : "";
  if (verdict.kind === "choice") {
    const letter = choiceKey(verdict.choice);
    const name = choiceName(ask, verdict.choice);
    return `${name && name !== letter ? `${letter}, ${name}` : letter}${line}`;
  }
  if (verdict.kind === "none") return `none of these${line}`;
  if (verdict.kind === "text") return `“${verdict.text}”`;
  if (verdict.kind === "custom") return `${verdict.control}${line}`;
  return "not now";
}

export function QueuePage() {
  const layout = useLayout();
  const deck = layout !== "desk";
  const firstRun = useFirstRunScreen();
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue() });
  const [focusId, setFocusId] = useState<number | null>(null);
  const [lastIndex, setLastIndex] = useState(0);
  const watch = can(useMe().data?.scopes, "watch");
  const [lookup] = useState(() =>
    replacementLookup(
      (id) => client.getAsk({ id }),
      () => queryClient.getQueryData(keys.queue),
    ),
  );
  // A replacement can be behind a full window. Keep it as a live detail query
  // so a reconnect or a missed event also refreshes it.
  const [outsideId, setOutsideId] = useState<number | null>(null);
  const outsideQuery = useQuery({
    queryKey: keys.ask(outsideId ?? 0),
    queryFn: () => client.getAsk({ id: outsideId! }),
    enabled: watch && outsideId !== null,
  });
  const outside = watch && !outsideQuery.isError ? (outsideQuery.data?.ask ?? null) : null;
  const [notice, setNotice] = useState<Notice | null>(null);
  const lines = useRef(0);
  const say = (line: Omit<Notice, "id">) => setNotice({ ...line, id: ++lines.current });
  const warn = (error: unknown) => {
    const { message, hint } = describe(error);
    say({ tone: "warn", text: hint ? `${message} ${hint}` : message });
  };
  // The line every ask's screen uses, so the page can hand its focus to the next.
  const field = useRef<HTMLTextAreaElement>(null);
  const cause = useRef<Cause>(null);
  const leftTyping = useRef(false);
  const quietUntil = useRef(0);
  // How the last answer was given: after a click or a tap, the next ask's words come up in place.
  const arrival = useRef<{ from: number; by: InputKind } | null>(null);
  const emptyShown = useRef(false);

  const screen = queue.data ? shapeQueue(queue.data, focusId, lastIndex, outside) : null;
  const current = screen?.current ?? null;

  // Forget the copy as soon as it enters the window or becomes ineligible.
  useLayoutEffect(() => {
    if (outsideId !== null && (current?.id !== outsideId || screen?.index !== -1))
      setOutsideId(null);
  }, [current?.id, screen?.index, outsideId]);

  const shown = useRef<number | undefined>(undefined);
  shown.current = current?.id;
  const goTo = useCallback(
    (id: number) => {
      if (!queue.data) return;
      const move = requestedMove(queue.data.window, shown.current, id);
      if (!move) return;
      lookup.cancel();
      arrival.current = null;
      cause.current = move.cause;
      setOutsideId(null);
      setFocusId(id);
      setLastIndex(move.index);
    },
    [queue.data, lookup],
  );
  const wanted = useDeckField("focus");
  useEffect(() => {
    if (wanted === null || !queue.data) return;
    setDeck({ focus: null });
    goTo(wanted);
  }, [wanted, queue.data, goTo]);
  useEffect(() => {
    setDeck({ onScreen: current?.id ?? null });
  }, [current?.id]);
  useEffect(
    () => () => {
      lookup.cancel();
      setDeck({ onScreen: null });
    },
    [lookup],
  );

  const replaced = async (oldId: number, replacedBy?: number, answering = false) => {
    if (!watch) return;
    const result = await lookup.follow(oldId, replacedBy, answering);
    if (!result) return;
    const { answering: refused, detail } = result;
    const { ask } = detail;
    if (ask.id === oldId) {
      if (ask.state === "answered") dropDraft(ask.id);
      const text = goneWords(ask);
      if (text) say({ tone: "news", text });
      return;
    }
    arrival.current = null;
    if (shown.current !== undefined && shown.current !== ask.id)
      cause.current = { from: shown.current, by: "page" };
    queryClient.setQueryData(keys.ask(ask.id), detail);
    setFocusId(ask.id);
    setOutsideId(ask.id);
    say({ tone: "news", text: replacedWords(oldId, ask.id, refused) });
    void queryClient.invalidateQueries({ queryKey: keys.queue });
  };

  const replacedRef = useRef(replaced);
  replacedRef.current = replaced;
  useEffect(
    () =>
      onEvent((event) => {
        if (event.type.startsWith("project.") || event.type === "focus.changed") {
          lookup.changed();
          setOutsideId(null);
          return;
        }
        if (event.askId === undefined) return;
        lookup.changed(event.askId);
        if (GONE.has(event.type)) {
          setOutsideId((id) => (id === event.askId ? null : id));
        }
        const id = shown.current;
        const data = event.data as { replacedBy?: unknown; replaced?: unknown } | undefined;
        if (event.type === "ask.superseded" && event.askId === id) {
          const by = typeof data?.replacedBy === "number" ? data.replacedBy : undefined;
          void replacedRef.current(id, by).catch(() => {});
        } else if (event.type === "ask.created" && Array.isArray(data?.replaced)) {
          for (const old of data.replaced) {
            if (typeof old !== "number") continue;
            lookup.changed(old);
            if (old === id) {
              setOutsideId(null);
              void replacedRef.current(id, event.askId).catch(() => {});
            }
          }
        }
      }),
    [lookup],
  );

  // When the ask in front changes without the person, typing must stay typing:
  // the line keeps the focus, the keys that answer rest a moment, and the line says why.
  const before = useRef<number | null>(null);
  useLayoutEffect(() => {
    const from = before.current;
    const to = current?.id ?? null;
    before.current = to;
    const change = afterChange({ from, to, cause: cause.current, typing: leftTyping.current });
    cause.current = null;
    leftTyping.current = false;
    // Whatever is in front stays in front until the person moves or it leaves.
    if (current && focusId !== current.id) {
      setFocusId(current.id);
      if (screen!.index >= 0) setLastIndex(screen!.index);
    }
    if (!change || from === null) return;
    quietUntil.current = performance.now() + QUIET_MS;
    const open = field.current;
    if (change.keepLine && open) {
      open.focus();
      open.setSelectionRange(open.value.length, open.value.length);
    }
    if (change.explain) void replacedRef.current(from).catch(() => {});
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- consume a focus request even if the displayed ask stayed put
  }, [current?.id, focusId]);

  const answer = async (ask: Ask, verdict: VerdictInput) => {
    lookup.cancel();
    arrival.current = { from: ask.id, by: lastInput() };
    cause.current = { from: ask.id, by: "answer" };
    let answered = false;
    try {
      const after = await client.answer({ id: ask.id, verdict });
      answered = after.state === "answered";
      dropDraft(ask.id);
      setLastIndex(Math.max(0, screen?.index ?? 0));
      if (outside?.id === ask.id) {
        setOutsideId(null);
        setFocusId(null);
      }
      if (verdict.kind === "not_now") {
        const back = after.snoozedUntil
          ? ` It returns ${returnsWords(new Date(after.snoozedUntil), new Date())}.`
          : "";
        say({ tone: "plain", text: `Put #${ask.id} back.${back}`, back: ask.id, after: ask.id });
      } else {
        say({
          tone: "plain",
          text: `Answered #${ask.id}: ${verdictWords(ask, verdict)}.`,
          after: ask.id,
        });
      }
    } catch (error) {
      if (cause.current?.from === ask.id) cause.current = null;
      if (watch && error instanceof ShowbyError && error.code === "superseded") {
        await replaced(ask.id, error.replacedBy, true).catch(() => {});
        return;
      }
      // A conflict on a second press may mean the first one landed: look before saying.
      const now =
        watch && error instanceof ShowbyError && error.code === "conflict"
          ? await client.getAsk({ id: ask.id }).then(
              (detail) => detail.ask,
              () => undefined,
            )
          : undefined;
      if (now?.state === "answered") dropDraft(ask.id);
      say({ tone: "warn", text: notSentWords(ask.id, describe(error).message, now) });
    } finally {
      if (answered) await refreshAnswered(ask.id);
      else await queryClient.invalidateQueries({ queryKey: keys.queue });
    }
  };

  const move = (by: number) => {
    if (!screen) return;
    const next = moveFocus(screen.strip, screen.index, by);
    if (next !== null) goTo(next);
  };

  // The line says what happened to the ask before: it waits while that ask is on screen,
  // keeping the line as it was, and arrives with the ask that follows.
  const onScreen = current?.id ?? null;
  const waitingLine = notice !== null && !noticeShows(notice, onScreen);
  const lastLine = useRef<Notice | null>(null);
  const shownLine = waitingLine ? lastLine.current : notice;
  lastLine.current = shownLine;
  const line = useLine(shownLine);
  const arrivedBy =
    current && arrival.current && arrival.current.from !== current.id
      ? arrival.current.by
      : undefined;
  const fromEmpty = !!current && emptyShown.current;
  useEffect(() => {
    emptyShown.current = !!queue.data && !current;
    if (current && arrival.current && arrival.current.from !== current.id) arrival.current = null;
  });

  // The ask that comes up after this one is fetched while this one is looked
  // at, a moment after it is on screen so its own files go first.
  const following = screen ? followingAsk(screen.strip, screen.index) : null;
  const ahead = useRef({ following, current });
  ahead.current = { following, current };
  useEffect(() => {
    const timer = setTimeout(
      () => warmAhead(ahead.current.following, ahead.current.current, client.fileUrl),
      AHEAD_MS,
    );
    return () => clearTimeout(timer);
  }, [following?.id, current?.id]);
  useEffect(() => () => warmAhead(null, null, client.fileUrl), []);

  if (queue.isPending) return <Waiting className="p-6 text-dim">Loading the queue…</Waiting>;
  if (queue.isError) return <Failed error={queue.error} />;

  if (deck && firstRun) return <FirstRunScreen />;
  const said = line.line && (
    <DeckNotice
      tone={line.line.tone}
      steady={line.steady}
      sameWords={line.sameWords}
      textKey={line.line.id}
      action={line.line.back !== undefined ? "Bring back" : undefined}
      onAction={async () => {
        const id = line.line!.back!;
        try {
          await bringBack(id);
          say({ tone: "plain", text: `Brought #${id} back.` });
        } catch (error) {
          warn(error);
        }
      }}
      onDismiss={() => setNotice(null)}
    >
      {line.line.text}
    </DeckNotice>
  );
  const focusBar = <FocusBar focus={queue.data.focus} paused={queue.data.paused} />;
  const deskTop = !deck && (
    <>
      {focusBar}
      {said}
    </>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {deck && (
        <>
          {said}
          <PasskeyOffer deck />
          <FirstRun deck />
          {focusBar}
        </>
      )}
      {current ? (
        <AskScreen
          key={current.id}
          ask={current}
          draft={draftOf(current.id, current.replaces)}
          onDraft={(text) => keepDraft(current.id, text)}
          line={field}
          onLeave={(typing) => (leftTyping.current = typing)}
          quiet={() => performance.now() < quietUntil.current}
          onAnswer={(verdict) => answer(current, verdict)}
          onMove={move}
          screen={screen!}
          layout={layout}
          arrivedBy={arrivedBy}
          fromEmpty={fromEmpty}
          top={deskTop}
        />
      ) : (
        <DeckEmpty screen={screen!} desk={deskTop} />
      )}
    </div>
  );
}

async function takeWayOut(way: WayOut, openProjects: () => void) {
  if (way.kind === "unfocus") await changeProjects({ focus: null });
  else if (way.kind === "resume") await changeProjects({ resume: way.project });
  else openProjects();
}

function useEmptyWords(screen: QueueScreen) {
  const me = useMe();
  const watch = can(me.data?.scopes, "watch");
  const projects = useProjects(watch && screen.counts.paused > 0 && !screen.focus);
  return emptyWords(
    { window: screen.strip, paused: screen.counts.paused, focus: screen.focus },
    projects.data,
  );
}

function useAnswers(
  ask: Ask,
  input: React.RefObject<HTMLTextAreaElement | null>,
  draft: string,
  onDraft: (text: string) => void,
  onAnswer: (verdict: VerdictInput) => Promise<void>,
) {
  const stage = useStage(ask);
  const [edited, setText] = useState<string>();
  const text = edited ?? draft;
  const [typing, setTypingNow] = useState(false);
  // "Write a line" opened with a tap eases into a field; with "/", it is one at once.
  const typingBy = useChangedBy(typing);
  // Leaving the field waits a moment, so a tap on Send or "or with A" lands
  // before the buttons under the thumb change back.
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  const [busy, setBusy] = useState(false);
  // "Not now" first asks how long.
  const [puttingBack, setPuttingBack] = useState(false);
  // The answer given looks pressed at once; the others dim only if it takes a while.
  const [pressed, setPressed] = useState<string | null>(null);
  const dictation = useDictation((value) => {
    setText(value);
    onDraft(value);
  });
  const submit = async (verdict: VerdictInput, which?: string) => {
    if (busy) return;
    dictation.abort();
    setBusy(true);
    setPressed(which ?? null);
    try {
      await onAnswer(verdict);
    } finally {
      setBusy(false);
      setPressed(null);
    }
  };
  const line = text.trim() ? { text: text.trim() } : {};
  return {
    ask,
    stage,
    input,
    text,
    busy,
    pressed,
    typing,
    puttingBack,
    submit,
    waiting: useDelayed(busy),
    tapped: typing && typingBy !== "keyboard",
    setTyping: (next: boolean) => {
      clearTimeout(leaving.current);
      if (next) setTypingNow(true);
      else leaving.current = setTimeout(() => setTypingNow(false), 150);
    },
    dictation,
    /** Tap to talk, tap again to stop. What is heard lands in the field; it never sends. */
    dictate: () => {
      if (!dictation.listening) input.current?.focus();
      dictation.toggle(text);
    },
    onText: (value: string) => {
      dictation.abort();
      setText(value);
      onDraft(value);
    },
    choose: (index: number) =>
      void submit({ kind: "choice", choice: index, ...line }, `choice:${index}`),
    none: () => void submit({ kind: "none", ...line }, "none"),
    // From the full-size view too, which gives way to the sheet.
    notNow: () => {
      if (stage.full !== null) stage.closeFull();
      setPuttingBack(true);
    },
    stayNow: () => setPuttingBack(false),
    putBack: (minutes: number) => {
      setPuttingBack(false);
      void submit({ kind: "not_now", minutes }, "notNow");
    },
    sendText: () => {
      if (text.trim()) void submit({ kind: "text", text: text.trim() }, "text");
    },
  };
}
type Answers = ReturnType<typeof useAnswers>;

function AskScreen({
  ask,
  draft,
  onDraft,
  line,
  onLeave,
  quiet,
  onAnswer,
  onMove,
  screen,
  layout,
  arrivedBy,
  fromEmpty,
  top,
}: {
  ask: Ask;
  draft: string;
  onDraft: (text: string) => void;
  /** The page's line: it hands the focus on when the ask in front changes. */
  line: React.RefObject<HTMLTextAreaElement | null>;
  /** Called as this screen goes, with whether its line had the focus. */
  onLeave: (typing: boolean) => void;
  /** True for a moment after the ask in front changed without the person. */
  quiet: () => boolean;
  onAnswer: (verdict: VerdictInput) => Promise<void>;
  onMove: (by: number) => void;
  screen: QueueScreen;
  layout: LayoutMode;
  /** How the answer before it was given: after a pointer, its words come up in place. */
  arrivedBy?: InputKind;
  /** It arrived into the empty room: the whole screen comes up. */
  fromEmpty: boolean;
  top: React.ReactNode;
}) {
  const a = useAnswers(ask, line, draft, onDraft, onAnswer);
  // Before the screen leaves the page, while its line can still say it had the focus.
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useLayoutEffect(() => {
    const field = line.current;
    return () => leave.current(!!field && document.activeElement === field);
  }, [line]);
  const { stage, input, text, choose, none, notNow, typing } = a;
  const [entry] = useState(() =>
    fromEmpty ? "room" : arrivedBy && arrivedBy !== "keyboard" ? "pointer" : null,
  );
  const arriving = useArriving(entry !== null, motionMs(entry === "room" ? "slow" : "fast"));
  const reported = useRef(new Set<number>());

  useKeys((event, inText) => {
    // The sheet that asks how long has the keys while it is open.
    if (a.puttingBack) return;
    if (event.repeat && event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const action = actionFor(event, {
      choices: ask.choices.length,
      files: ask.files.length,
      inText: inText && event.target === input.current,
      mode: "queue",
    });
    if (!action) return;
    if (inText && event.target !== input.current) return;
    event.preventDefault();
    if (quiet() && answers(action)) return;
    if (stage.handle(action)) return;
    const { type } = action;
    if (type === "choice") choose(action.index);
    else if (type === "none" && (ask.choices.length > 0 || text.trim())) none();
    else if (type === "notNow") notNow();
    else if (type === "text") input.current?.focus();
    else if (type === "submitText") a.sendText();
    else if (type === "blur") input.current?.blur();
    else if (type === "move") onMove(action.by);
  });

  const onDuration = (index: number, seconds: number) => {
    const file = ask.files[index];
    if (!file || reported.current.has(index) || !shouldReportDuration(file.duration, seconds))
      return;
    reported.current.add(index);
    // Refetch here too: a server that writes no `ask.repriced` event
    // would otherwise leave the old price on screen.
    void client
      .setDuration({ id: ask.id, index, duration: seconds })
      .then(() => queryClient.invalidateQueries({ queryKey: keys.queue }))
      .catch(() => {});
  };

  const sideways = layout === "deck-landscape";
  const { busy, tapped, pressed } = a;
  const choices = ask.choices.length > 0;
  const withText = text.trim() !== "";
  const showField = typing || !choices || withText;
  const [tall, setTall] = useState(false);
  const deskAnswers = (
    <div
      data-waiting={a.waiting ? "" : undefined}
      className="arrive flex shrink-0 flex-col gap-2 px-4 pt-2 pb-3"
    >
      <PluginControls ask={ask} playback={a.stage.transport} onAnswer={a.submit} />
      <Choices a={a} desk />
      {choices && (
        <DeskRow k={KEYS.none} onClick={a.none} disabled={busy} pressed={pressed === "none"}>
          None of these
        </DeskRow>
      )}
      <label
        data-pressed={pressed === "text" ? "" : undefined}
        data-tapped={tapped ? "" : undefined}
        className={cn(
          "answer flex w-full items-center gap-3 rounded-lg border px-3 has-disabled:cursor-progress",
          choices ? "min-h-11" : "min-h-[52px]",
          typing ? "field-open" : "border-line bg-raised hover:border-dim",
          tall && "items-start py-1",
        )}
      >
        <Key className={cn("h-6 min-w-6 text-xs", tall && "mt-2")}>{KEYS.text}</Key>
        <LineField
          a={a}
          onTall={setTall}
          lines={6}
          placeholder={
            choices ? (typing ? "A line, alone or with a choice" : "Write a line") : "Your answer"
          }
          className={cn(
            "min-w-0 flex-1 bg-transparent py-[9px] text-[15px] leading-[22px] outline-none",
            // Until it is used, the line reads as the row "Write a line"; open, as a field
            // whose placeholder is plainly a placeholder.
            choices && !typing
              ? "cursor-pointer placeholder:text-foreground"
              : "placeholder:text-dim placeholder:italic",
          )}
        />
        <MicButton a={a} className={cn("size-8 rounded-sm", tall && "mb-1 self-end")} />
        {a.text.trim() !== "" && (
          <button
            type="button"
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={a.sendText}
            disabled={busy}
            className={cn(
              "shrink-0 rounded-sm px-1.5 py-1 text-xs text-dim hover:text-foreground",
              tall && "mb-1.5 self-end",
            )}
          >
            Send
          </button>
        )}
      </label>
      <DictationProblem a={a} />
      <DeskRow
        k={KEYS.notNow}
        onClick={a.notNow}
        disabled={busy}
        pressed={pressed === "notNow"}
        icon={<Clock />}
        className="mt-1"
      >
        Not now
      </DeskRow>
      {/* While writing, the keys for the line take the foot's place, so nothing above moves. */}
      <KeysFoot
        context={{ mode: "queue", choices: ask.choices.length, files: ask.files.length }}
        instead={
          typing ? (
            <span className={cn("flex items-center gap-x-3", tapped && "tap-in")}>
              <span className="flex items-center gap-1.5">
                <Key>{KEYS.submit}</Key> send
              </span>
              {choices && (
                <span className="flex items-center gap-1.5">
                  <Key>Alt</Key>
                  <Key>{choiceKey(0)}</Key> with a choice
                </span>
              )}
              <span className="flex items-center gap-1.5">
                <Key>{KEYS.blur}</Key> leave
              </span>
            </span>
          ) : undefined
        }
      />
    </div>
  );
  // The field stays mounted throughout, so a tap that focuses it opens the keyboard at once.
  const deckAnswers = (
    <div
      data-waiting={a.waiting ? "" : undefined}
      className={cn(
        "flex flex-col",
        sideways
          ? "gap-1.5 px-3.5 pt-1.5 pb-1"
          : "gap-2 border-t border-line bg-surface px-4 pt-3 pb-[calc(0.5rem+var(--deck-bottom))]",
        typing && !sideways && "pt-2.5 pb-2.5",
      )}
    >
      {!typing && (
        <>
          <PluginControls ask={ask} playback={a.stage.transport} onAnswer={a.submit} />
          {!choices && (
            <p className="text-[13px] text-dim">No named choices. Answer with a line.</p>
          )}
          <Choices a={a} compact={sideways} />
        </>
      )}
      <label
        data-pressed={pressed === "text" ? "" : undefined}
        data-tapped={tapped ? "" : undefined}
        className={cn(
          showField ? "answer flex items-center gap-2 rounded-lg border pr-1.5 pl-3.5" : "sr-only",
          typing ? "field-open min-h-[52px]" : "min-h-12 border-line bg-raised",
          tall && "items-end py-1",
        )}
      >
        {!typing && <PenLine className={cn("size-[18px] shrink-0 text-dim", tall && "mb-3")} />}
        <LineField
          a={a}
          onTall={setTall}
          lines={5}
          placeholder={choices ? "A line, alone or with a choice" : "Your answer"}
          className="min-w-0 flex-1 bg-transparent py-2.5 text-base leading-6 outline-none placeholder:text-dim"
        />
        <MicButton a={a} className="size-10 rounded-lg" />
        {typing && (
          <button
            type="button"
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={a.sendText}
            disabled={busy || !withText}
            className={cn(
              "flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg bg-key px-3 text-sm font-semibold text-key-foreground disabled:cursor-progress",
              !busy && "disabled:opacity-40",
            )}
          >
            <Send className="size-4" />
            Send
          </button>
        )}
      </label>
      <DictationProblem a={a} />
      {typing && choices && (
        <div className={cn("flex items-center gap-2", tapped && "tap-in")}>
          <span className="mr-0.5 shrink-0 text-xs text-dim">or with</span>
          {ask.choices.map((_, index) => (
            <button
              key={index}
              type="button"
              onPointerDown={keepFocus}
              onMouseDown={keepFocus}
              onClick={() => a.choose(index)}
              disabled={busy}
              data-pressed={pressed === `choice:${index}` ? "" : undefined}
              className="answer press flex min-h-[52px] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-raised px-2 text-sm disabled:cursor-progress"
            >
              <span className="font-mono text-[13px] font-semibold text-key">
                {choiceKey(index)}
              </span>
              <span className="truncate">{choiceName(ask, index)}</span>
            </button>
          ))}
        </div>
      )}
      {!typing && (
        <div className={cn("flex", sideways ? "gap-1.5" : "gap-2")}>
          {[
            choices && {
              icon: <Ban />,
              label: sideways ? "None" : "None of these",
              k: KEYS.none,
              act: a.none,
              which: "none",
            },
            choices && {
              icon: <PenLine />,
              label: sideways ? "Write" : "Write a line",
              k: KEYS.text,
              act: () => a.input.current?.focus(),
            },
            { icon: <Clock />, label: "Not now", k: KEYS.notNow, act: a.notNow, which: "notNow" },
          ].map(
            (cell) =>
              cell && (
                <button
                  key={cell.k}
                  type="button"
                  onClick={cell.act}
                  disabled={busy}
                  data-pressed={cell.which && pressed === cell.which ? "" : undefined}
                  className={cn(
                    "answer press relative flex min-w-0 flex-1 flex-col items-center justify-center gap-[3px] rounded-lg border border-line bg-raised px-1 text-foreground active:border-dim active:bg-line disabled:cursor-progress [&_svg]:size-[19px]",
                    sideways
                      ? "min-h-[52px] text-[11.5px] [&_svg]:size-[17px]"
                      : "min-h-14 text-[12.5px]",
                  )}
                >
                  <Key className="absolute top-1 right-1">{cell.k}</Key>
                  {cell.icon}
                  <span className="truncate">{cell.label}</span>
                </button>
              ),
          )}
        </div>
      )}
    </div>
  );
  const root = useRef<HTMLDivElement>(null);
  const room = useSize(root);
  const panel = useRef<HTMLDivElement>(null);
  const panelSize = useSize(panel);
  const position = <Along index={screen.index} count={screen.strip.length} onMove={onMove} />;
  const foot = (
    <div ref={panel} className="arrive shrink-0">
      {deckAnswers}
    </div>
  );
  const stageRoom = Math.max(0, room.height - 48 - panelSize.height - (typing ? 52 : 76));
  const deckView = sideways ? (
    <div ref={root} className="flex min-h-0 flex-1 pb-[var(--deck-bottom)]">
      <DeckStage
        stage={stage}
        sideways
        bare={typing}
        limit={{ width: Math.max(0, room.width - SIDE_COLUMN), height: room.height }}
        onDuration={onDuration}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center">
          <MenuButton />
          {position}
        </div>
        {!typing && (
          <div className="arrive shrink-0 px-3.5 pb-1">
            <Meta ask={ask} ago={false} />
            <h1 className="mt-1 text-[15px] leading-[1.3] font-medium">{ask.question}</h1>
          </div>
        )}
        <div className="arrive min-h-0 flex-1 overflow-y-auto">
          {!typing && ask.note && <p className="px-3.5 text-[13px] text-dim">{ask.note}</p>}
          {!typing && (
            <div className="px-3.5 pt-2 empty:hidden">
              <PluginPanels slot="ask.below" ask={ask} />
            </div>
          )}
        </div>
        {foot}
      </div>
    </div>
  ) : (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      <DeckTop>
        {position}
        {screen.counts.waiting > 0 && (
          <TopCount
            n={screen.counts.waiting}
            words="more waiting"
            more={screen.counts.waitingTime}
          />
        )}
      </DeckTop>
      <DeckStage
        stage={stage}
        bare={typing}
        limit={{ width: room.width, height: stageRoom }}
        onDuration={onDuration}
      />
      <div className="arrive min-h-0 flex-1 overflow-y-auto">
        <Question ask={ask} oneLine={typing} />
        {!typing && (
          <div className="flex flex-col gap-3 px-4 pb-3 empty:hidden">
            <PluginPanels slot="ask.below" ask={ask} />
            <PluginPanels slot="queue.side" />
          </div>
        )}
      </div>
      {foot}
    </div>
  );

  return (
    <>
      <FullView
        stage={stage}
        textInput={input}
        answers={[
          ...ask.choices.map((_, index) => ({
            k: choiceKey(index),
            label: choiceName(ask, index),
            act: () => choose(index),
          })),
          ...(ask.choices.length > 0
            ? [{ k: KEYS.none, label: "None of these", act: none, quiet: true }]
            : []),
          { k: KEYS.notNow, label: "Not now", act: notNow, quiet: true },
        ]}
      />
      <PutBack open={a.puttingBack} layout={layout} onClose={a.stayNow} onPick={a.putBack} />
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-arrive={arriving ? (entry === "room" ? "room" : "") : undefined}
      >
        {layout !== "desk" ? (
          deckView
        ) : (
          <DeskFrame
            take={<DeskTake stage={stage} onDuration={onDuration} />}
            column={
              <>
                <ColumnTop right={`${screen.counts.waiting} waiting`}>
                  <Along tight index={screen.index} count={screen.strip.length} onMove={onMove} />
                </ColumnTop>
                {top}
                <div className="arrive min-h-0 flex-1 overflow-y-auto">
                  <ColumnQuestion ask={ask} id />
                  <div className="flex flex-col gap-3 px-5 pt-3 pb-3 empty:hidden">
                    <PluginPanels slot="ask.below" ask={ask} />
                    <PluginPanels slot="queue.side" />
                  </div>
                </div>
                {deskAnswers}
              </>
            }
          />
        )}
      </div>
    </>
  );
}

function Choices({ a, desk, compact }: { a: Answers; desk?: boolean; compact?: boolean }) {
  const { ask } = a;
  if (ask.choices.length === 0) return null;
  // Many choices scroll in their own box, so the question, the take and the other answers stay in view.
  return (
    <div
      className={cn(
        "-mx-1 flex max-h-[calc(var(--vv-height,100dvh)*0.45)] shrink-0 flex-col overflow-y-auto overscroll-contain px-1",
        compact ? "gap-1.5" : "gap-2",
      )}
    >
      <ChoiceButtons a={a} desk={desk} compact={compact} />
    </div>
  );
}

function ChoiceButtons({ a, desk, compact }: { a: Answers; desk?: boolean; compact?: boolean }) {
  const { ask, stage } = a;
  return ask.choices.map((choice, index) => {
    const file = ask.files.length > 1 ? choice.file : undefined;
    return (
      <button
        key={index}
        type="button"
        data-choice={index}
        data-pressed={a.pressed === `choice:${index}` ? "" : undefined}
        onClick={() => a.choose(index)}
        disabled={a.busy}
        className={cn(
          "answer press flex w-full items-center rounded-lg border border-line bg-raised text-left active:border-dim active:bg-line disabled:cursor-progress",
          desk
            ? "min-h-[52px] gap-3 px-3 hover:border-dim"
            : compact
              ? "min-h-[52px] gap-3 px-3"
              : "min-h-[52px] gap-3.5 pr-2.5 pl-4",
        )}
      >
        {desk && (
          <Key next className="h-6 min-w-6 text-xs">
            {choiceKey(index)}
          </Key>
        )}
        <span
          className={cn(
            "w-3 shrink-0 font-mono font-semibold text-key",
            compact ? "text-sm" : "text-[15px]",
            desk && "hidden pointer-coarse:inline",
          )}
        >
          {choiceKey(index)}
        </span>
        {/* A choice is read before it is picked: a long one wraps, never cut short. */}
        <span
          className={cn(
            "min-w-0 flex-1 py-2.5 leading-snug [overflow-wrap:anywhere]",
            compact || desk ? "text-[15px]" : "text-base",
          )}
        >
          {choiceName(ask, index)}
        </span>
        {file !== undefined && (!desk || stage.layout === "flip") && file === stage.focus && (
          <span className="shrink-0 text-xs text-dim">on screen</span>
        )}
        {file !== undefined && !compact && (
          <Thumb ask={ask} index={file} className={cn("h-[27px] w-12", !desk && "ml-1")} />
        )}
      </button>
    );
  });
}

/** One line until the text breaks or wraps, then a box growing up to `lines`. Shift+Enter breaks the line. */
function LineField({
  a,
  lines,
  onTall,
  placeholder,
  className,
}: {
  a: Answers;
  lines: number;
  onTall: (tall: boolean) => void;
  placeholder: string;
  className: string;
}) {
  const { input, text } = a;
  const fit = useCallback(() => {
    const field = input.current;
    if (!field) return;
    const style = getComputedStyle(field);
    const line = parseFloat(style.lineHeight);
    const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    field.style.height = "auto";
    const full = field.scrollHeight;
    const most = line * lines + pad;
    field.style.height = `${Math.min(full, most)}px`;
    field.style.overflowY = full > most ? "auto" : "hidden";
    onTall(full > line * 1.5 + pad);
  }, [input, lines, onTall]);
  // Reading scrollHeight forces layout. A live update to the queue or a menu
  // opening does not change the line. Its text, available width or font can.
  useLayoutEffect(fit, [fit, text, placeholder, className]);
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    let width = field.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (width === field.offsetWidth) return;
      width = field.offsetWidth;
      fit();
    });
    observer.observe(field);
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [input, fit]);
  return (
    <textarea
      ref={a.input}
      rows={1}
      value={a.text}
      maxLength={2000}
      enterKeyHint="send"
      onKeyDown={(event) => {
        // A held Enter repeats past the page's keys; it must not break the line either.
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing)
          event.preventDefault();
      }}
      onChange={(event) => a.onText(event.target.value)}
      onFocus={() => a.setTyping(true)}
      onBlur={() => a.setTyping(false)}
      disabled={a.busy}
      aria-label={
        a.ask.choices.length > 0 ? "A line of text, alone or with a choice" : "Your answer"
      }
      placeholder={a.dictation.listening ? "Listening…" : placeholder}
      className={cn("block resize-none", className)}
    />
  );
}

const keepFocus = (event: React.PointerEvent | React.MouseEvent) => event.preventDefault();

/** Offered only where the browser can turn speech into text. */
function MicButton({ a, className }: { a: Answers; className: string }) {
  const { supported, listening } = a.dictation;
  if (!supported) return null;
  return (
    <button
      type="button"
      onPointerDown={keepFocus}
      onMouseDown={keepFocus}
      onClick={a.dictate}
      disabled={a.busy}
      aria-pressed={listening}
      aria-label="Dictate"
      title={listening ? "Stop dictation" : "Dictate"}
      className={cn(
        "flex shrink-0 items-center justify-center disabled:cursor-progress [&_svg]:size-[18px]",
        listening ? "bg-key text-key-foreground" : "text-dim hover:text-foreground",
        className,
      )}
    >
      <Mic />
    </button>
  );
}

function DictationProblem({ a }: { a: Answers }) {
  const { problem } = a.dictation;
  return problem ? (
    <p role="status" className="px-1 text-[13px] text-danger">
      {problem}
    </p>
  ) : null;
}

const SIDE_COLUMN = 216;

/** How much of the deck's lists shows under the empty queue's words, as a hint to scroll. */
const PEEK = 76;

function DeckEmpty({ screen, desk }: { screen: QueueScreen; desk: React.ReactNode }) {
  const me = useMe();
  const review = can(me.data?.scopes, "review");
  const watch = can(me.data?.scopes, "watch");
  const answer = can(me.data?.scopes, "answer");
  const push = usePushState();
  const [, navigate] = useLocation();
  const { held, snoozed, paused } = screen.counts;
  const asks = useSnoozed(watch && snoozed > 0);
  const next = asks.data?.[0];
  const special = useEmptyWords(screen);
  const { page, backdrop } = useBackdrop(watch || answer);
  const [problem, setProblem] = useState<string | null>(null);
  const own = personWords(page);
  // When pause or focus empties the window, the product says so in its own
  // words with the way out; the person's words never hide that.
  const words: SceneWords = special
    ? {
        headline: special.title,
        line: special.body,
        action: (
          <>
            {special.way && (
              <button
                type="button"
                onClick={() =>
                  void takeWayOut(special.way!, () => setDeck({ menu: true })).catch((error) =>
                    setProblem(describe(error).message),
                  )
                }
                className="mt-5 min-h-[52px] self-start rounded-lg border border-line bg-raised px-6 text-base"
              >
                {special.way.label}
              </button>
            )}
            {problem && <p className="mt-2 text-sm text-danger">{problem}</p>}
          </>
        ),
      }
    : {
        headline: own.headline,
        line:
          page?.line === undefined && push.data === "on"
            ? `${own.line} This device gets a notification when they do.`
            : own.line,
      };
  // Drawn only while the window is empty; any ask in front gets the neutral room.
  const shown = emptyRoom(screen) ? backdrop : undefined;
  const rows = [
    snoozed > 0 &&
      !watch && {
        icon: <Clock />,
        name: "Put back",
        hint: next ? `#${next.id} comes back ${relative(next.snoozedUntil!)}` : "with “not now”",
        value: snoozed,
      },
    review && {
      icon: <Eye />,
      name: "Held for a second look",
      hint: held > 0 ? "waiting for you to release or return" : "nothing held",
      value: held,
      onClick: () => navigate("/review"),
    },
    watch &&
      screen.counts.fyi > 0 && {
        icon: <Megaphone />,
        name: "FYI",
        hint: "what your agents did, one line each",
        value: screen.counts.fyi,
        onClick: () => navigate("/fyi"),
      },
    paused > 0 && {
      icon: <PauseCircle />,
      name: "Paused",
      hint: screen.focus ? `outside the focus on ${screen.focus}` : "in paused projects",
      value: paused,
      onClick: watch ? () => setDeck({ menu: true }) : undefined,
    },
  ];
  const lists = (
    <>
      {snoozed > 0 && watch && (
        <section aria-label="Put back">
          <ListHead right={snoozed}>Put back</ListHead>
          <PutBackList />
        </section>
      )}
      {rows.map(
        (row) =>
          row && (
            <button
              key={row.name}
              type="button"
              disabled={!row.onClick}
              onClick={row.onClick}
              className="flex min-h-14 w-full items-center gap-3.5 border-t border-line px-4 text-left disabled:cursor-default [&>svg]:size-5"
            >
              <span className="text-dim [&>svg]:size-5">{row.icon}</span>
              <span className="flex-1 text-base leading-tight">
                {row.name}
                <br />
                <span className="text-[13px] text-dim">{row.hint}</span>
              </span>
              <span className="font-mono text-[15px] tabular">{row.value}</span>
              <ChevronRight className={cn("size-[18px] text-dim", !row.onClick && "invisible")} />
            </button>
          ),
      )}
      <div className={cn((snoozed > 0 || rows.some(Boolean)) && "border-t border-line")}>
        <LastAnswers deck={!desk} />
      </div>
    </>
  );
  if (desk) {
    return (
      <DeskFrame
        take={<EmptyScene backdrop={shown} words={words} below={<EmptyPanels />} rise />}
        column={
          <>
            <ColumnTop right="0 in front" />
            {desk}
            <div className="flex flex-col">
              <PasskeyOffer deck />
              <FirstRun deck />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{lists}</div>
            <div className="border-t border-line">
              <KeysFoot context={{ mode: "queue", choices: 0, files: 0 }} />
            </div>
            <div className="h-3 shrink-0" />
          </>
        }
      />
    );
  }
  const clear = `calc(${PEEK}px + var(--deck-bottom, 0px))`;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <EmptyScene
        className="absolute inset-0"
        backdrop={shown}
        words={words}
        deck
        rise
        footer={clear}
        below={<EmptyPanels />}
        after={
          <div className="min-h-[60%] rounded-t-xl border-t border-line bg-surface pb-[calc(0.5rem+var(--deck-bottom))]">
            <div aria-hidden className="mx-auto mt-2 h-1 w-9 rounded-full bg-line" />
            {lists}
          </div>
        }
      />
      <DeckTop
        className="absolute inset-x-0 top-0 z-10"
        style={
          shown
            ? {
                background:
                  "linear-gradient(to bottom, color-mix(in srgb, var(--stage) 80%, transparent), transparent)",
              }
            : undefined
        }
      >
        <span className="ml-auto pr-3.5 font-mono text-xs text-foreground">0 in front</span>
      </DeckTop>
    </div>
  );
}
