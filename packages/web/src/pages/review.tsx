// Second look (S2, S4): held asks, each shown as on the queue, released
// (optionally reworded) or returned with a reason, by keyboard too.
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
import { useKeys, useStage, type StageState } from "@/components/stage";
import { useDeck, useSize } from "@/lib/use-layout";
import { client } from "@/lib/client";
import { describe, keys, queryClient } from "@/lib/data";
import { actionFor, choiceKey, choiceName, KEYS } from "@/lib/keys";
import { moveFocus } from "@/lib/queue-view";
import { lanePath } from "@/lib/projects";

export function ReviewPage() {
  const deck = useDeck();
  const held = useQuery({ queryKey: keys.held, queryFn: async () => (await client.held()).asks });
  const [focusId, setFocusId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const asks = held.data ?? [];
  const index = Math.max(
    0,
    asks.findIndex((ask) => ask.id === focusId),
  );
  const current = asks[index];

  const done = async (text: string) => {
    setNotice(text);
    const next = asks[index + 1] ?? asks[index - 1];
    setFocusId(next?.id ?? null);
    await queryClient.invalidateQueries({ queryKey: keys.held });
    void queryClient.invalidateQueries({ queryKey: keys.queue });
  };

  if (held.isPending) return <p className="p-6 text-dim">Loading held asks…</p>;
  if (held.isError) return <p className="p-6">{describe(held.error).message}</p>;

  if (deck) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {notice && (
          <DeckNotice tone="plain" onDismiss={() => setNotice(null)}>
            {notice}
          </DeckNotice>
        )}
        {current ? (
          <HeldAsk
            key={current.id}
            ask={current}
            onDone={done}
            onMove={(by) => setFocusId(moveFocus(asks, index, by))}
            along={{ index, count: asks.length }}
          />
        ) : (
          <>
            <DeckTop>
              <TopCount n={0} words="held" />
            </DeckTop>
            <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-stage px-8 text-center">
              <p className="text-xl font-medium">Nothing is held.</p>
              <p className="text-[15px] leading-[1.45] text-dim">
                Asks from held lanes wait here for a second look.
              </p>
            </div>
          </>
        )}
      </div>
    );
  }

  const said = notice && (
    <DeckNotice tone="plain" onDismiss={() => setNotice(null)}>
      {notice}
    </DeckNotice>
  );
  if (current) {
    return (
      <HeldAsk
        key={current.id}
        ask={current}
        onDone={done}
        onMove={(by) => setFocusId(moveFocus(asks, index, by))}
        along={{ index, count: asks.length }}
        desk={said}
      />
    );
  }
  return (
    <DeskFrame
      take={
        <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-stage px-8 text-center">
          <p className="text-xl font-medium">Nothing is held.</p>
          <p className="text-[15px] leading-[1.45] text-dim">
            Asks from held lanes wait here for a second look.
          </p>
        </div>
      }
      column={
        <>
          <ColumnTop right="0 held">
            <span className="pl-1 text-[15px] font-medium">Second look</span>
          </ColumnTop>
          {said}
        </>
      }
    />
  );
}

type Mode = "idle" | "reword" | "return";

function HeldAsk({
  ask,
  onDone,
  onMove,
  along,
  desk,
}: {
  ask: Ask;
  onDone: (text: string) => Promise<void>;
  onMove: (by: number) => void;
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
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  // On a phone the keyboard opens only for a focus inside the tap, and the
  // field does not exist yet: this one takes the focus until it does.
  const bridge = useRef<HTMLInputElement>(null);

  const run = async (work: () => Promise<unknown>, text: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      await onDone(text);
    } catch (problem) {
      const { message, hint } = describe(problem);
      setError(hint ? `${message} ${hint}` : message);
      setBusy(false);
    }
  };
  const release = () => {
    const reworded =
      question.trim() && question.trim() !== ask.question ? question.trim() : undefined;
    void run(
      () => client.release({ id: ask.id, question: reworded }),
      reworded ? `Released #${ask.id} with a new question.` : `Released #${ask.id} to the queue.`,
    );
  };
  const giveBack = () => {
    if (!reason.trim()) return field.current?.focus();
    void run(
      () => client.return({ id: ask.id, reason: reason.trim() }),
      `Returned #${ask.id} to ${lanePath(ask)}.`,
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
    switch (action.type) {
      case "release":
        return release();
      case "reword":
        stage.closeFull();
        return open("reword");
      case "return":
        stage.closeFull();
        return open("return");
      case "submitText":
        return mode === "return" ? giveBack() : release();
      case "blur":
        field.current?.blur();
        return setMode("idle");
      case "move":
        return onMove(action.by);
    }
  });

  const view = (
    <FullView stage={stage} answers={[{ k: KEYS.release, label: "Release", act: release }]} />
  );

  if (desk === undefined) {
    return (
      <>
        {view}
        <input ref={bridge} aria-hidden tabIndex={-1} className="sr-only" />
        <DeckHeld
          ask={ask}
          stage={stage}
          along={along}
          onMove={onMove}
          mode={mode}
          busy={busy}
          error={error}
          field={field}
          value={mode === "return" ? reason : question}
          onValue={(value) => (mode === "return" ? setReason : setQuestion)(value)}
          onRelease={release}
          onGiveBack={giveBack}
          onOpen={(next) => {
            bridge.current?.focus();
            open(next);
          }}
          onClose={() => setMode("idle")}
        />
      </>
    );
  }

  // The desk: the take on the left; the column holds the ask's facts and
  // Release, Reword and Return as rows (S2, S4).
  const giving = mode === "return";
  return (
    <>
      {view}
      <DeskFrame
        take={<DeskTake stage={stage} />}
        column={
          <>
            <ColumnTop right={`${along.count} held`}>
              <span className="pl-1 text-[15px] font-medium">Second look</span>
              <Along tight index={along.index} count={along.count} onMove={onMove} />
            </ColumnTop>
            {desk}
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ColumnQuestion ask={ask}>
                {ask.choices.length > 0 && (
                  <p className="mt-3 text-[13px] text-dim">
                    Choices:{" "}
                    {ask.choices.map((_, i) => (
                      <span key={i}>
                        {i > 0 && " · "}
                        <span className="font-mono text-foreground">{choiceKey(i)}</span>{" "}
                        <span className="text-foreground">{choiceName(ask, i)}</span>
                      </span>
                    ))}
                  </p>
                )}
              </ColumnQuestion>
            </div>
            <div className="flex shrink-0 flex-col gap-2 px-4 pt-2 pb-3">
              {error && <p className="text-sm text-danger">{error}</p>}
              {mode === "idle" ? (
                <>
                  <DeskRow k={KEYS.release} onClick={release} disabled={busy} next tall>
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
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (giving) giveBack();
                    else release();
                  }}
                >
                  <label className="flex flex-col gap-1 text-xs text-dim">
                    {giving ? `The reason, sent to ${lanePath(ask)}` : "The question, reworded"}
                    <textarea
                      ref={field}
                      value={giving ? reason : question}
                      onChange={(event) => (giving ? setReason : setQuestion)(event.target.value)}
                      maxLength={2000}
                      disabled={busy}
                      placeholder={giving ? "What is wrong, and what to do about it" : ""}
                      className="field-open min-h-[76px] resize-none rounded-lg border px-3 py-2.5 text-[15px] leading-[1.4] text-foreground outline-none placeholder:text-dim placeholder:italic"
                    />
                  </label>
                  <div className="flex items-center gap-3 text-xs text-dim">
                    <button
                      type="submit"
                      disabled={busy || (giving && !reason.trim())}
                      className="flex min-h-11 flex-1 items-center gap-3 rounded-lg border border-line bg-raised px-3 text-left text-[15px] text-foreground hover:border-dim disabled:cursor-progress disabled:border-dashed disabled:opacity-40"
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
                context={{ mode: "review", choices: ask.choices.length, files: ask.files.length }}
              />
            </div>
          </>
        }
      />
    </>
  );
}

// ---------------------------------------------------------------- the deck (phones)

function DeckHeld({
  ask,
  stage,
  along,
  onMove,
  mode,
  busy,
  error,
  field,
  value,
  onValue,
  onRelease,
  onGiveBack,
  onOpen,
  onClose,
}: {
  ask: Ask;
  stage: StageState;
  along: { index: number; count: number };
  onMove: (by: number) => void;
  mode: Mode;
  busy: boolean;
  error: string | null;
  field: React.RefObject<(HTMLInputElement & HTMLTextAreaElement) | null>;
  value: string;
  onValue: (value: string) => void;
  onRelease: () => void;
  onGiveBack: () => void;
  onOpen: (mode: Mode) => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const room = useSize(root);
  const panel = useRef<HTMLDivElement>(null);
  const panelSize = useSize(panel);

  if (mode !== "idle") {
    const giving = mode === "return";
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PlainTop
          title={giving ? `Return to ${lanePath(ask)}` : "Reword, then release"}
          onClose={onClose}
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
              The reason goes back to the lane as a letter, the way an answer does. The person never
              sees this ask.
            </p>
          )}
        </div>
        <Panel>
          {error && <p className="text-sm text-danger">{error}</p>}
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (giving) onGiveBack();
              else onRelease();
            }}
          >
            <textarea
              ref={field}
              value={value}
              onChange={(event) => onValue(event.target.value)}
              maxLength={2000}
              disabled={busy}
              enterKeyHint={giving ? "send" : "done"}
              aria-label={giving ? "Reason" : "Question"}
              placeholder={giving ? "What is wrong, and what to do about it" : ""}
              className="field-open min-h-[76px] resize-none rounded-lg border px-3.5 py-3 text-base leading-[1.4] outline-none placeholder:text-dim placeholder:italic"
            />
            <button
              type="submit"
              disabled={busy || (giving && !value.trim())}
              className={cn(
                "flex min-h-12 items-center justify-center gap-2 rounded-lg border text-[15px] font-semibold disabled:cursor-progress disabled:border-dashed disabled:opacity-40",
                giving
                  ? "border-danger/70 bg-transparent text-danger"
                  : "border-key bg-key text-key-foreground",
              )}
            >
              {giving ? (
                <CornerUpLeft className="size-[17px]" />
              ) : (
                <Check className="size-[17px]" />
              )}
              {giving ? "Return with this reason" : "Release with this question"}
            </button>
          </form>
        </Panel>
      </div>
    );
  }

  const stageRoom = Math.max(0, room.height - 48 - panelSize.height - 104);
  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      <DeckTop>
        <Along title="Second look" index={along.index} count={along.count} onMove={onMove} />
        <TopCount n={along.count} words="held" />
      </DeckTop>
      <DeckStage stage={stage} limit={{ width: room.width, height: stageRoom }} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Question ask={ask} className="pb-2" />
        {ask.choices.length > 0 && (
          <p className="px-4 pb-3 text-[13px] text-dim">
            Choices:{" "}
            {ask.choices.map((_, i) => (
              <span key={i}>
                {i > 0 && " · "}
                <span className="font-mono text-key">{choiceKey(i)}</span> {choiceName(ask, i)}
              </span>
            ))}
          </p>
        )}
      </div>
      <div ref={panel} className="shrink-0">
        <Panel>
          {error && <p className="text-sm text-danger">{error}</p>}
          <button
            type="button"
            onClick={onRelease}
            disabled={busy}
            className="flex min-h-[52px] items-center justify-center gap-2 rounded-lg border border-key bg-key text-base font-semibold text-key-foreground disabled:cursor-progress disabled:border-dashed disabled:opacity-40"
          >
            <Check className="size-[18px]" />
            Release to the queue
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => onOpen("reword")}
              disabled={busy}
              className="flex min-h-[52px] flex-1 items-center justify-center gap-2 rounded-lg border border-line bg-raised text-[15px] disabled:cursor-progress disabled:border-dashed disabled:opacity-40"
            >
              <Pencil className="size-[17px]" />
              Reword
            </button>
            <button
              type="button"
              onClick={() => onOpen("return")}
              disabled={busy}
              className="flex min-h-[52px] flex-1 items-center justify-center gap-2 rounded-lg border border-danger/70 text-[15px] text-danger disabled:cursor-progress disabled:border-dashed disabled:opacity-40"
            >
              <CornerUpLeft className="size-[17px]" />
              Return
            </button>
          </div>
        </Panel>
      </div>
    </div>
  );
}
