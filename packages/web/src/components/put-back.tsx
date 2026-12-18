// "Not now" asks how long: the presets, each with when the ask comes back, or a time of the
// person's own. A sheet from the bottom: under the thumb on a phone, over the answers on the desk.
import { DEFAULT_SETTINGS } from "@showby/protocol";
import { cn } from "cn";
import { ArrowLeft, CalendarClock } from "lucide-react";
import { useRef, useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { can, useMe, useSettings } from "@/lib/data";
import { KEYS } from "@/lib/keys";
import {
  localInput,
  minutesFor,
  putBackChoices,
  resolveCustom,
  returnsWords,
  type CustomInput,
  type Unit,
} from "@/lib/put-back";
import { useChangedBy } from "@/lib/use-motion";
import { Key } from "./key";
import { useColumnWidth } from "./desk";

export type PutBackLayout = "desk" | "deck" | "deck-landscape";

const UNITS: { value: Unit; label: string }[] = [
  { value: "minutes", label: "minutes" },
  { value: "hours", label: "hours" },
  { value: "days", label: "days" },
];

/** Above the on-screen keyboard, which covers the bottom of the layout viewport. */
const ABOVE_KEYBOARD = {
  bottom: "max(0px, calc(100dvh - var(--vv-top, 0px) - var(--vv-height, 100dvh)))",
};
/** Sideways, on the side of the answers. */
const SIDEWAYS = { width: "min(560px, 100%)", left: "auto" };

/** Keys inside the sheet, drawn beside what they do. */
export const PUT_BACK_KEYS = { custom: KEYS.text, back: KEYS.blur, submit: KEYS.submit } as const;

export function PutBack({
  open,
  layout,
  onClose,
  onPick,
}: {
  open: boolean;
  layout: PutBackLayout;
  onClose: () => void;
  onPick: (minutes: number) => void;
}) {
  // Opened or closed with a key: at once (docs/architecture.md, "Motion").
  const instant = useChangedBy(open) === "keyboard";
  const watch = can(useMe().data?.scopes, "watch");
  // The setting's time comes first; without the scope to read it, its default.
  const first = useSettings(watch).data?.notNowMinutes ?? DEFAULT_SETTINGS.notNowMinutes;
  const [custom, setCustom] = useState(false);
  const desk = layout === "desk";
  const close = () => {
    setCustom(false);
    onClose();
  };
  return (
    <AnswerSheet
      open={open}
      layout={layout}
      instant={instant}
      onClose={close}
      // Esc in the time of one's own goes back to the list.
      onEscape={custom ? () => setCustom(false) : undefined}
    >
      {custom ? (
        <OwnTime desk={desk} onBack={() => setCustom(false)} onPick={onPick} />
      ) : (
        <Presets
          first={first}
          sideways={layout === "deck-landscape"}
          onCustom={() => setCustom(true)}
          onPick={onPick}
        />
      )}
    </AnswerSheet>
  );
}

/** A sheet from the bottom over the answers: under the thumb on a phone, the column's width on the desk. */
export function AnswerSheet({
  open,
  layout,
  instant,
  onClose,
  onEscape,
  children,
}: {
  open: boolean;
  layout: PutBackLayout;
  instant: boolean;
  onClose: () => void;
  /** Esc does this instead of closing, as going back a step. */
  onEscape?: () => void;
  children: React.ReactNode;
}) {
  const desk = layout === "desk";
  const column = useColumnWidth();
  return (
    <Sheet
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        if (onEscape && details.reason === "escape-key") onEscape();
        else onClose();
      }}
    >
      <SheetContent
        side="bottom"
        showCloseButton={false}
        instant={instant}
        onDragClose={desk ? undefined : onClose}
        data-own-keys=""
        style={
          desk
            ? { width: column, left: "auto" }
            : { ...ABOVE_KEYBOARD, ...(layout === "deck-landscape" && SIDEWAYS) }
        }
        className={cn(
          "max-h-[calc(var(--vv-height,100dvh)-env(safe-area-inset-top)-1rem)] gap-0 overflow-y-auto overscroll-contain border-line bg-surface text-foreground shadow-none",
          desk
            ? "rounded-t-[12px] border-x pb-3"
            : "rounded-t-[12px] pt-2 pr-[env(safe-area-inset-right)] pb-[calc(0.5rem+var(--deck-bottom))] pl-[env(safe-area-inset-left)]",
        )}
      >
        {!desk && (
          <div
            data-sheet-handle=""
            className="-mt-2 flex cursor-grab touch-none justify-center pt-2 pb-1.5 active:cursor-grabbing"
          >
            <span className="h-1 w-9 rounded-full bg-dim/60" />
          </div>
        )}
        {children}
      </SheetContent>
    </Sheet>
  );
}

export function Head({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex min-h-12 shrink-0 items-center gap-2 px-4">
      {children}
      <span className="ml-auto flex items-center gap-1.5 text-xs text-dim">{right}</span>
    </div>
  );
}

const row =
  "answer press flex w-full min-w-0 items-center gap-3 rounded-lg border border-line bg-raised px-3 text-left text-[15px] hover:border-dim focus-visible:border-key focus-visible:outline-none min-h-11 pointer-coarse:min-h-[52px]";

function Presets({
  first,
  sideways,
  onCustom,
  onPick,
}: {
  first: number;
  sideways: boolean;
  onCustom: () => void;
  onPick: (minutes: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  // Read again on each render, so a list left open does not offer a time gone by.
  const [, refresh] = useState(0);
  const now = new Date();
  const choices = putBackChoices(now, first).slice(0, 9);
  const pick = (index: number) => {
    const choice = choices[index];
    const minutes = choice && minutesFor(choice, new Date());
    if (minutes) onPick(minutes);
    else refresh((n) => n + 1);
  };
  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
  return (
    <div
      ref={list}
      onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const digit = /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : -1;
        if (digit >= 0 && digit < choices.length) {
          event.preventDefault();
          pick(digit);
        } else if (event.key === "/") {
          event.preventDefault();
          onCustom();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const all = rows();
          const at = all.indexOf(document.activeElement as HTMLElement);
          const by = event.key === "ArrowDown" ? 1 : -1;
          all[(at + by + all.length) % all.length]?.focus();
        }
      }}
    >
      <Head right={<HeadKey k={KEYS.blur}>cancel</HeadKey>}>
        <SheetTitle className="text-[15px]">Put back until</SheetTitle>
      </Head>
      <SheetDescription className="sr-only">
        Pick when this ask comes back to the queue.
      </SheetDescription>
      <div className={cn("grid gap-2 px-4 pb-2", sideways ? "grid-cols-2" : "grid-cols-1")}>
        {choices.map((choice, index) => (
          <button
            key={choice.id}
            type="button"
            data-row=""
            autoFocus={index === 0}
            onClick={() => pick(index)}
            className={row}
          >
            <Key next className="h-6 min-w-6 text-xs">
              {index + 1}
            </Key>
            <span className="min-w-0 truncate">{choice.label}</span>
            <span className="ml-auto shrink-0 font-mono text-[13px] text-dim tabular">
              {choice.when}
            </span>
          </button>
        ))}
        <button type="button" data-row="" onClick={onCustom} className={row}>
          <Key className="h-6 min-w-6 text-xs">{PUT_BACK_KEYS.custom}</Key>
          <CalendarClock className="-ml-1 size-4 shrink-0 text-dim" />
          <span className="min-w-0 truncate">Pick a time</span>
        </button>
      </div>
    </div>
  );
}

export function HeadKey({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 pointer-coarse:hidden">
      <Key>{k}</Key>
      {children}
    </span>
  );
}

function OwnTime({
  desk,
  onBack,
  onPick,
}: {
  desk: boolean;
  onBack: () => void;
  onPick: (minutes: number) => void;
}) {
  const [opened] = useState(() => new Date());
  const [mode, setMode] = useState<CustomInput["mode"]>("for");
  const [amount, setAmount] = useState("2");
  const [unit, setUnit] = useState<Unit>("hours");
  const [at, setAt] = useState(() => localInput(new Date(opened.getTime() + 60 * 60_000)));
  const [tried, setTried] = useState(false);
  const input: CustomInput = mode === "for" ? { mode, amount, unit } : { mode, at };
  const now = new Date();
  const result = resolveCustom(input, now);
  const field =
    "min-h-11 min-w-0 rounded-lg border border-line bg-raised px-3 text-base text-foreground outline-none focus:border-key pointer-coarse:min-h-[52px]";
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const picked = resolveCustom(input, new Date());
        if ("minutes" in picked) onPick(picked.minutes);
        else setTried(true);
      }}
    >
      <Head right={<HeadKey k={PUT_BACK_KEYS.back}>back</HeadKey>}>
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to the list"
          className="-ml-2 flex size-11 shrink-0 items-center justify-center text-dim hover:text-foreground"
        >
          <ArrowLeft className="size-5" />
        </button>
        <SheetTitle className="text-[15px]">Pick a time</SheetTitle>
      </Head>
      <SheetDescription className="sr-only">
        Put this ask back for a while, or until a day and time.
      </SheetDescription>
      <div className="flex flex-col gap-3 px-4 pb-2">
        <div
          role="radiogroup"
          aria-label="How"
          className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-raised p-1"
        >
          {(
            [
              ["for", "For a while"],
              ["until", "Until a day"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={mode === value}
              onClick={() => {
                setMode(value);
                setTried(false);
              }}
              className={cn(
                "min-h-9 rounded-md text-sm pointer-coarse:min-h-11",
                mode === value
                  ? "bg-surface text-foreground shadow-sm"
                  : "text-dim hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {mode === "for" ? (
          <div className="grid grid-cols-[1fr_1.4fr] gap-2">
            <input
              aria-label="How many"
              autoFocus={desk}
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                setTried(false);
              }}
              className={cn(field, "tabular")}
            />
            <select
              aria-label="Unit"
              value={unit}
              onChange={(event) => setUnit(event.target.value as Unit)}
              className={field}
            >
              {UNITS.map((each) => (
                <option key={each.value} value={each.value}>
                  {each.label}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <input
            aria-label="Day and time"
            autoFocus={desk}
            type="datetime-local"
            min={localInput(now)}
            value={at}
            onChange={(event) => {
              setAt(event.target.value);
              setTried(false);
            }}
            className={cn(field, "w-full tabular")}
          />
        )}
        {tried && "problem" in result && (
          <p role="alert" className="text-[13px] text-danger">
            {result.problem}
          </p>
        )}
        <button
          type="submit"
          className="answer press flex min-h-11 items-center justify-center gap-2 rounded-lg bg-key px-3 text-[15px] font-semibold text-key-foreground pointer-coarse:min-h-[52px]"
        >
          <Key className="border-key-foreground/40 bg-transparent text-key-foreground">
            {PUT_BACK_KEYS.submit}
          </Key>
          {"until" in result ? `Put back until ${returnsWords(result.until, now)}` : "Put back"}
        </button>
      </div>
    </form>
  );
}
