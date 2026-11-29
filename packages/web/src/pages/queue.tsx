// The queue (R1–R4, R7, Q4): the first ask in the window at full size, the
// rest of the window as a thin strip, and every answer by keyboard.
import { ShowbyError, type Ask, type VerdictInput } from "@showby/protocol";
import { cn } from "cn";
import { useQuery } from "@tanstack/react-query";
import { Ban, ChevronRight, Clock, Eye, PauseCircle, PenLine, Send } from "lucide-react";
import { forwardRef, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import {
  Along,
  bringBack,
  Cell,
  ChoiceRow,
  DeckNotice,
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
import { client, onEvent } from "@/lib/client";
import { can, changeProjects, describe, keys, queryClient, useMe, useProjects } from "@/lib/data";
import { relative } from "@/lib/format";
import { actionFor, choiceKey, choiceName, KEYS } from "@/lib/keys";
import { moveFocus, shapeQueue, shouldReportDuration, type QueueScreen } from "@/lib/queue-view";
import type { LayoutMode } from "@/lib/layout";
import { useLayout, useSize } from "@/lib/use-layout";
import { usePushState } from "@/lib/push";
import { emptyWords, type WayOut } from "@/lib/projects";

type Notice = { tone: "plain" | "warn"; text: string; back?: number };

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
  const drafts = useRef(new Map<number, string>());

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

  // R7: the ask on screen was replaced. Say so and show its replacement.
  const handled = useRef(new Set<number>());
  const replaced = async (oldId: number, replacedBy?: number) => {
    if (handled.current.has(oldId)) return;
    handled.current.add(oldId);
    let next = replacedBy;
    if (next === undefined) next = (await client.getAsk({ id: oldId })).ask.replacedBy;
    if (next === undefined) return;
    // Carry the half-typed answer and the focus over before any refetch can
    // put the new ask on screen without them.
    const draft = drafts.current.get(oldId);
    if (draft && !drafts.current.has(next)) drafts.current.set(next, draft);
    setFocusId(next);
    setNotice({
      tone: "warn",
      text: `Ask #${oldId} was replaced by #${next} while it was on screen. This is the new one.`,
    });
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
        setNotice({ tone: "plain", text: `Put #${ask.id} back.${back}`, back: ask.id });
      } else {
        setNotice({ tone: "plain", text: `Answered #${ask.id}: ${verdictWords(ask, verdict)}.` });
      }
    } catch (error) {
      if (error instanceof ShowbyError && error.code === "superseded") {
        await replaced(ask.id, error.replacedBy).catch(() => {});
        return;
      }
      const { message, hint } = describe(error);
      setNotice({ tone: "warn", text: hint ? `${message} ${hint}` : message });
    } finally {
      await queryClient.invalidateQueries({ queryKey: keys.queue });
    }
  };

  const move = (by: number) => {
    if (!screen) return;
    const next = moveFocus(screen.strip, screen.index, by);
    if (next === null) return;
    setOutside(null);
    setFocusId(next);
    setLastIndex(screen.strip.findIndex((ask) => ask.id === next));
  };

  if (queue.isPending) return <p className="p-6 text-dim">Loading the queue…</p>;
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
  const said = notice && (
    <DeckNotice
      tone={notice.tone}
      action={notice.back !== undefined ? "Bring back" : undefined}
      onAction={async () => {
        const id = notice.back!;
        try {
          await bringBack(id);
          setNotice({ tone: "plain", text: `Brought #${id} back.` });
        } catch (error) {
          const { message, hint } = describe(error);
          setNotice({ tone: "warn", text: hint ? `${message} ${hint}` : message });
        }
      }}
      onDismiss={() => setNotice(null)}
    >
      {notice.text}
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
  /** The desk's column: the focus and the last thing said, under its top. */
  top?: React.ReactNode;
}) {
  const sideways = layout === "deck-landscape";
  const stage = useStage(ask);
  const [text, setText] = useState(draft);
  const [typing, setTypingNow] = useState(false);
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
  const input = useRef<HTMLInputElement>(null);
  const reported = useRef(new Set<number>());

  const submit = async (verdict: VerdictInput) => {
    if (busy) return;
    setBusy(true);
    try {
      await onAnswer(verdict);
    } finally {
      setBusy(false);
    }
  };
  const line = text.trim() ? { text: text.trim() } : {};
  const choose = (index: number) => void submit({ kind: "choice", choice: index, ...line });
  const none = () => void submit({ kind: "none", ...line });
  const notNow = () => void submit({ kind: "not_now" });
  const sendText = () => {
    if (text.trim()) void submit({ kind: "text", text: text.trim() });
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

  if (layout !== "desk") {
    return (
      <>
        {view}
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
              typing={typing}
              onTyping={setTyping}
              compact={sideways}
            />
          }
          typing={typing}
        />
      </>
    );
  }

  return (
    <>
      {view}
      <DeskFrame
        take={<DeskTake stage={stage} onDuration={onDuration} />}
        column={
          <>
            <ColumnTop right={`${along.waiting} waiting`}>
              <Along tight index={along.index} count={along.count} onMove={along.onMove} />
            </ColumnTop>
            {top}
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ColumnQuestion ask={ask} />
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
              typing={typing}
              onTyping={setTyping}
            />
          </>
        }
      />
    </>
  );
}

/**
 * The desk's answers, at the foot of the column (R3, R4): a row per choice
 * with its key, then None of these, the line, and Not now; a plugin's
 * controls above them; "? all keys" under them.
 */
const DeskAnswers = forwardRef<HTMLInputElement, Omit<DeckAnswersProps, "onWrite" | "compact">>(
  function DeskAnswers(props, ref) {
    const { ask, stage, text, busy, typing } = props;
    const choices = ask.choices.length > 0;
    const several = ask.files.length > 1;
    const withText = text.trim() !== "";
    return (
      <div className="flex shrink-0 flex-col gap-2 px-4 pt-2 pb-3">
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
          <DeskRow k={KEYS.none} onClick={props.onNone} disabled={busy}>
            None of these
          </DeskRow>
        )}
        <label
          className={cn(
            "flex w-full items-center gap-3 rounded-lg border bg-raised px-3",
            choices ? "min-h-11" : "min-h-[52px]",
            typing ? "border-key" : "border-line hover:border-dim",
          )}
        >
          <Key className="h-6 min-w-6 text-xs">{KEYS.text}</Key>
          <input
            ref={ref}
            value={text}
            onChange={(event) => props.onText(event.target.value)}
            onFocus={() => props.onTyping(true)}
            onBlur={() => props.onTyping(false)}
            disabled={busy}
            maxLength={2000}
            enterKeyHint="send"
            aria-label={choices ? "A line of text, alone or with a choice" : "Your answer"}
            placeholder={
              choices ? (typing ? "A line, alone or with a choice" : "Write a line") : "Your answer"
            }
            className={cn(
              "h-10 min-w-0 flex-1 bg-transparent text-[15px] outline-none",
              // Until it is used, the line reads as the row "Write a line".
              choices && !typing ? "placeholder:text-foreground" : "placeholder:text-dim",
            )}
          />
          {withText && (
            <button
              type="button"
              onPointerDown={keepFocus}
              onMouseDown={keepFocus}
              onClick={props.onSubmitText}
              disabled={busy}
              className="shrink-0 rounded-sm px-1.5 py-1 text-xs text-dim hover:text-foreground disabled:opacity-40"
            >
              Send
            </button>
          )}
        </label>
        {typing && (
          <p className="-mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-dim pointer-coarse:hidden">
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
          </p>
        )}
        <DeskRow k={KEYS.notNow} onClick={props.onNotNow} disabled={busy} quiet>
          Not now
        </DeskRow>
        <KeysFoot
          context={{ mode: "queue", choices: ask.choices.length, files: ask.files.length }}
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
            <div className="shrink-0 px-3.5 pb-1">
              <Meta ask={ask} ago={false} />
              <h1 className="mt-1 text-[15px] leading-[1.3] font-medium">{ask.question}</h1>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {!typing && ask.note && <p className="px-3.5 text-[13px] text-dim">{ask.note}</p>}
            {!typing && (
              <div className="px-3.5 pt-2 empty:hidden">
                <PluginPanels slot="ask.below" ask={ask} />
              </div>
            )}
          </div>
          <div ref={panel} className="shrink-0">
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
        <TopCount
          n={along.waiting}
          words="waiting"
          more={along.waiting > 0 ? along.waitingTime : undefined}
        />
      </DeckTop>
      <DeckStage
        stage={stage}
        bare={typing}
        limit={{ width: room.width, height: stageRoom }}
        onDuration={onDuration}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Question ask={ask} oneLine={typing} />
        {!typing && (
          <div className="flex flex-col gap-3 px-4 pb-3 empty:hidden">
            <PluginPanels slot="ask.below" ask={ask} />
            <PluginPanels slot="queue.side" />
          </div>
        )}
      </div>
      <div ref={panel} className="shrink-0">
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
  typing: boolean;
  onTyping: (typing: boolean) => void;
  /** The narrow column of a phone on its side. */
  compact: boolean;
}

/** Keeps the field focused while a button under the thumb is pressed. */
const keepFocus = (event: React.PointerEvent | React.MouseEvent) => event.preventDefault();

/**
 * The answers under the thumb (R3): a row per choice, then None of these,
 * Write a line and Not now. While writing, the field sits above the keyboard
 * with the choices beside it, so a line can go with a choice. The field stays
 * in place throughout, so focusing it from a tap opens the keyboard at once.
 */
const DeckAnswers = forwardRef<HTMLInputElement, DeckAnswersProps>(
  function DeckAnswers(props, ref) {
    const { ask, stage, text, busy, typing, compact } = props;
    const choices = ask.choices.length > 0;
    const several = ask.files.length > 1;
    const withText = text.trim() !== "";
    const showField = typing || !choices || withText;
    return (
      <div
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
          className={cn(
            showField
              ? "flex items-center gap-2 rounded-lg border bg-raised pr-1.5 pl-3.5"
              : "sr-only",
            typing ? "min-h-[52px] border-key" : "min-h-12 border-line",
          )}
        >
          {!typing && <PenLine className="size-[18px] shrink-0 text-dim" />}
          <input
            ref={ref}
            value={text}
            onChange={(event) => props.onText(event.target.value)}
            onFocus={() => props.onTyping(true)}
            onBlur={() => props.onTyping(false)}
            disabled={busy}
            maxLength={2000}
            enterKeyHint="send"
            aria-label={choices ? "A line of text, alone or with a choice" : "Your answer"}
            placeholder={choices ? "A line, alone or with a choice" : "Your answer"}
            className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-dim"
          />
          {typing && (
            <button
              type="button"
              onPointerDown={keepFocus}
              onMouseDown={keepFocus}
              onClick={props.onSubmitText}
              disabled={busy || !withText}
              className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg bg-key px-3 text-sm font-semibold text-key-foreground disabled:opacity-50"
            >
              <Send className="size-4" />
              Send
            </button>
          )}
        </label>
        {typing && choices && (
          <div className="flex items-center gap-2">
            <span className="mr-0.5 shrink-0 text-xs text-dim">or with</span>
            {ask.choices.map((_, index) => (
              <button
                key={index}
                type="button"
                onPointerDown={keepFocus}
                onMouseDown={keepFocus}
                onClick={() => props.onChoice(index)}
                disabled={busy}
                className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-raised px-2 text-sm disabled:opacity-50"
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
              compact={compact}
            />
          </div>
        )}
      </div>
    );
  },
);

/** Nothing in front: say so, and where work may still be. */
function DeckEmpty({ screen, desk }: { screen: QueueScreen; desk?: React.ReactNode }) {
  const me = useMe();
  const review = can(me.data?.scopes, "review");
  const watch = can(me.data?.scopes, "watch");
  const push = usePushState();
  const [, navigate] = useLocation();
  const [putBack, setPutBack] = useState(false);
  const { held, snoozed, paused } = screen.counts;
  const asks = useSnoozed(watch && snoozed > 0);
  const next = asks.data?.[0];
  const words = useEmptyWords(screen);
  const [problem, setProblem] = useState<string | null>(null);
  const message = (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-stage px-8 text-center">
      <p className="text-xl font-medium">{words?.title ?? "Nothing waits for you."}</p>
      <p className="text-[15px] leading-[1.45] text-dim">
        {words ? words.body : "New asks appear here as agents send them."}
        {!words && push.data === "on" ? " This device gets a notification when they do." : ""}
      </p>
      {words?.way && (
        <button
          type="button"
          onClick={() =>
            void takeWayOut(words.way!, () => setDeck({ menu: true })).catch((error) =>
              setProblem(describe(error).message),
            )
          }
          className="mt-3 min-h-[52px] rounded-lg border border-line bg-raised px-6 text-base"
        >
          {words.way.label}
        </button>
      )}
      {problem && <p className="text-sm text-danger">{problem}</p>}
    </div>
  );
  const rows = (
    <>
      {putBack && <PutBackList onDone={() => setPutBack(false)} />}
      <EmptyRow
        icon={<Eye />}
        name="Second look"
        hint="held for a reviewer"
        value={held}
        onClick={review ? () => navigate("/review") : undefined}
      />
      <EmptyRow
        icon={<Clock />}
        name="Put back"
        hint={next ? `#${next.id} comes back ${relative(next.snoozedUntil!)}` : "with “not now”"}
        value={snoozed}
        open={putBack}
        onClick={watch && snoozed > 0 ? () => setPutBack((open) => !open) : undefined}
      />
      {paused > 0 && (
        <EmptyRow
          icon={<PauseCircle />}
          name="Paused"
          hint={screen.focus ? `outside the focus on ${screen.focus}` : "in paused projects"}
          value={paused}
          onClick={watch ? () => setDeck({ menu: true }) : undefined}
        />
      )}
    </>
  );
  if (desk !== undefined) {
    // The desk: the words on the stage; the column holds the notices that no
    // longer sit above a take, and where work may still be.
    return (
      <DeskFrame
        take={message}
        column={
          <>
            <ColumnTop right="0 in front" />
            {desk}
            <div className="flex flex-col">
              <PasskeyOffer deck />
              <FirstRun deck />
            </div>
            <div className="mt-auto min-h-0 overflow-y-auto border-b border-line">{rows}</div>
            <KeysFoot context={{ mode: "queue", choices: 0, files: 0 }} />
            <div className="h-3 shrink-0" />
          </>
        }
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DeckTop>
        <span className="ml-auto pr-3.5 font-mono text-xs text-dim">0 in front</span>
      </DeckTop>
      {message}
      <div className="max-h-[60%] shrink-0 overflow-y-auto border-b border-line bg-surface pb-[calc(0.5rem+var(--deck-bottom))]">
        {rows}
      </div>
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
