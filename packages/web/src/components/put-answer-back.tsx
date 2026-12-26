// The button that puts an answered ask back in the queue: on the queue's top line and on Quick for
// the last answer given here, and on an answered ask's own page. One press, nothing to confirm.
import type { AskDetail, Verdict } from "@showby/protocol";
import { cn } from "cn";
import { Undo2 } from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { describe } from "@/lib/data";
import { KEYS } from "@/lib/keys";
import { takeBack } from "@/lib/take-back";
import { Key } from "./key";

export interface PutLastBack {
  id: number;
  act: () => void;
}

/** "↶ #12": the ask answered last, one press away from being in front again. */
export function PutLastBackButton({ last, desk }: { last?: PutLastBack; desk?: boolean }) {
  if (!last) return null;
  const label = `Put #${last.id} back in the queue`;
  return (
    <button
      type="button"
      aria-label={label}
      title={desk ? `${label} (${KEYS.undo})` : label}
      onClick={last.act}
      className={cn(
        "press flex shrink-0 items-center rounded-md font-mono text-dim tabular hover:text-foreground",
        desk ? "ml-auto h-8 gap-1.5 px-2 text-xs hover:bg-raised" : "h-11 gap-1 px-1.5 text-[13px]",
      )}
    >
      <Undo2 aria-hidden className={desk ? "size-4" : "size-[18px]"} />#{last.id}
      {desk && <Key>{KEYS.undo}</Key>}
    </button>
  );
}

/** The same on the empty queue, where there is room for the words. */
export function PutLastBackRow({ last }: { last?: PutLastBack }) {
  if (!last) return null;
  return (
    <button
      type="button"
      onClick={last.act}
      className="flex min-h-14 w-full items-center gap-3.5 border-t border-line px-4 text-left hover:bg-raised/60"
    >
      <Undo2 aria-hidden className="size-5 text-dim" />
      <span className="flex-1 text-base leading-tight">
        Put #{last.id} back
        <br />
        <span className="text-[13px] text-dim">if you answered it by accident</span>
      </span>
    </button>
  );
}

/** On an answered ask's own page. One with a newer version stays answered, and says which. */
export function PutAnswerBack({ detail }: { detail: AskDetail }) {
  const { ask, newer } = detail;
  const [, navigate] = useLocation();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  if (ask.state !== "answered" || ask.kind === "fyi" || !ask.verdict) return null;
  if (newer !== undefined)
    return (
      <p className="mt-2 text-[13px] text-dim">
        It has a newer version, so it can't go back in the queue:{" "}
        <Link href={`/record/${newer}`} className="font-mono text-foreground underline">
          #{newer}
        </Link>
      </p>
    );
  const verdict = ask.verdict.id;
  const press = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const { href } = await takeBack(ask.id, verdict);
      navigate(href ?? "/");
    } catch (error) {
      const { message, hint } = describe(error);
      setProblem(hint ? `${message} ${hint}` : message);
      setBusy(false);
    }
  };
  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => void press()}
        disabled={busy}
        className="answer press flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-line bg-raised px-3 text-[15px] hover:border-dim disabled:cursor-progress pointer-coarse:min-h-[52px]"
      >
        <Undo2 aria-hidden className="size-4" />
        Put back in the queue
      </button>
      {problem && <p className="mt-2 text-[13px] text-danger">{problem}</p>}
    </div>
  );
}

/** Over the answers of an ask put back: what was answered before, which is filled in below. */
export function TakenBackLine({ words, className }: { words: string; className?: string }) {
  return (
    <p className={cn("flex items-start gap-2 text-[13px] text-dim", className)}>
      <Undo2 aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">You took back: {words}</span>
    </p>
  );
}

export const textOf = (verdict: Verdict | undefined) =>
  verdict && "text" in verdict.answer ? verdict.answer.text : undefined;
