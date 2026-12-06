// The queue (R1–R4, R7, Q4): the first ask in the window at full size, the
// rest of the window as a thin strip, and every answer by keyboard.
import { ShowbyError, type Ask, type VerdictInput } from "@showby/protocol";
import { cn } from "cn";
import { useQuery } from "@tanstack/react-query";
import { Ban, ChevronRight, Clock, Eye, Megaphone, PauseCircle, PenLine, Send } from "lucide-react";
import { forwardRef, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import {
  Along,
  bringBack,
  Cell,
  ChoiceRow,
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
  useDeckState,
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
import { useKeys, useStage, type StageState } from "@/components/stage";
import { PluginControls, PluginPanels } from "@/plugins";
import { followingAsk, warmAhead } from "@/lib/ahead";
import { client, onEvent } from "@/lib/client";
import { can, changeProjects, describe, keys, queryClient, useMe, useProjects } from "@/lib/data";
import { relative } from "@/lib/format";
import { actionFor, choiceKey, choiceName, KEYS } from "@/lib/keys";
import {
  moveFocus,
  noticeShows,
  replacedWords,
  shapeQueue,
  shouldReportDuration,
  type QueueScreen,
} from "@/lib/queue-view";
import { lastInput, motionMs, type InputKind } from "@/lib/motion";
import { useChangedBy, useDelayed, useLine } from "@/lib/use-motion";
import { Waiting } from "@/components/waiting";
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

type Notice = {
  /** Grows with each line, so a later line changes only its words. */
  id: number;
  tone: NoticeTone;
  text: string;
  back?: number;
  /** The ask it is about, answered or put back: the line waits for the ask that follows. */
  after?: number;
};

/** Where the deck stands in the window, for its top bar. */
interface Position {
  index: number;
  count: number;
  waiting: number;
  waitingTime: string;
  onMove: (by: number) => void;
}

function verdictWords(ask: Ask, verdict: VerdictInput): string {
  const line = "text" in verdict && verdict.text ? `, “${verdict.text}”` : "";
  switch (verdict.kind) {
    case "choice": {
      const letter = choiceKey(verdict.choice);
      const name = choiceName(ask, verdict.choice);
      return `${name && name !== letter ? `${letter}, ${name}` : letter}${line}`;
    }
    case "none":
      return `none of these${line}`;
    case "text":
      return `“${verdict.text}”`;
    case "custom":
      return `${verdict.control}${line}`;
    case "not_now":
      return "not now";
  }
}

export function QueuePage() {
  const layout = useLayout();
  const deck = layout !== "desk";
  const firstRun = useFirstRunScreen();
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue() });
  const [focusId, setFocusId] = useState<number | null>(null);
  const [lastIndex, setLastIndex] = useState(0);
  const [outside, setOutside] = useState<Ask | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const lines = useRef(0);
  const say = (line: Omit<Notice, "id">) => setNotice({ ...line, id: ++lines.current });
  const drafts = useRef(new Map<number, string>());
  // How the last answer was given: after a click or a tap, the next ask's words come up in place.
  const arrival = useRef<{ from: number; by: InputKind } | null>(null);
  // The empty room was on screen: an ask arriving into it comes up as a whole.
  const emptyShown = useRef(false);

  const screen: QueueScreen | null = queue.data
    ? shapeQueue(queue.data, focusId, lastIndex, outside)
    : null;
  const current = screen?.current ?? null;

  // The menu names the ask on screen, and may ask for one brought back.
  const wanted = useDeckState().focus;
  useEffect(() => {
    if (wanted === null) return;
    setOutside(null);
    setFocusId(wanted);
    setDeck({ focus: null });
  }, [wanted]);
  useEffect(() => {
    setDeck({ onScreen: current?.id ?? null });
  }, [current?.id]);
  useEffect(() => () => setDeck({ onScreen: null }), []);

  // R7: the ask on screen was replaced. Say so and show its replacement. An
  // agent sending a new version is news, not a failure; only an answer that
  // could not be sent needs saying so.
  const handled = useRef(new Set<number>());
  const replaced = async (oldId: number, replacedBy?: number, answering = false) => {
    if (handled.current.has(oldId)) return;
    handled.current.add(oldId);
    arrival.current = null;
    let next = replacedBy;
    if (next === undefined) next = (await client.getAsk({ id: oldId })).ask.replacedBy;
    if (next === undefined) return;
    // Carry the half-typed answer and the focus over before any refetch can
    // put the new ask on screen without them.
    const draft = drafts.current.get(oldId);
    if (draft && !drafts.current.has(next)) drafts.current.set(next, draft);
    setFocusId(next);
    say({ tone: "news", text: replacedWords(oldId, next, answering) });
    const detail = await client.getAsk({ id: next });
    setOutside(detail.ask);
    void queryClient.invalidateQueries({ queryKey: keys.queue });
  };

  // The feed says so twice: the new ask names what it replaced, and the old
  // one is marked superseded. Whichever is read first wins.
  const shown = useRef<number | undefined>(undefined);
  shown.current = current?.id;
  const replacedRef = useRef(replaced);
  replacedRef.current = replaced;
  useEffect(
    () =>
      onEvent((event) => {
        // A pause or a focus decides what may be on screen: an ask kept from
        // outside the window gives way, so a stale copy never shows (J4, J5).
        if (event.type.startsWith("project.") || event.type === "focus.changed") {
          setOutside(null);
          return;
        }
        const id = shown.current;
        if (id === undefined || event.askId === undefined) return;
        const data = event.data as { replacedBy?: unknown; replaced?: unknown } | undefined;
        if (event.type === "ask.superseded" && event.askId === id) {
          const by = typeof data?.replacedBy === "number" ? data.replacedBy : undefined;
          void replacedRef.current(id, by).catch(() => {});
        } else if (
          event.type === "ask.created" &&
          Array.isArray(data?.replaced) &&
          data.replaced.includes(id)
        ) {
          void replacedRef.current(id, event.askId).catch(() => {});
        }
      }),
    [],
  );

  const answer = async (ask: Ask, verdict: VerdictInput) => {
    arrival.current = { from: ask.id, by: lastInput() };
    try {
      const after = await client.answer({ id: ask.id, verdict });
      drafts.current.delete(ask.id);
      setLastIndex(Math.max(0, screen?.index ?? 0));
      if (outside?.id === ask.id) {
        setOutside(null);
        setFocusId(null);
      }
      if (verdict.kind === "not_now") {
        const back = after.snoozedUntil ? ` It returns ${relative(after.snoozedUntil)}.` : "";
        say({ tone: "plain", text: `Put #${ask.id} back.${back}`, back: ask.id, after: ask.id });
      } else {
        say({
          tone: "plain",
          text: `Answered #${ask.id}: ${verdictWords(ask, verdict)}.`,
          after: ask.id,
        });
      }
    } catch (error) {
      if (error instanceof ShowbyError && error.code === "superseded") {
        await replaced(ask.id, error.replacedBy, true).catch(() => {});
        return;
      }
      const { message, hint } = describe(error);
      say({ tone: "warn", text: hint ? `${message} ${hint}` : message });
    } finally {
      await queryClient.invalidateQueries({ queryKey: keys.queue });
    }
  };

  const move = (by: number) => {
    if (!screen) return;
    const next = moveFocus(screen.strip, screen.index, by);
    if (next === null) return;
    arrival.current = null;
    setOutside(null);
    setFocusId(next);
    setLastIndex(screen.strip.findIndex((ask) => ask.id === next));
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
  // at, a moment after it is on screen so its own files go first (R1).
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
  if (queue.isError) {
    const { message, hint } = describe(queue.error);
    return (
      <div className="p-6">
        <p>{message}</p>
        {hint && <p className="text-dim">{hint}</p>}
      </div>
    );
  }

  if (deck && firstRun) return <FirstRunScreen />;
  const along: Position = {
    index: screen!.index,
    count: screen!.strip.length,
    waiting: screen!.counts.waiting,
    waitingTime: screen!.counts.waitingTime,
    onMove: move,
  };
  // The line saying what just happened: at the top of the deck, at the top of the desk's column.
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
          const { message, hint } = describe(error);
          say({ tone: "warn", text: hint ? `${message} ${hint}` : message });
        }
      }}
      onDismiss={() => setNotice(null)}
    >
      {line.line.text}
    </DeckNotice>
  );
  const focusBar = <FocusBar focus={queue.data.focus} paused={queue.data.paused} />;
  const ask = current && (
    <AskScreen
      key={current.id}
      ask={current}
      draft={drafts.current.get(current.id) ?? ""}
      onDraft={(text) => drafts.current.set(current.id, text)}
      onAnswer={(verdict) => answer(current, verdict)}
      onMove={move}
      along={along}
      layout={layout}
      arrivedBy={arrivedBy}
      fromEmpty={fromEmpty}
      top={
        deck ? undefined : (
          <>
            {focusBar}
            {said}
          </>
        )
      }
    />
  );

  if (deck) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {said}
        <PasskeyOffer deck />
        <FirstRun deck />
        {focusBar}
        {ask ?? <DeckEmpty screen={screen!} />}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {ask ?? (
        <DeckEmpty
          screen={screen!}
          desk={
            <>
              {focusBar}
              {said}
            </>
          }
        />
      )}
    </div>
  );
}

/** Take a way out of an empty window: lift the focus, resume, or open the projects. */
async function takeWayOut(way: WayOut, openProjects: () => void) {
  if (way.kind === "unfocus") await changeProjects({ focus: null });
  else if (way.kind === "resume") await changeProjects({ resume: way.project });
  else openProjects();
}

/** Why nothing is in front, when pause or focus keeps it back (J4, J5). */
function useEmptyWords(screen: QueueScreen) {
  const me = useMe();
  const watch = can(me.data?.scopes, "watch");
  const projects = useProjects(watch && screen.counts.paused > 0 && !screen.focus);
  return emptyWords(
    { window: screen.strip, paused: screen.counts.paused, focus: screen.focus },
    projects.data,
  );
}

function AskScreen({
  ask,
  draft,
  onDraft,
  onAnswer,
  onMove,
  along,
  layout,
  arrivedBy,
  fromEmpty,
  top,
}: {
  ask: Ask;
  draft: string;
  onDraft: (text: string) => void;
  onAnswer: (verdict: VerdictInput) => Promise<void>;
  onMove: (by: number) => void;
  /** Where this ask stands in the window. */
  along: Position;
  layout: LayoutMode;
  /** How the answer before it was given: after a pointer, its words come up in place. */
  arrivedBy?: InputKind;
  /** It arrived into the empty room: the whole screen comes up. */
  fromEmpty?: boolean;
  /** The desk's column: the focus and the last thing said, under its top. */
  top?: React.ReactNode;
}) {
  const sideways = layout === "deck-landscape";
  const stage = useStage(ask);
  const [text, setText] = useState(draft);
  const [typing, setTypingNow] = useState(false);
  // "Write a line" opened with a tap eases into a field; with "/", it is one at once.
  const typingBy = useChangedBy(typing);
  const tapped = typing && typingBy !== "keyboard";
  // How it came: decided once, as it arrives.
  const [entry] = useState(() =>
    fromEmpty ? "room" : arrivedBy && arrivedBy !== "keyboard" ? "pointer" : null,
  );
  // Into the empty room it comes the same way: its words and answers come up, the take is there at once.
  const [arriving, setArriving] = useState(entry !== null);
  useEffect(() => {
    if (!arriving) return;
    // A key or a press while its words come up finishes it at once.
    const end = () => setArriving(false);
    const timer = setTimeout(end, motionMs(entry === "room" ? "slow" : "fast") + 40);
    addEventListener("keydown", end, true);
    addEventListener("pointerdown", end, true);
    return () => {
      clearTimeout(timer);
      removeEventListener("keydown", end, true);
      removeEventListener("pointerdown", end, true);
    };
  }, [arriving]);
  // Leaving the field waits a moment, so a tap on Send or "or with A" lands
  // before the buttons under the thumb change back.
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const setTyping = (next: boolean) => {
    clearTimeout(leaving.current);
    if (next) setTypingNow(true);
    else leaving.current = setTimeout(() => setTypingNow(false), 150);
  };
  useEffect(() => () => clearTimeout(leaving.current), []);
  const [busy, setBusy] = useState(false);
  // The answer given looks pressed at once; the others dim only if it takes a while.
  const [pressed, setPressed] = useState<string | null>(null);
  const waiting = useDelayed(busy);
  const input = useRef<HTMLTextAreaElement>(null);
  const reported = useRef(new Set<number>());

  const submit = async (verdict: VerdictInput, which?: string) => {
    if (busy) return;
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
  const choose = (index: number) =>
    void submit({ kind: "choice", choice: index, ...line }, `choice:${index}`);
  const none = () => void submit({ kind: "none", ...line }, "none");
  const notNow = () => void submit({ kind: "not_now" }, "notNow");
  const sendText = () => {
    if (text.trim()) void submit({ kind: "text", text: text.trim() }, "text");
  };

  useKeys((event, inText) => {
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
    if (stage.handle(action)) return;
    switch (action.type) {
      case "choice":
        return choose(action.index);
      case "none":
        return ask.choices.length > 0 || text.trim() ? none() : undefined;
      case "notNow":
        return notNow();
      case "text":
        return input.current?.focus();
      case "submitText":
        return sendText();
      case "blur":
        return input.current?.blur();
      case "move":
        return onMove(action.by);
    }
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

  const view = (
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
  );

  const onText = (value: string) => {
    setText(value);
    onDraft(value);
  };

  const frame = (body: React.ReactNode) => (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-arrive={arriving ? (entry === "room" ? "room" : "") : undefined}
    >
      {body}
    </div>
  );

  if (layout !== "desk") {
    return (
      <>
        {view}
        {frame(
          <DeckAsk
            ask={ask}
            stage={stage}
            along={along}
            sideways={sideways}
            onDuration={onDuration}
            answers={
              <DeckAnswers
                ref={input}
                ask={ask}
                stage={stage}
                text={text}
                onText={onText}
                onChoice={choose}
                onNone={none}
                onNotNow={notNow}
                onSubmitText={sendText}
                onWrite={() => input.current?.focus()}
                onAnswer={submit}
                busy={busy}
                waiting={waiting}
                pressed={pressed}
                typing={typing}
                tapped={tapped}
                onTyping={setTyping}
                compact={sideways}
              />
            }
            typing={typing}
          />,
        )}
      </>
    );
  }

  return (
    <>
      {view}
      {frame(
        <DeskFrame
          take={<DeskTake stage={stage} onDuration={onDuration} />}
          column={
            <>
              <ColumnTop right={`${along.waiting} waiting`}>
                <Along tight index={along.index} count={along.count} onMove={along.onMove} />
              </ColumnTop>
              {top}
              <div className="arrive min-h-0 flex-1 overflow-y-auto">
                <ColumnQuestion ask={ask} id />
                <div className="flex flex-col gap-3 px-5 pt-3 pb-3 empty:hidden">
                  <PluginPanels slot="ask.below" ask={ask} />
                  <PluginPanels slot="queue.side" />
                </div>
              </div>
              <DeskAnswers
                ref={input}
                ask={ask}
                stage={stage}
                text={text}
                onText={onText}
                onChoice={choose}
                onNone={none}
                onNotNow={notNow}
                onSubmitText={sendText}
                onAnswer={submit}
                busy={busy}
                waiting={waiting}
                pressed={pressed}
                typing={typing}
                tapped={tapped}
                onTyping={setTyping}
              />
            </>
          }
        />,
      )}
    </>
  );
}

/**
 * The desk's answers, at the foot of the column (R3, R4): a row per choice
 * with its key, then None of these, the line, and Not now; a plugin's
 * controls above them; "? all keys" under them.
 */
const DeskAnswers = forwardRef<HTMLTextAreaElement, Omit<DeckAnswersProps, "onWrite" | "compact">>(
  function DeskAnswers(props, ref) {
    const { ask, stage, text, busy, typing, tapped, pressed } = props;
    const choices = ask.choices.length > 0;
    const several = ask.files.length > 1;
    const withText = text.trim() !== "";
    const [tall, setTall] = useState(false);
    return (
      <div
        data-waiting={props.waiting ? "" : undefined}
        className="arrive flex shrink-0 flex-col gap-2 px-4 pt-2 pb-3"
      >
        <PluginControls ask={ask} playback={stage.transport} onAnswer={props.onAnswer} />
        {ask.choices.map((choice, index) => {
          const file = several ? choice.file : undefined;
          return (
            <ChoiceRow
              key={index}
              desk
              index={index}
              label={choiceName(ask, index)}
              onClick={() => props.onChoice(index)}
              disabled={busy}
              pressed={pressed === `choice:${index}`}
              onScreen={file !== undefined && stage.layout === "flip" && file === stage.focus}
              thumb={
                file !== undefined ? (
                  <Thumb ask={ask} index={file} className="h-[27px] w-12" />
                ) : undefined
              }
            />
          );
        })}
        {choices && (
          <DeskRow
            k={KEYS.none}
            onClick={props.onNone}
            disabled={busy}
            pressed={pressed === "none"}
          >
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
            ref={ref}
            value={text}
            onTall={setTall}
            lines={6}
            onChange={(event) => props.onText(event.target.value)}
            onFocus={() => props.onTyping(true)}
            onBlur={() => props.onTyping(false)}
            disabled={busy}
            aria-label={choices ? "A line of text, alone or with a choice" : "Your answer"}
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
          {withText && (
            <button
              type="button"
              onPointerDown={keepFocus}
              onMouseDown={keepFocus}
              onClick={props.onSubmitText}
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
        <DeskRow
          k={KEYS.notNow}
          onClick={props.onNotNow}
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
  },
);

// ---------------------------------------------------------------- the deck (phones)

/** One ask on the deck: the take on top, the question, the answers under the thumb. */
function DeckAsk({
  ask,
  stage,
  along,
  sideways,
  onDuration,
  answers,
  typing,
}: {
  ask: Ask;
  stage: StageState;
  along: Position;
  sideways: boolean;
  onDuration: (index: number, seconds: number) => void;
  answers: React.ReactNode;
  typing: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const room = useSize(root);
  const panel = useRef<HTMLDivElement>(null);
  const panelSize = useSize(panel);
  const position = <Along index={along.index} count={along.count} onMove={along.onMove} />;

  if (sideways) {
    // The take on the left, filling the height; the answers in a column on the right.
    return (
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
          <div ref={panel} className="arrive shrink-0">
            {answers}
          </div>
        </div>
      </div>
    );
  }

  // What the stage may take: everything but the top bar, the answers, and
  // enough for the question's first line.
  const stageRoom = Math.max(0, room.height - 48 - panelSize.height - (typing ? 52 : 76));
  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      <DeckTop>
        {position}
        {along.waiting > 0 && (
          <TopCount n={along.waiting} words="more waiting" more={along.waitingTime} />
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
      <div ref={panel} className="arrive shrink-0">
        {answers}
      </div>
    </div>
  );
}

/** The width the answers keep on a phone on its side. */
const SIDE_COLUMN = 216;

interface DeckAnswersProps {
  ask: Ask;
  stage: StageState;
  text: string;
  onText: (text: string) => void;
  onChoice: (index: number) => void;
  onNone: () => void;
  onNotNow: () => void;
  onSubmitText: () => void;
  onWrite: () => void;
  onAnswer: (verdict: VerdictInput) => Promise<void>;
  busy: boolean;
  /** The answer has been travelling a while (useDelayed): the others dim. */
  waiting: boolean;
  /** Which answer was given: "choice:0", "none", "notNow" or "text". */
  pressed: string | null;
  typing: boolean;
  /** The field was opened with a tap, not with "/". */
  tapped: boolean;
  onTyping: (typing: boolean) => void;
  /** The narrow column of a phone on its side. */
  compact: boolean;
}

/**
 * The answer's field: one line, as a line reads, until the text breaks or
 * wraps, then a box that grows with it up to `lines` and scrolls past that.
 * Enter sends (the page's keys); Shift+Enter breaks the line.
 */
const LineField = forwardRef<
  HTMLTextAreaElement,
  Omit<React.ComponentProps<"textarea">, "ref" | "rows"> & {
    value: string;
    lines: number;
    onTall: (tall: boolean) => void;
  }
>(function LineField({ value, lines, onTall, onKeyDown, ...rest }, ref) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const field = own.current;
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
  });
  return (
    <textarea
      ref={(node) => {
        own.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      }}
      rows={1}
      value={value}
      maxLength={2000}
      enterKeyHint="send"
      onKeyDown={(event) => {
        // A held Enter repeats past the page's keys; it must not break the line either.
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing)
          event.preventDefault();
        onKeyDown?.(event);
      }}
      {...rest}
      className={cn("block resize-none", rest.className)}
    />
  );
});

/** Keeps the field focused while a button under the thumb is pressed. */
const keepFocus = (event: React.PointerEvent | React.MouseEvent) => event.preventDefault();

/**
 * The answers under the thumb (R3): a row per choice, then None of these,
 * Write a line and Not now. While writing, the field sits above the keyboard
 * with the choices beside it, so a line can go with a choice. The field stays
 * in place throughout, so focusing it from a tap opens the keyboard at once.
 */
const DeckAnswers = forwardRef<HTMLTextAreaElement, DeckAnswersProps>(
  function DeckAnswers(props, ref) {
    const { ask, stage, text, busy, typing, tapped, pressed, compact } = props;
    const choices = ask.choices.length > 0;
    const several = ask.files.length > 1;
    const withText = text.trim() !== "";
    const showField = typing || !choices || withText;
    const [tall, setTall] = useState(false);
    return (
      <div
        data-waiting={props.waiting ? "" : undefined}
        className={cn(
          "flex flex-col",
          compact
            ? "gap-1.5 pt-1.5 pr-0 pb-1 pl-3.5"
            : "gap-2 border-t border-line bg-surface px-4 pt-3 pb-[calc(0.5rem+var(--deck-bottom))]",
          typing && !compact && "pt-2.5 pb-2.5",
        )}
      >
        {!typing && (
          <PluginControls ask={ask} playback={stage.transport} onAnswer={props.onAnswer} />
        )}
        {!typing && !choices && (
          <p className="text-[13px] text-dim">No named choices. Answer with a line.</p>
        )}
        {!typing &&
          ask.choices.map((choice, index) => {
            const file = several ? choice.file : undefined;
            return (
              <ChoiceRow
                key={index}
                index={index}
                label={choiceName(ask, index)}
                onClick={() => props.onChoice(index)}
                disabled={busy}
                pressed={pressed === `choice:${index}`}
                compact={compact}
                onScreen={file !== undefined && file === stage.focus}
                thumb={
                  file !== undefined && !compact ? (
                    <Thumb ask={ask} index={file} className="ml-1 h-[27px] w-12" />
                  ) : undefined
                }
              />
            );
          })}
        <label
          data-pressed={pressed === "text" ? "" : undefined}
          data-tapped={tapped ? "" : undefined}
          className={cn(
            showField
              ? "answer flex items-center gap-2 rounded-lg border pr-1.5 pl-3.5"
              : "sr-only",
            typing ? "field-open min-h-[52px]" : "min-h-12 border-line bg-raised",
            tall && "items-end py-1",
          )}
        >
          {!typing && <PenLine className={cn("size-[18px] shrink-0 text-dim", tall && "mb-3")} />}
          <LineField
            ref={ref}
            value={text}
            onTall={setTall}
            lines={5}
            onChange={(event) => props.onText(event.target.value)}
            onFocus={() => props.onTyping(true)}
            onBlur={() => props.onTyping(false)}
            disabled={busy}
            aria-label={choices ? "A line of text, alone or with a choice" : "Your answer"}
            placeholder={choices ? "A line, alone or with a choice" : "Your answer"}
            className="min-w-0 flex-1 bg-transparent py-2.5 text-base leading-6 outline-none placeholder:text-dim"
          />
          {typing && (
            <button
              type="button"
              onPointerDown={keepFocus}
              onMouseDown={keepFocus}
              onClick={props.onSubmitText}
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
        {typing && choices && (
          <div className={cn("flex items-center gap-2", tapped && "tap-in")}>
            <span className="mr-0.5 shrink-0 text-xs text-dim">or with</span>
            {ask.choices.map((_, index) => (
              <button
                key={index}
                type="button"
                onPointerDown={keepFocus}
                onMouseDown={keepFocus}
                onClick={() => props.onChoice(index)}
                disabled={busy}
                data-pressed={pressed === `choice:${index}` ? "" : undefined}
                className="answer press flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-raised px-2 text-sm disabled:cursor-progress"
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
          <div className={cn("flex", compact ? "gap-1.5" : "gap-2")}>
            {choices && (
              <Cell
                icon={<Ban />}
                label={compact ? "None" : "None of these"}
                k={KEYS.none}
                onClick={props.onNone}
                disabled={busy}
                pressed={pressed === "none"}
                compact={compact}
              />
            )}
            {choices && (
              <Cell
                icon={<PenLine />}
                label={compact ? "Write" : "Write a line"}
                k={KEYS.text}
                onClick={props.onWrite}
                disabled={busy}
                compact={compact}
              />
            )}
            <Cell
              icon={<Clock />}
              label="Not now"
              k={KEYS.notNow}
              onClick={props.onNotNow}
              disabled={busy}
              pressed={pressed === "notNow"}
              compact={compact}
            />
          </div>
        )}
      </div>
    );
  },
);

/** How much of the deck's lists shows under the empty queue's words, as a hint to scroll. */
const PEEK = 76;

/**
 * Nothing in front (T3): the person's own page. Their backdrop and words in
 * the area where a take would be, and beside it (under it, on a phone) what
 * was put back, what waits for a second look and their last answers.
 */
function DeckEmpty({ screen, desk }: { screen: QueueScreen; desk?: React.ReactNode }) {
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
  const lists = (
    <>
      {snoozed > 0 &&
        (watch ? (
          <section aria-label="Put back">
            <ListHead right={snoozed}>Put back</ListHead>
            <PutBackList />
          </section>
        ) : (
          <EmptyRow
            icon={<Clock />}
            name="Put back"
            hint={
              next ? `#${next.id} comes back ${relative(next.snoozedUntil!)}` : "with “not now”"
            }
            value={snoozed}
          />
        ))}
      {review && (
        <EmptyRow
          icon={<Eye />}
          name="Held for a second look"
          hint={held > 0 ? "waiting for you to release or return" : "nothing held"}
          value={held}
          onClick={() => navigate("/review")}
        />
      )}
      {watch && screen.counts.fyi > 0 && (
        <EmptyRow
          icon={<Megaphone />}
          name="FYI"
          hint="what your agents did, one line each"
          value={screen.counts.fyi}
          onClick={() => navigate("/fyi")}
        />
      )}
      {paused > 0 && (
        <EmptyRow
          icon={<PauseCircle />}
          name="Paused"
          hint={screen.focus ? `outside the focus on ${screen.focus}` : "in paused projects"}
          value={paused}
          onClick={watch ? () => setDeck({ menu: true }) : undefined}
        />
      )}
      <div
        className={cn(
          (snoozed > 0 || review || paused > 0 || (watch && screen.counts.fyi > 0)) &&
            "border-t border-line",
        )}
      >
        <LastAnswers deck={desk === undefined} />
      </div>
    </>
  );
  if (desk !== undefined) {
    // The desk: the backdrop and words where a take would be; the column holds
    // the notices that no longer sit above a take, and the lists.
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
  // The phone: the backdrop fills the screen behind the top bar, the words sit
  // above the lists, which peek up from the bottom and scroll up over the picture.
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

function EmptyRow({
  icon,
  name,
  hint,
  value,
  open,
  onClick,
}: {
  icon: React.ReactNode;
  name: string;
  hint: string;
  value: number;
  open?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      disabled={!onClick}
      aria-expanded={open}
      onClick={onClick}
      className="flex min-h-14 w-full items-center gap-3.5 border-t border-line px-4 text-left disabled:cursor-default [&>svg]:size-5"
    >
      <span className="text-dim [&>svg]:size-5">{icon}</span>
      <span className="flex-1 text-base leading-tight">
        {name}
        <br />
        <span className="text-[13px] text-dim">{hint}</span>
      </span>
      <span className="font-mono text-[15px] tabular">{value}</span>
      <ChevronRight className={cn("size-[18px] text-dim", !onClick && "invisible")} />
    </button>
  );
}
