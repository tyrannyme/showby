import type { Ask } from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { Check, CornerUpLeft, Pencil } from "lucide-react";
import { useRef, useState } from "react";
import {
  Along,
  DeckNotice,
  DeckStage,
  DeckTop,
  Meta,
  Panel,
  BarMenuButton,
  useOwnMenu,
  PlainTop,
  Question,
  Thumb,
  TopCount,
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
import { FullView } from "@/components/full-view";
import { useArriving, useKeys, useStage } from "@/components/stage";
import { hasFullScreen } from "@/components/take";
import { useDeck, useSize } from "@/lib/use-layout";
import { client } from "@/lib/client";
import { describe, keys, queryClient } from "@/lib/data";
import { actionFor, choiceKey, choiceName, KEYS } from "@/lib/keys";
import { moveFocus } from "@/lib/queue-view";
import { lanePath } from "@/lib/projects";
import { lastInput, motionMs, type InputKind } from "@/lib/motion";
import { useDelayed, useLine } from "@/lib/use-motion";
import { Waiting } from "@/components/waiting";

export function ReviewPage() {
  const deck = useDeck();
  const held = useQuery({ queryKey: keys.held, queryFn: async () => (await client.held()).asks });
  const [focusId, setFocusId] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ id: number; text: string } | null>(null);
  const lines = useRef(0);
  const line = useLine(notice);
  // How the last ask was dealt with: after a click or a tap, the next one's words come up in place.
  const [arrival, setArrival] = useState<{ from: number; by: InputKind } | null>(null);
  const asks = held.data ?? [];
  const index = Math.max(
    0,
    asks.findIndex((ask) => ask.id === focusId),
  );
  const current = asks[index];
  // On a phone a held ask's answers carry the menu button, so the floating one covers none.
  useOwnMenu(deck && !!current);

  const done = async (text: string, by: InputKind) => {
    setNotice({ id: ++lines.current, text });
    if (current) setArrival({ from: current.id, by });
    const next = asks[index + 1] ?? asks[index - 1];
    setFocusId(next?.id ?? null);
    await queryClient.invalidateQueries({ queryKey: keys.held });
    void queryClient.invalidateQueries({ queryKey: keys.queue });
  };

  const arrivedBy = current && arrival && arrival.from !== current.id ? arrival.by : undefined;
  const move = (by: number) => {
    setArrival(null);
    setFocusId(moveFocus(asks, index, by));
  };

  if (held.isPending) return <Waiting className="p-6 text-dim">Loading held asks…</Waiting>;
  if (held.isError) return <p className="p-6">{describe(held.error).message}</p>;

  const said = line.line && (
    <DeckNotice
      float={deck}
      tone="plain"
      steady={line.steady}
      sameWords={line.sameWords}
      textKey={line.line.id}
      onDismiss={() => setNotice(null)}
    >
      {line.line.text}
    </DeckNotice>
  );
  const shown = current && (
    <HeldAsk
      key={current.id}
      ask={current}
      onDone={done}
      onMove={move}
      arrivedBy={arrivedBy}
      along={{ index, count: asks.length }}
      desk={deck ? undefined : said}
    />
  );
  const nothing = (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-stage px-8 text-center">
      <p className="text-xl font-medium">Nothing is held.</p>
      <p className="text-[15px] leading-[1.45] text-dim">
        Asks from held lanes wait here for a second look.
      </p>
    </div>
  );

  if (deck) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col">
        {said}
        {shown ?? (
          <>
            <DeckTop>
              <TopCount n={0} words="held" />
            </DeckTop>
            {nothing}
          </>
        )}
      </div>
    );
  }
  return (
    shown ?? (
      <DeskFrame
        take={nothing}
        column={
          <>
            <ColumnTop right="0 held">
              <span className="pl-1 text-[15px] font-medium">Second look</span>
            </ColumnTop>
            {said}
          </>
        }
      />
    )
  );
}

function ChoiceWords({ ask, className, deck }: { ask: Ask; className: string; deck?: boolean }) {
  const key = cn("font-mono", deck ? "text-key" : "text-foreground");
  const name = deck ? undefined : "text-foreground";
  // Descriptions read one under each label, so the choices become a list.
  if (ask.choices.some((c) => c.description)) {
    return (
      <div className={cn("text-[13px] text-dim", className)}>
        Choices:
        <ul className="mt-1 flex flex-col gap-1">
          {ask.choices.map((choice, i) => (
            <li key={i} className="flex gap-2">
              <span className={key}>{choiceKey(i)}</span>
              <span>
                <span className={name}>{choiceName(ask, i)}</span>
                {choice.description && <span className="block">{choice.description}</span>}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <p className={cn("text-[13px] text-dim", className)}>
      Choices:{" "}
      {ask.choices.map((_, i) => (
        <span key={i}>
          {i > 0 && " · "}
          <span className={cn("font-mono", deck ? "text-key" : "text-foreground")}>
            {choiceKey(i)}
          </span>{" "}
          {deck ? (
            choiceName(ask, i)
          ) : (
            <span className="text-foreground">{choiceName(ask, i)}</span>
          )}
        </span>
      ))}
    </p>
  );
}

type Mode = "idle" | "reword" | "return";

function HeldAsk({
  ask,
  onDone,
  onMove,
  along,
  desk,
  arrivedBy,
}: {
  ask: Ask;
  onDone: (text: string, by: InputKind) => Promise<void>;
  onMove: (by: number) => void;
  arrivedBy?: InputKind;
  /** Where this ask stands among the held ones. */
  along: { index: number; count: number };
  /** Given on the desk: what to show under the column's top. */
  desk?: React.ReactNode;
}) {
  const stage = useStage(ask);
  const [mode, setMode] = useState<Mode>("idle");
  const [question, setQuestion] = useState(ask.question);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [pressed, setPressed] = useState<"release" | "return" | null>(null);
  const waiting = useDelayed(busy);
  const arriving = useArriving(!!arrivedBy && arrivedBy !== "keyboard", motionMs("fast"));
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  // On a phone the keyboard opens only for a focus inside the tap, and the
  // field does not exist yet: this one takes the focus until it does.
  const bridge = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const room = useSize(root);
  const panel = useRef<HTMLDivElement>(null);
  const panelSize = useSize(panel);

  const run = async (work: () => Promise<unknown>, text: string, which: "release" | "return") => {
    if (busy) return;
    const by = lastInput();
    setBusy(true);
    setPressed(which);
    setError(null);
    try {
      await work();
      await onDone(text, by);
    } catch (problem) {
      const { message, hint } = describe(problem);
      setError(hint ? `${message} ${hint}` : message);
      setBusy(false);
      setPressed(null);
    }
  };
  const release = () => {
    const reworded =
      question.trim() && question.trim() !== ask.question ? question.trim() : undefined;
    void run(
      () => client.release({ id: ask.id, question: reworded }),
      reworded ? `Released #${ask.id} with a new question.` : `Released #${ask.id} to the queue.`,
      "release",
    );
  };
  const giveBack = () => {
    if (!reason.trim()) return field.current?.focus();
    void run(
      () => client.return({ id: ask.id, reason: reason.trim() }),
      `Returned #${ask.id} to ${lanePath(ask)}.`,
      "return",
    );
  };
  const open = (next: Mode) => {
    setMode(next);
    setTimeout(() => field.current?.focus(), 0);
  };

  useKeys((event, inText) => {
    const action = actionFor(event, {
      choices: 0,
      files: ask.files.length,
      inText,
      mode: "review",
    });
    if (!action) return;
    if (inText && event.target !== field.current) return;
    event.preventDefault();
    if (stage.handle(action)) return;
    const { type } = action;
    if (type === "release") release();
    else if (type === "reword" || type === "return") {
      stage.closeFull();
      open(type);
    } else if (type === "submitText") (mode === "return" ? giveBack : release)();
    else if (type === "blur") {
      field.current?.blur();
      setMode("idle");
    } else if (type === "move") onMove(action.by);
  });

  const view = (
    <FullView stage={stage} answers={[{ k: KEYS.release, label: "Release", act: release }]} />
  );

  const giving = mode === "return";
  const problem = error && <p className="error-in text-sm text-danger">{error}</p>;
  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (giving) giveBack();
    else release();
  };
  const fieldProps = {
    ref: field,
    value: giving ? reason : question,
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
      (giving ? setReason : setQuestion)(event.target.value),
    maxLength: 2000,
    disabled: busy,
    placeholder: giving ? "What is wrong, and what to do about it" : "",
  };
  if (desk === undefined) {
    // On a phone the keyboard opens only for a focus inside the tap.
    const openHere = (next: Mode) => {
      bridge.current?.focus();
      open(next);
    };
    return (
      <>
        {view}
        <input ref={bridge} aria-hidden tabIndex={-1} className="sr-only" />
        {mode !== "idle" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <PlainTop
              title={giving ? `Return to ${lanePath(ask)}` : "Reword, then release"}
              onClose={() => setMode("idle")}
              right={`#${ask.id}`}
            />
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              <div className="flex items-center gap-3 px-4 py-3.5">
                <Thumb ask={ask} index={0} className="h-[63px] w-28" />
                <div className="min-w-0">
                  <Meta ask={ask} />
                  {giving ? (
                    <div className="mt-[3px] text-[15px] leading-snug">{ask.question}</div>
                  ) : (
                    <div className="mt-1 text-[13px] text-dim">Was: {ask.question}</div>
                  )}
                </div>
              </div>
              {giving && (
                <p className="px-4 text-[13px] leading-[1.45] text-dim">
                  The reason goes back to the lane as a letter, the way an answer does. The person
                  never sees this ask.
                </p>
              )}
            </div>
            <Panel>
              {problem}
              <form className="flex flex-col gap-2" onSubmit={onSubmit}>
                <textarea
                  {...fieldProps}
                  enterKeyHint={giving ? "send" : "done"}
                  aria-label={giving ? "Reason" : "Question"}
                  className="field-open min-h-[76px] resize-none rounded-lg border px-3.5 py-3 text-base leading-[1.4] outline-none placeholder:text-dim placeholder:italic"
                />
                <button
                  type="submit"
                  disabled={busy || (giving && !reason.trim())}
                  className={cn(
                    "press flex min-h-12 items-center justify-center gap-2 rounded-lg border text-[15px] font-semibold disabled:cursor-progress [&_svg]:size-[17px]",
                    !busy && "disabled:border-dashed disabled:opacity-40",
                    giving
                      ? "border-danger/70 bg-transparent text-danger"
                      : "border-key bg-key text-key-foreground",
                  )}
                >
                  {giving ? <CornerUpLeft /> : <Check />}
                  {giving ? "Return with this reason" : "Release with this question"}
                </button>
              </form>
            </Panel>
          </div>
        ) : (
          <div
            ref={root}
            className="flex min-h-0 flex-1 flex-col"
            data-arrive={arriving ? "" : undefined}
          >
            <DeckTop>
              <Along title="Second look" index={along.index} count={along.count} onMove={onMove} />
              <TopCount n={along.count} words="held" />
            </DeckTop>
            <DeckStage
              stage={stage}
              limit={{
                width: room.width,
                height: Math.max(0, room.height - 48 - panelSize.height - 104),
              }}
            />
            <div className="arrive min-h-0 flex-1 overflow-y-auto">
              <Question ask={ask} className="pb-2" />
              {ask.choices.length > 0 && <ChoiceWords ask={ask} className="px-4 pb-3" deck />}
            </div>
            <div ref={panel} className="arrive shrink-0" data-waiting={waiting ? "" : undefined}>
              <Panel>
                {problem}
                <button
                  type="button"
                  onClick={release}
                  disabled={busy}
                  data-pressed={pressed === "release" ? "" : undefined}
                  className="answer press flex min-h-[52px] items-center justify-center gap-2 rounded-lg border border-key bg-key text-base font-semibold text-key-foreground disabled:cursor-progress data-pressed:border-key data-pressed:bg-key"
                >
                  <Check className="size-[18px]" />
                  Release to the queue
                </button>
                <div className="flex gap-2">
                  {(["reword", "return"] as const).map((next) => (
                    <button
                      key={next}
                      type="button"
                      onClick={() => openHere(next)}
                      disabled={busy}
                      className={cn(
                        "answer press flex min-h-[52px] flex-1 items-center justify-center gap-2 rounded-lg border text-[15px] disabled:cursor-progress [&_svg]:size-[17px]",
                        next === "reword"
                          ? "border-line bg-raised"
                          : "border-danger/70 text-danger",
                      )}
                    >
                      {next === "reword" ? <Pencil /> : <CornerUpLeft />}
                      {next === "reword" ? "Reword" : "Return"}
                    </button>
                  ))}
                  <BarMenuButton />
                </div>
              </Panel>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {view}
      <div className="flex min-h-0 flex-1 flex-col" data-arrive={arriving ? "" : undefined}>
        <DeskFrame
          take={<DeskTake stage={stage} />}
          column={
            <>
              <ColumnTop right={`${along.count} held`}>
                <span className="pl-1 text-[15px] font-medium">Second look</span>
                <Along tight index={along.index} count={along.count} onMove={onMove} />
              </ColumnTop>
              {desk}
              <div className="arrive min-h-0 flex-1 overflow-y-auto">
                <ColumnQuestion ask={ask} id>
                  {ask.choices.length > 0 && <ChoiceWords ask={ask} className="mt-3" />}
                </ColumnQuestion>
              </div>
              <div
                data-waiting={waiting ? "" : undefined}
                className="arrive flex shrink-0 flex-col gap-2 px-4 pt-2 pb-3"
              >
                {problem}
                {mode === "idle" ? (
                  <>
                    <DeskRow
                      k={KEYS.release}
                      onClick={release}
                      disabled={busy}
                      pressed={pressed === "release"}
                      next
                      tall
                    >
                      Release to the queue
                    </DeskRow>
                    <DeskRow k={KEYS.reword} onClick={() => open("reword")} disabled={busy}>
                      Reword, then release
                    </DeskRow>
                    <DeskRow k={KEYS.return} onClick={() => open("return")} disabled={busy}>
                      Return with a reason
                    </DeskRow>
                  </>
                ) : (
                  <form className="flex flex-col gap-2" onSubmit={onSubmit}>
                    <label className="flex flex-col gap-1 text-xs text-dim">
                      {giving ? `The reason, sent to ${lanePath(ask)}` : "The question, reworded"}
                      <textarea
                        {...fieldProps}
                        className="field-open min-h-[76px] resize-none rounded-lg border px-3 py-2.5 text-[15px] leading-[1.4] text-foreground outline-none placeholder:text-dim placeholder:italic"
                      />
                    </label>
                    <div className="flex items-center gap-3 text-xs text-dim">
                      <button
                        type="submit"
                        disabled={busy || (giving && !reason.trim())}
                        data-pressed={pressed ? "" : undefined}
                        className={cn(
                          "answer press flex min-h-11 flex-1 items-center gap-3 rounded-lg border border-line bg-raised px-3 text-left text-[15px] text-foreground hover:border-dim disabled:cursor-progress",
                          !busy && "disabled:border-dashed disabled:opacity-40",
                        )}
                      >
                        <Key next className="h-6 min-w-6 text-xs">
                          {KEYS.submit}
                        </Key>
                        {giving ? "Return" : "Release"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setMode("idle")}
                        className="flex min-h-11 items-center gap-2 px-2 hover:text-foreground"
                      >
                        <Key>{KEYS.blur}</Key>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
                <KeysFoot
                  context={{
                    mode: "review",
                    choices: ask.choices.length,
                    files: ask.files.length,
                    fullScreen: hasFullScreen(ask),
                  }}
                />
              </div>
            </>
          }
        />
      </div>
    </>
  );
}
