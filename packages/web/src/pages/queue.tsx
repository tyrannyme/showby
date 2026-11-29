// The queue (R1–R4, R7, Q4): the first ask in the window at full size, the
// rest of the window as a thin strip, and every answer by keyboard.
import { ShowbyError, type Ask, type VerdictInput } from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useRef, useState } from "react";
import { AnswerBar } from "@/components/answer-bar";
import { Key } from "@/components/key";
import { FirstRun } from "@/components/this-device";
import { AskHeader, Stage, useKeys, useStage } from "@/components/stage";
import { PluginControls, PluginPanels } from "@/plugins";
import { client, onEvent } from "@/lib/client";
import { describe, keys, queryClient } from "@/lib/data";
import { clock, relative } from "@/lib/format";
import { actionFor, choiceKey, choiceName, KEYS } from "@/lib/keys";
import { moveFocus, shapeQueue, shouldReportDuration, type QueueScreen } from "@/lib/queue-view";

type Notice = { tone: "plain" | "warn"; text: string };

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
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue() });
  const [focusId, setFocusId] = useState<number | null>(null);
  const [lastIndex, setLastIndex] = useState(0);
  const [outside, setOutside] = useState<Ask | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [showSnoozed, setShowSnoozed] = useState(false);
  const drafts = useRef(new Map<number, string>());

  const screen: QueueScreen | null = queue.data
    ? shapeQueue(queue.data, focusId, lastIndex, outside)
    : null;
  const current = screen?.current ?? null;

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
      await client.answer({ id: ask.id, verdict });
      drafts.current.delete(ask.id);
      setLastIndex(Math.max(0, screen?.index ?? 0));
      if (outside?.id === ask.id) {
        setOutside(null);
        setFocusId(null);
      }
      setNotice({
        tone: "plain",
        text:
          verdict.kind === "not_now"
            ? `Put #${ask.id} back for now.`
            : `Answered #${ask.id}: ${verdictWords(ask, verdict)}.`,
      });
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

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 gap-4">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <FirstRun />
          {notice && (
            <p
              role="status"
              className={cn(
                "flex items-center gap-2 border-b px-4 py-1.5 text-xs md:px-6",
                notice.tone === "warn"
                  ? "border-danger/40 text-foreground"
                  : "border-line text-dim",
              )}
            >
              {notice.tone === "warn" && (
                <span className="size-1.5 shrink-0 rounded-full bg-danger" />
              )}
              {notice.text}
              <button
                type="button"
                className="ml-auto text-dim hover:text-foreground"
                onClick={() => setNotice(null)}
              >
                Dismiss
              </button>
            </p>
          )}
          {current ? (
            <AskScreen
              key={current.id}
              ask={current}
              draft={drafts.current.get(current.id) ?? ""}
              onDraft={(text) => drafts.current.set(current.id, text)}
              onAnswer={(verdict) => answer(current, verdict)}
              onMove={move}
            />
          ) : (
            <Empty screen={screen!} />
          )}
        </div>
        <PluginPanels slot="queue.side" />
      </div>
      {showSnoozed && screen!.counts.snoozed > 0 && (
        <Snoozed
          onBack={async (ask) => {
            try {
              await client.unsnooze({ id: ask.id });
              setNotice({ tone: "plain", text: `Brought #${ask.id} back.` });
              setOutside(null);
              setFocusId(ask.id);
            } catch (error) {
              const { message, hint } = describe(error);
              setNotice({ tone: "warn", text: hint ? `${message} ${hint}` : message });
            } finally {
              await queryClient.invalidateQueries({ queryKey: keys.queue });
            }
          }}
        />
      )}
      <Strip
        screen={screen!}
        showSnoozed={showSnoozed}
        onSnoozed={() => setShowSnoozed((open) => !open)}
        onPick={(id, index) => {
          setOutside(null);
          setFocusId(id);
          setLastIndex(index);
        }}
      />
    </div>
  );
}

function Empty({ screen }: { screen: QueueScreen }) {
  const { counts } = screen;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
      <p className="text-lg">Nothing waits for you.</p>
      <p className="text-dim">
        {counts.snoozed > 0
          ? `${counts.snoozed} put back with “not now” will return on their own. Open “snoozed” below to bring one back now.`
          : "New asks appear here as agents send them."}
      </p>
    </div>
  );
}

function AskScreen({
  ask,
  draft,
  onDraft,
  onAnswer,
  onMove,
}: {
  ask: Ask;
  draft: string;
  onDraft: (text: string) => void;
  onAnswer: (verdict: VerdictInput) => Promise<void>;
  onMove: (by: number) => void;
}) {
  const stage = useStage(ask);
  const [text, setText] = useState(draft);
  const [typing, setTyping] = useState(false);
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

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pt-3 pb-3 md:px-6">
      <AskHeader ask={ask} />
      <Stage
        stage={stage}
        className="min-h-0 flex-1"
        onDuration={(index, seconds) => {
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
        }}
        controls={<PluginControls ask={ask} playback={stage.transport} onAnswer={submit} />}
      />
      <AnswerBar
        ref={input}
        ask={ask}
        text={text}
        onText={(value) => {
          setText(value);
          onDraft(value);
        }}
        onChoice={choose}
        onNone={none}
        onNotNow={notNow}
        onSubmitText={sendText}
        busy={busy}
        typing={typing}
        onTyping={setTyping}
      />
      <PluginPanels slot="ask.below" ask={ask} />
    </div>
  );
}

/** The asks put back with "not now", each with a way to bring it back now. */
function Snoozed({ onBack }: { onBack: (ask: Ask) => Promise<void> }) {
  const asks = useQuery({
    queryKey: [...keys.asks, "snoozed"],
    queryFn: async () => {
      const open = (await client.listAsks({ state: "open", limit: 200 })).asks;
      const now = new Date().toISOString();
      return open.filter((ask) => ask.snoozedUntil !== undefined && ask.snoozedUntil > now);
    },
  });
  const [busy, setBusy] = useState<number | null>(null);
  return (
    <ul className="flex max-h-48 flex-col overflow-y-auto border-t border-line bg-surface px-4 py-1 text-xs md:px-6">
      {asks.isPending && <li className="py-1.5 text-dim">Reading the asks put back…</li>}
      {asks.isError && <li className="py-1.5 text-dim">{describe(asks.error).message}</li>}
      {asks.data?.map((ask) => (
        <li key={ask.id} className="flex min-h-9 items-center gap-3">
          <span className="font-mono text-foreground tabular">#{ask.id}</span>
          <span className="min-w-0 flex-1 truncate">{ask.question}</span>
          <span className="hidden font-mono text-dim sm:inline">{ask.lane}</span>
          <span className="shrink-0 text-dim">back {relative(ask.snoozedUntil!)}</span>
          <button
            type="button"
            disabled={busy !== null}
            className="h-8 shrink-0 rounded-sm border border-line bg-raised px-2 hover:border-dim disabled:opacity-50"
            onClick={async () => {
              setBusy(ask.id);
              await onBack(ask).finally(() => setBusy(null));
            }}
          >
            Bring back now
          </button>
        </li>
      ))}
    </ul>
  );
}

function Strip({
  screen,
  showSnoozed,
  onSnoozed,
  onPick,
}: {
  screen: QueueScreen;
  showSnoozed: boolean;
  onSnoozed: () => void;
  onPick: (id: number, index: number) => void;
}) {
  const { strip, counts, index } = screen;
  return (
    <footer className="flex flex-col gap-x-4 gap-y-1 border-t border-line bg-surface px-4 py-1.5 text-xs md:flex-row md:items-center md:px-6">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {strip.length > 1 && <Key>{KEYS.previous}</Key>}
        {strip.map((ask, i) => (
          <button
            key={ask.id}
            type="button"
            onClick={() => onPick(ask.id, i)}
            title={ask.question}
            className={cn(
              "flex h-8 max-w-56 shrink-0 items-center gap-2 border-t-2 px-2",
              i === index
                ? "border-foreground text-foreground"
                : "border-transparent text-dim hover:text-foreground",
            )}
          >
            <span className="font-mono tabular">#{ask.id}</span>
            <span className="truncate">{ask.question}</span>
            <span className="font-mono tabular">{clock(ask.price)}</span>
          </button>
        ))}
        {strip.length > 1 && <Key>{KEYS.next}</Key>}
      </div>
      <dl className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-dim">
        <div className="flex gap-1.5">
          <dt>waiting</dt>
          <dd className="font-mono text-foreground tabular">{counts.waiting}</dd>
          <dd>{counts.waiting > 0 ? `· ${counts.waitingTime}` : ""}</dd>
        </div>
        <div className="flex gap-1.5">
          <dt>
            {counts.snoozed > 0 ? (
              <button
                type="button"
                aria-expanded={showSnoozed}
                onClick={onSnoozed}
                className="underline decoration-line underline-offset-2 hover:text-foreground"
              >
                snoozed
              </button>
            ) : (
              "snoozed"
            )}
          </dt>
          <dd className="font-mono text-foreground tabular">{counts.snoozed}</dd>
        </div>
        <div className="flex gap-1.5">
          <dt>held</dt>
          <dd className="font-mono text-foreground tabular">{counts.held}</dd>
        </div>
      </dl>
    </footer>
  );
}
