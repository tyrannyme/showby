// Second look (S2, S4): held asks, each shown as on the queue, released
// (optionally reworded) or returned with a reason, by keyboard too.
import type { Ask } from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useRef, useState } from "react";
import { Key } from "@/components/key";
import { AskHeader, Stage, useKeys, useStage } from "@/components/stage";
import { client } from "@/lib/client";
import { describe, keys, queryClient } from "@/lib/data";
import { clock, relative } from "@/lib/format";
import { actionFor, choiceName, KEYS } from "@/lib/keys";
import { moveFocus } from "@/lib/queue-view";

export function ReviewPage() {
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

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav
        aria-label="Held asks"
        className="flex shrink-0 gap-px overflow-x-auto border-b border-line bg-surface md:w-64 md:flex-col md:overflow-y-auto md:border-r md:border-b-0"
      >
        <div className="hidden items-center gap-2 px-3 py-2 text-xs text-dim md:flex">
          <span className="font-mono text-foreground tabular">{asks.length}</span> held
          <span className="ml-auto flex gap-1">
            <Key>{KEYS.previous}</Key>
            <Key>{KEYS.next}</Key>
          </span>
        </div>
        {asks.map((ask) => (
          <button
            key={ask.id}
            type="button"
            onClick={() => setFocusId(ask.id)}
            className={cn(
              "flex min-w-48 flex-col gap-0.5 border-l-2 px-3 py-2 text-left md:min-w-0",
              ask.id === current?.id
                ? "border-foreground bg-raised"
                : "border-transparent hover:bg-raised/60",
            )}
          >
            <span className="flex gap-2 font-mono text-xs text-dim tabular">
              <span className="text-foreground">#{ask.id}</span>
              <span className="truncate">{ask.lane}</span>
              <span className="ml-auto">{clock(ask.price)}</span>
            </span>
            <span className="truncate">{ask.question}</span>
            <span className="text-xs text-dim">{relative(ask.createdAt)}</span>
          </button>
        ))}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {notice && (
          <p role="status" className="border-b border-line px-4 py-1.5 text-xs text-dim md:px-6">
            {notice}
          </p>
        )}
        {current ? (
          <HeldAsk
            key={current.id}
            ask={current}
            onDone={done}
            onMove={(by) => setFocusId(moveFocus(asks, index, by))}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center p-8 text-center">
            <div>
              <p className="text-lg">Nothing is held.</p>
              <p className="text-dim">Asks from held lanes wait here for a second look.</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

type Mode = "idle" | "reword" | "return";

function HeldAsk({
  ask,
  onDone,
  onMove,
}: {
  ask: Ask;
  onDone: (text: string) => Promise<void>;
  onMove: (by: number) => void;
}) {
  const stage = useStage(ask);
  const [mode, setMode] = useState<Mode>("idle");
  const [question, setQuestion] = useState(ask.question);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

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
      `Returned #${ask.id} to ${ask.lane}.`,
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
        return open("reword");
      case "return":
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

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pt-3 pb-3 md:px-6">
      <AskHeader ask={ask} />
      {ask.choices.length > 0 && (
        <p className="text-xs text-dim">
          Choices:{" "}
          {ask.choices.map((_, i) => (
            <span key={i} className="mr-3 text-foreground">
              <span className="font-mono text-dim">{String.fromCharCode(65 + i)}</span>{" "}
              {choiceName(ask, i)}
            </span>
          ))}
        </p>
      )}
      <Stage stage={stage} className="min-h-0 flex-1" />
      {error && <p className="text-xs text-danger">{error}</p>}
      <div className="flex flex-col gap-2 md:flex-row md:items-stretch">
        {mode === "idle" ? (
          <>
            <ActionButton k={KEYS.release} onClick={release} disabled={busy} next>
              Release
            </ActionButton>
            <ActionButton k={KEYS.reword} onClick={() => open("reword")} disabled={busy}>
              Reword, then release
            </ActionButton>
            <ActionButton k={KEYS.return} onClick={() => open("return")} disabled={busy}>
              Return with a reason
            </ActionButton>
          </>
        ) : (
          <form
            className="flex min-h-12 flex-1 items-center gap-3 rounded-md border border-key bg-raised px-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (mode === "return") giveBack();
              else release();
            }}
          >
            <span className="shrink-0 text-xs text-dim">
              {mode === "return" ? "Reason" : "Question"}
            </span>
            <input
              ref={field}
              value={mode === "return" ? reason : question}
              onChange={(event) =>
                (mode === "return" ? setReason : setQuestion)(event.target.value)
              }
              maxLength={2000}
              disabled={busy}
              placeholder={mode === "return" ? "What is wrong, and what to do about it" : ""}
              className="h-10 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-dim"
            />
            <span className="flex shrink-0 items-center gap-1.5 text-xs text-dim">
              <Key next>{KEYS.submit}</Key>
              {mode === "return" ? "return" : "release"}
              <Key>{KEYS.blur}</Key>
              cancel
            </span>
            <button type="submit" className="sr-only">
              Send
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

function ActionButton({
  k,
  children,
  onClick,
  disabled,
  next,
}: {
  k: string;
  children: React.ReactNode;
  onClick: () => void;
  disabled: boolean;
  next?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex min-h-12 items-center gap-3 rounded-md border border-line bg-raised px-3 text-[15px] hover:border-dim disabled:opacity-50 md:min-h-11 md:flex-1"
    >
      <Key next={next} className="h-6 min-w-6 text-xs">
        {k}
      </Key>
      {children}
    </button>
  );
}
