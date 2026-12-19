// The hall of fame on an answered ask in the Record: the person puts it in with a line on why,
// changes the why, clears how it was made, or takes it out. Agents read the hall before asking.
import { HALL, type Ask, type HallMark } from "@showby/protocol";
import { cn } from "cn";
import { Trophy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Key } from "@/components/key";
import { useKeys } from "@/components/stage";
import { client } from "@/lib/client";
import { describe, keys, queryClient } from "@/lib/data";

export { useHall } from "@/lib/data";
import { actionFor, KEYS } from "@/lib/keys";
import { lanePath } from "@/lib/projects";

/** "19 Dec", or with the year when it is not this one. */
export function dayOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return date.toLocaleDateString([], { day: "numeric", month: "short", year });
}

async function refresh(id: number) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: keys.ask(id) }),
    queryClient.invalidateQueries({ queryKey: keys.hall }),
  ]);
}

export function HallBox({ ask, mark, deck }: { ask: Ask; mark?: HallMark; deck: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [why, setWhy] = useState(mark?.why ?? "");
  const field = useRef<HTMLTextAreaElement>(null);
  const begin = () => {
    setWhy(mark?.why ?? "");
    setProblem(null);
    setOpen(true);
  };
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  useKeys((event, inText) => {
    if (open || inText || event.repeat) return;
    const action = actionFor(event, { choices: 0, files: 0, inText, mode: "review" });
    if (action?.type !== "hall") return;
    event.preventDefault();
    begin();
  });

  async function act(what: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await what();
      await refresh(ask.id);
      setOpen(false);
    } catch (error) {
      setProblem(describe(error).message);
    } finally {
      setBusy(false);
    }
  }
  const save = () => act(() => client.putInHall({ id: ask.id, why: why.trim() }));
  const maker = lanePath(ask);
  const quiet =
    "flex min-h-11 items-center text-dim underline-offset-[3px] hover:text-foreground hover:underline";

  const editor = open && (
    <div
      data-own-keys=""
      className="mt-2 rounded-md border border-key p-3.5 shadow-[0_0_0_1px_var(--color-key)]"
    >
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={`why-${ask.id}`} className="text-[15px] font-medium">
          Why is it a model?
        </label>
        <span className="text-xs text-dim">may be left empty</span>
      </div>
      <textarea
        id={`why-${ask.id}`}
        ref={field}
        value={why}
        maxLength={HALL.whyMax}
        rows={2}
        onChange={(event) => setWhy(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setOpen(false);
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (!busy) void save();
          }
        }}
        placeholder="What makes it a good ask, in a line"
        className="mt-2.5 field-sizing-content min-h-[4.5rem] w-full resize-none rounded-sm border border-line bg-background px-3 py-2 text-[15px] leading-snug outline-none placeholder:text-dim focus:border-dim"
      />
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1">
        <button
          type="button"
          disabled={busy}
          onClick={() => void save()}
          className="flex min-h-11 items-center gap-2 rounded-sm bg-key px-3 font-medium text-key-foreground disabled:opacity-60 pointer-fine:min-h-9"
        >
          {mark ? "Save" : "Put it in"}
          <Key className="border-key-foreground/40 bg-transparent text-key-foreground">
            {KEYS.submit}
          </Key>
        </button>
        <button type="button" onClick={() => setOpen(false)} className={cn(quiet, "gap-1.5")}>
          <Key>{KEYS.blur}</Key>
          cancel
        </button>
      </div>
      {problem && <p className="mt-2 text-sm text-danger">{problem}</p>}
      {!mark && (
        <p className="mt-2 text-xs leading-relaxed text-dim">
          Only you can put an ask in. Agents read the hall before they ask, and{" "}
          <span className="font-mono">{maker}</span> is told to write how it made this one.
        </p>
      )}
    </div>
  );

  if (!mark) {
    return (
      <section className={deck ? "mt-4" : ""}>
        {!open && (
          <button
            type="button"
            onClick={begin}
            className="flex min-h-11 w-full items-center gap-2.5 rounded-md border border-key px-3.5 text-left text-[15px] hover:bg-raised"
          >
            <Trophy className="size-[18px] shrink-0" />
            <span className="flex-1">Put in the hall of fame</span>
            <Key next>{KEYS.hall}</Key>
          </button>
        )}
        {editor}
      </section>
    );
  }

  return (
    <section className={cn("flex flex-col gap-2", deck && "mt-4")}>
      <h2
        className={cn(
          "flex items-center gap-1.5 text-xs text-dim",
          deck && "font-semibold tracking-[0.08em] uppercase",
        )}
      >
        <Trophy className="size-3.5" />
        In the hall of fame since {dayOf(mark.since)}
      </h2>
      {!open && (
        <p className="border-l-2 border-key pl-3 leading-snug">
          {mark.why ?? <span className="text-dim">No line on why.</span>}
        </p>
      )}
      {editor}
      <div className="text-[13px]">
        <span className="text-dim">How it was made</span>
        {mark.how ? (
          <p className="mt-0.5 whitespace-pre-line">{mark.how}</p>
        ) : (
          <p className="mt-0.5 text-dim">
            Not written yet by <span className="font-mono">{maker}</span>.
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 text-[13px]">
        {!open && (
          <button type="button" onClick={begin} className={cn(quiet, "gap-1.5")}>
            <Key>{KEYS.hall}</Key>
            Change why
          </button>
        )}
        {mark.how && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(() => client.writeHow({ id: ask.id, how: "" }))}
            className={quiet}
          >
            Clear how
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void act(() => client.takeOutOfHall({ id: ask.id }))}
          className={quiet}
        >
          Take out
        </button>
      </div>
      {problem && !open && <p className="text-sm text-danger">{problem}</p>}
    </section>
  );
}
