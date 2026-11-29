// The deck: the phone layout (M1). Everything in reach, nothing hidden: the take
// full width on top at its own shape, every answer a big row under the thumb.
// These are its parts; the pages put them together around the same state and
// handlers the desk uses.
import type { Ask, Me } from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Eye,
  FileText,
  ListVideo,
  Maximize2,
  Menu,
  Minimize2,
  Monitor,
  Pause,
  Play,
  Repeat,
  RotateCcwClock,
  Scan,
  Settings,
  Smartphone,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link, useLocation } from "wouter";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { client, mock } from "@/lib/client";
import { can, changeProjects, describe, keys, queryClient } from "@/lib/data";
import { clock, playhead, relative, rough } from "@/lib/format";
import { choiceKey } from "@/lib/keys";
import { stageHeight } from "@/lib/layout";
import type { Transport } from "@/lib/playback";
import { useUpdateReady } from "@/lib/pwa";
import { focusLabel, lanePath } from "@/lib/projects";
import { hasClock } from "@/lib/queue-view";
import { Key } from "./key";
import { FocusWords, ProjectList } from "./projects";
import type { StageState } from "./stage";
import { FileView, fileTitle, useTransportState } from "./take";

// ---------------------------------------------------------------- shared state

interface DeckState {
  /** The menu sheet is open. */
  menu: boolean;
  /** The ask on screen in the queue, for the menu to name. */
  onScreen: number | null;
  /** An ask the queue should show next, as one brought back from the menu. */
  focus: number | null;
  /** The desk's projects list is open. */
  projects: boolean;
}

let deckState: DeckState = { menu: false, onScreen: null, focus: null, projects: false };
const deckListeners = new Set<() => void>();

export function setDeck(next: Partial<DeckState>) {
  deckState = { ...deckState, ...next };
  for (const listener of deckListeners) listener();
}

export function useDeckState(): DeckState {
  return useSyncExternalStore(
    (listener) => {
      deckListeners.add(listener);
      return () => deckListeners.delete(listener);
    },
    () => deckState,
  );
}

// ---------------------------------------------------------------- small parts

export function IconButton({
  label,
  className,
  children,
  ...props
}: React.ComponentProps<"button"> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        "flex size-11 shrink-0 items-center justify-center text-foreground disabled:text-dim/50",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function MenuButton() {
  return (
    <IconButton label="Menu" onClick={() => setDeck({ menu: true })}>
      <Menu className="size-[22px]" />
    </IconButton>
  );
}

/** The top bar: 48 px, the menu first. */
export function DeckTop({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex h-12 shrink-0 items-center px-1", className)}>
      <MenuButton />
      {children}
    </div>
  );
}

/** "‹ 1 of 6 ›": moving along the window, or along the held asks. */
export function Along({
  index,
  count,
  onMove,
  title,
}: {
  index: number;
  count: number;
  onMove: (by: number) => void;
  title?: string;
}) {
  const several = count > 1 || (index < 0 && count > 0);
  return (
    <>
      <IconButton
        label="Previous"
        className="text-dim"
        disabled={!several}
        onClick={() => onMove(-1)}
      >
        <ChevronLeft className="size-[22px]" />
      </IconButton>
      {title && <span className="mr-1 text-[15px] font-medium">{title}</span>}
      <span className="min-w-[52px] text-center font-mono text-[13px] tabular">
        {index >= 0 ? index + 1 : "–"} of {count}
      </span>
      <IconButton label="Next" className="text-dim" disabled={!several} onClick={() => onMove(1)}>
        <ChevronRight className="size-[22px]" />
      </IconButton>
    </>
  );
}

/** A count on the right of the top bar: "4 waiting · about 6 min". */
export function TopCount({ n, words, more }: { n: number; words: string; more?: string }) {
  return (
    <span className="ml-auto truncate pr-3 pl-2 text-xs text-dim">
      <span className="font-mono text-foreground tabular">{n}</span> {words}
      {more ? ` · ${more}` : ""}
    </span>
  );
}

/** A plain top bar for a page: the menu (or a way back), a title, something on the right. */
export function PlainTop({
  title,
  back,
  onClose,
  right,
}: {
  title: React.ReactNode;
  back?: string;
  onClose?: () => void;
  right?: React.ReactNode;
}) {
  return (
    <div className="flex h-12 shrink-0 items-center border-b border-line px-1">
      {onClose ? (
        <IconButton label="Close" onClick={onClose}>
          <X className="size-[22px]" />
        </IconButton>
      ) : back ? (
        <Link
          href={back}
          aria-label="Back"
          className="flex size-11 shrink-0 items-center justify-center"
        >
          <ChevronLeft className="size-[22px]" />
        </Link>
      ) : (
        <MenuButton />
      )}
      <span className="ml-0.5 truncate text-base font-medium">{title}</span>
      {right !== undefined && (
        <span className="ml-auto shrink-0 pr-3.5 pl-2 font-mono text-sm text-dim">{right}</span>
      )}
    </div>
  );
}

/**
 * While a focus is set, a slim line under the top bar says so, with the one
 * tap that shows every project again (J5).
 */
export function FocusBar({ focus, paused }: { focus: string | null; paused: number }) {
  const [problem, setProblem] = useState<string | null>(null);
  if (!focus) return null;
  return (
    <div
      role="status"
      className="flex min-h-11 shrink-0 items-center gap-2.5 border-b border-line bg-surface pr-1 pl-4 text-[13px]"
    >
      <span className="min-w-0 flex-1 truncate py-1.5 text-dim">
        {problem ?? <FocusWords focus={focus} paused={paused} />}
      </span>
      <button
        type="button"
        onClick={() =>
          void changeProjects({ focus: null })
            .then(() => setProblem(null))
            .catch((error) => setProblem(describe(error).message))
        }
        className="min-h-11 shrink-0 px-2.5 text-sm text-foreground"
      >
        Show all projects
      </button>
    </div>
  );
}

/** A slim line at the top saying what just happened, with what can be done about it. */
export function DeckNotice({
  tone,
  children,
  action,
  onAction,
  onDismiss,
}: {
  tone: "plain" | "warn";
  children: React.ReactNode;
  action?: string;
  onAction?: () => void;
  onDismiss?: () => void;
}) {
  return (
    <div
      role="status"
      className={cn(
        "flex min-h-11 shrink-0 items-center gap-2.5 border-b bg-surface pr-1 pl-4 text-[13px]",
        tone === "warn" ? "border-danger/45 text-foreground" : "border-line text-dim",
      )}
    >
      {tone === "warn" ? (
        <span className="size-1.5 shrink-0 rounded-full bg-danger" />
      ) : (
        <CheckMark />
      )}
      <span className="flex-1 py-1.5 leading-snug">{children}</span>
      {action && (
        <button
          type="button"
          onClick={onAction}
          className="min-h-11 shrink-0 px-2.5 text-sm text-foreground"
        >
          {action}
        </button>
      )}
      {onDismiss && !action && (
        <IconButton label="Dismiss" className="text-dim" onClick={onDismiss}>
          <X className="size-4" />
        </IconButton>
      )}
    </div>
  );
}

function CheckMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" stroke="currentColor">
      <path d="M20 6 9 17l-5-5" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The ask's line of facts: id, lane, price, when; and what it replaces. */
export function Meta({ ask, ago = true }: { ask: Ask; ago?: boolean }) {
  return (
    <div className="flex gap-2.5 overflow-hidden font-mono text-xs whitespace-nowrap text-dim">
      <span className="text-foreground tabular">#{ask.id}</span>
      <span className="truncate">{lanePath(ask)}</span>
      <span className="tabular">{clock(ask.price)}</span>
      {ago && <span className="font-sans">{relative(ask.queuedAt)}</span>}
      {ask.replaces !== undefined && <span>replaces #{ask.replaces}</span>}
    </div>
  );
}

/** The question under the take. */
export function Question({
  ask,
  note = true,
  oneLine,
  className,
}: {
  ask: Ask;
  note?: boolean;
  oneLine?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("shrink-0 px-4 pt-2.5 pb-3", className)}>
      <Meta ask={ask} ago={!oneLine} />
      <h1
        className={cn(
          "mt-1 font-medium",
          oneLine ? "truncate text-base leading-[1.3]" : "text-[19px] leading-[1.3] break-words",
        )}
      >
        {ask.question}
      </h1>
      {note && !oneLine && ask.note && (
        <p className="mt-[3px] text-sm leading-[1.4] text-dim">{ask.note}</p>
      )}
    </div>
  );
}

/** The bottom panel that holds the answers, padded clear of the home indicator. */
export function Panel({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-col gap-2 border-t border-line bg-surface px-4 pt-3 pb-[calc(0.5rem+var(--deck-bottom))]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A full-width answer row: the letter in the accent, the name, and what it shows. */
export function ChoiceRow({
  index,
  label,
  onClick,
  disabled,
  onScreen,
  thumb,
  compact,
}: {
  index: number;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  onScreen?: boolean;
  thumb?: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      data-choice={index}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex w-full items-center rounded-lg border border-line bg-raised text-left transition-colors active:border-dim active:bg-line disabled:opacity-50",
        compact ? "min-h-[46px] gap-3 px-3" : "min-h-[52px] gap-3.5 pr-2.5 pl-4",
      )}
    >
      <span
        className={cn(
          "w-3 shrink-0 font-mono font-semibold text-key",
          compact ? "text-sm" : "text-[15px]",
        )}
      >
        {choiceKey(index)}
      </span>
      <span className={cn("min-w-0 flex-1 truncate", compact ? "text-[15px]" : "text-base")}>
        {label}
      </span>
      {onScreen && <span className="shrink-0 text-xs text-dim">on screen</span>}
      {thumb}
    </button>
  );
}

/** One of the three cells under the choices: None of these, Write a line, Not now. */
export function Cell({
  icon,
  label,
  k,
  onClick,
  disabled,
  compact,
}: {
  icon: React.ReactNode;
  label: string;
  /** Its key, shown as a key where there is a keyboard (a narrow desk window). */
  k?: string;
  onClick: () => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "relative flex min-w-0 flex-1 flex-col items-center justify-center gap-[3px] rounded-lg border border-line px-1 transition-colors active:border-dim active:bg-raised disabled:opacity-50 [&_svg]:size-[19px]",
        compact ? "min-h-[52px] text-[11.5px] [&_svg]:size-[17px]" : "min-h-14 text-[12.5px]",
      )}
    >
      {k && <Key className="absolute top-1 right-1">{k}</Key>}
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------- thumbnails

/** A small picture of one file: a frame of a clip, the picture, or an icon. */
export function Thumb({ ask, index, className }: { ask: Ask; index: number; className?: string }) {
  const file = ask.files[index];
  const box = cn(
    "flex shrink-0 items-center justify-center overflow-hidden rounded-[2px] bg-stage text-dim",
    className,
  );
  if (!file) return <span className={box} />;
  const url = client.fileUrl(ask.id, index);
  if (file.kind === "clip") {
    return (
      <span className={box}>
        <video
          src={`${url}#t=0.5`}
          muted
          playsInline
          preload="metadata"
          tabIndex={-1}
          aria-hidden
          className="pointer-events-none size-full object-cover"
        />
      </span>
    );
  }
  if (file.kind === "picture") {
    return (
      <span className={box}>
        <img src={url} alt="" loading="lazy" draggable={false} className="size-full object-cover" />
      </span>
    );
  }
  return (
    <span className={box}>
      {file.kind === "sound" ? <AudioLines className="size-5" /> : <FileText className="size-5" />}
    </span>
  );
}

// ---------------------------------------------------------------- the stage

/** The default shape of a file until its own is known. */
function defaultAspect(kind: string, pageWidth: number): number {
  if (kind === "picture") return 16 / 10;
  if (kind === "page") return pageWidth === PHONE_PAGE ? 390 / 693 : 1280 / 800;
  return 16 / 9;
}

const PHONE_PAGE = 390;
const DESK_PAGE = 1280;
const TRANSPORT = 44;
const INFO = 44;
const TABS = 48;
/** A sound's waveform is this tall, whatever the width. */
const SOUND = 260;

/** Play, the scrubber, the playhead and loop, in one 44 px row. */
export function DeckTransport({ transport }: { transport: Transport }) {
  useTransportState(transport);
  const bar = useRef<HTMLDivElement>(null);
  const { playing, time, duration, loop } = transport;
  const share = duration > 0 ? Math.min(1, time / duration) : 0;
  const scrub = (event: React.PointerEvent) => {
    const rect = bar.current!.getBoundingClientRect();
    transport.seek(((event.clientX - rect.left) / rect.width) * duration);
  };
  return (
    <div className="flex h-11 shrink-0 items-center gap-1.5 bg-stage px-1">
      <IconButton label={playing ? "Pause" : "Play"} onClick={() => transport.toggle()}>
        {playing ? <Pause className="size-[22px]" /> : <Play className="size-[22px]" />}
      </IconButton>
      <div
        ref={bar}
        role="slider"
        aria-label="Playhead"
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={time}
        tabIndex={-1}
        className="relative h-11 min-w-16 flex-1 touch-none"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          scrub(event);
        }}
        onPointerMove={(event) => {
          if (event.buttons) scrub(event);
        }}
      >
        <div className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 bg-line" />
        <div
          className="absolute top-1/2 left-0 h-0.5 -translate-y-1/2 bg-dim"
          style={{ width: `${share * 100}%` }}
        />
        <div
          className="absolute top-1/2 h-4 w-0.5 -translate-y-1/2 bg-key"
          style={{ left: `${share * 100}%` }}
        />
      </div>
      <span className="ml-1.5 shrink-0 font-mono text-xs tabular">
        {playhead(time)}
        <span className="text-dim"> / {playhead(duration)}</span>
      </span>
      <IconButton
        label={loop ? "Looping; play once" : "Playing once; loop"}
        aria-pressed={loop}
        className={loop ? "text-dim" : "text-dim/40"}
        onClick={() => transport.setLoop(!loop)}
      >
        <Repeat className="size-[18px]" />
      </IconButton>
    </div>
  );
}

/**
 * The take at full width and at its own shape, with what plays and inspects it
 * under it: the transport, the file's facts, and a tab per option. Holding a
 * tab shows that option while held; a tap flips to it. Both keep the playhead.
 */
export function DeckStage({
  stage,
  limit,
  sideways,
  bare,
  onDuration,
}: {
  stage: StageState;
  /** The most room the stage may take, everything under the take included. */
  limit: { width: number; height: number };
  /** Laid out on the left of a phone on its side: the width follows the take. */
  sideways?: boolean;
  /** Only the take: no transport, facts or tabs (while writing a line). */
  bare?: boolean;
  onDuration?: (index: number, seconds: number) => void;
}) {
  const { ask, transport } = stage;
  useTransportState(transport);
  const [shapes, setShapes] = useState<Record<number, { width: number; height: number }>>({});
  const [held, setHeld] = useState<number | null>(null);
  const [pageWidth, setPageWidth] = useState(DESK_PAGE);
  const [full, setFull] = useState(false);
  const several = ask.files.length > 1;
  const side = several && stage.layout === "side";
  const shown = held ?? stage.focus;
  const file = ask.files[shown] ?? ask.files[0]!;
  const clocked = ask.files.some((each) => hasClock(each.kind));

  const aspectOf = (index: number) => {
    const each = ask.files[index]!;
    const known = shapes[index];
    if (each.kind === "sound") return Math.max(1, limit.width) / SOUND;
    if (known && (each.kind === "clip" || each.kind === "picture"))
      return known.width / known.height;
    if (each.kind !== "clip" && each.kind !== "picture" && each.kind !== "page") return 16 / 9;
    return defaultAspect(each.kind, pageWidth);
  };

  // The room left for the take once the rows under it are counted.
  const below = bare
    ? 0
    : (clocked ? TRANSPORT : 0) +
      (file.kind === "picture" || file.kind === "page" ? INFO : 0) +
      (several ? TABS : 0);
  const aspect = side
    ? ask.files.reduce((sum, _, index) => sum + aspectOf(index), 0)
    : aspectOf(shown);
  const roomHeight = Math.max(0, limit.height - below);
  let width: number;
  let height: number;
  if (sideways) {
    height = roomHeight;
    width = Math.min(limit.width, Math.round(roomHeight * aspect));
  } else {
    width = limit.width;
    height = file.kind === "sound" && !side ? Math.min(SOUND, roomHeight) : 0;
    if (!height) height = stageHeight(limit.width, aspect, roomHeight);
  }

  // Let go of a held tab if the finger leaves the screen elsewhere.
  useEffect(() => {
    if (held === null) return;
    const release = () => setHeld(null);
    addEventListener("pointerup", release);
    addEventListener("pointercancel", release);
    return () => {
      removeEventListener("pointerup", release);
      removeEventListener("pointercancel", release);
    };
  }, [held]);

  const view = (index: number) => (
    <FileView
      ask={ask}
      index={index}
      transport={transport}
      focused={index === shown}
      actualSize={stage.actualSize.has(index)}
      onDuration={onDuration}
      onShape={(at, w, h) =>
        setShapes((current) =>
          current[at]?.width === w && current[at]?.height === h
            ? current
            : { ...current, [at]: { width: w, height: h } },
        )
      }
      pageWidth={ask.files[index]!.kind === "page" ? pageWidth : undefined}
    />
  );

  const box = (
    <div
      className={cn(
        "relative shrink-0 overflow-hidden bg-stage",
        full && "fixed inset-0 z-50 flex flex-col",
      )}
      style={full ? undefined : { width: sideways ? width : "100%", height }}
    >
      {full && (
        <div className="flex h-12 shrink-0 items-center bg-surface pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] box-content">
          <IconButton label="Leave full screen" onClick={() => setFull(false)}>
            <Minimize2 className="size-5" />
          </IconButton>
          <span className="truncate font-mono text-xs text-dim">{file.name}</span>
        </div>
      )}
      <div
        className={cn(
          "relative",
          full ? "min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]" : "size-full",
          side ? "flex" : "grid",
          file.kind === "sound" && !side && "px-3 py-5",
        )}
      >
        {ask.files.map((_, index) => (
          <div
            key={index}
            className={cn(
              "relative min-h-0 min-w-0",
              side ? "h-full flex-1" : "[grid-area:1/1]",
              !side && index !== shown && "invisible",
            )}
            style={side ? { flexGrow: aspectOf(index) } : undefined}
            onPointerDown={side ? () => stage.setFocus(index) : undefined}
          >
            {view(index)}
            {side && index === stage.focus && several && (
              <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-foreground" />
            )}
          </div>
        ))}
        {held !== null && held !== stage.focus && (
          <span className="pointer-events-none absolute top-2.5 left-3 rounded-[3px] bg-background px-2 py-[3px] font-mono text-xs text-foreground">
            {tabLetter(ask, held)} · {fileTitle(ask, held)} while held
          </span>
        )}
      </div>
    </div>
  );

  return (
    <div
      className={cn("flex shrink-0 flex-col bg-stage", sideways && "h-full justify-center")}
      style={sideways ? { width } : undefined}
    >
      {box}
      {!bare && clocked && <DeckTransport transport={transport} />}
      {!bare && file.kind === "picture" && (
        <div className="flex h-11 shrink-0 items-center gap-2 bg-stage pr-1 pl-4 text-xs text-dim">
          <span className="min-w-0 truncate font-mono">
            {file.name}
            {shapes[shown] ? ` · ${shapes[shown]!.width} × ${shapes[shown]!.height}` : ""}
          </span>
          <button
            type="button"
            aria-pressed={stage.actualSize.has(shown)}
            onClick={() => stage.toggleActualSize(shown)}
            className="ml-auto flex min-h-11 shrink-0 items-center gap-1.5 px-2 text-foreground"
          >
            <Scan className="size-[18px]" />
            {stage.actualSize.has(shown) ? "Fit" : "Actual size"}
          </button>
        </div>
      )}
      {!bare && file.kind === "page" && (
        <div className="flex h-11 shrink-0 items-center gap-1 bg-stage pr-1 pl-4 text-[13px]">
          <span className="min-w-0 truncate font-mono text-xs text-dim">{file.name}</span>
          <span
            role="group"
            aria-label="Page width"
            className="ml-auto flex shrink-0 overflow-hidden rounded-lg border border-line"
          >
            {[
              { value: DESK_PAGE, icon: <Monitor className="size-[15px]" /> },
              { value: PHONE_PAGE, icon: <Smartphone className="size-[15px]" /> },
            ].map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={pageWidth === option.value}
                onClick={() => setPageWidth(option.value)}
                className={cn(
                  "flex h-[34px] items-center gap-1.5 px-3",
                  pageWidth === option.value ? "bg-raised text-foreground" : "text-dim",
                )}
              >
                {option.icon}
                <span className="font-mono text-xs tabular">{option.value}</span>
              </button>
            ))}
          </span>
          <IconButton label="Full screen" onClick={() => setFull(true)}>
            <Maximize2 className="size-[18px]" />
          </IconButton>
        </div>
      )}
      {!bare && several && (
        <OptionTabs
          ask={ask}
          on={stage.focus}
          held={held}
          side={side}
          onFlip={stage.setFocus}
          onHold={setHeld}
          onLayout={stage.toggleLayout}
        />
      )}
    </div>
  );
}

/** The letter a file goes by: its choice's, or its number. */
function tabLetter(ask: Ask, index: number): string {
  const choice = ask.choices.findIndex((each) => each.file === index);
  return choice >= 0 ? choiceKey(choice) : String(index + 1);
}

/** How long a press must last to count as holding a tab. */
const HOLD_MS = 250;

function OptionTabs({
  ask,
  on,
  held,
  side,
  onFlip,
  onHold,
  onLayout,
}: {
  ask: Ask;
  on: number;
  held: number | null;
  side: boolean;
  onFlip: (index: number) => void;
  onHold: (index: number | null) => void;
  onLayout: () => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const holding = useRef(false);
  return (
    <div
      role="tablist"
      aria-label="Options"
      className="flex h-12 shrink-0 border-t border-line/40 bg-stage select-none"
    >
      {ask.files.map((_, index) => (
        <button
          key={index}
          type="button"
          role="tab"
          aria-selected={index === on}
          className={cn(
            "flex min-w-0 flex-1 touch-none items-center justify-center gap-2 border-b-2 px-1 text-[15px] [-webkit-touch-callout:none]",
            index === on ? "border-foreground text-foreground" : "border-transparent text-dim",
            held === index && "bg-raised",
          )}
          onContextMenu={(event) => event.preventDefault()}
          onPointerDown={() => {
            holding.current = false;
            clearTimeout(timer.current);
            timer.current = setTimeout(() => {
              holding.current = true;
              onHold(index);
            }, HOLD_MS);
          }}
          onPointerUp={() => {
            clearTimeout(timer.current);
            if (holding.current) onHold(null);
            else onFlip(index);
            holding.current = false;
          }}
          onPointerCancel={() => {
            clearTimeout(timer.current);
            holding.current = false;
            onHold(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onFlip(index);
            }
          }}
        >
          <span className="font-mono text-[13px]">{tabLetter(ask, index)}</span>
          <span className="truncate">{fileTitle(ask, index)}</span>
        </button>
      ))}
      <IconButton
        label={side ? "Flip in place" : "Side by side"}
        aria-pressed={side}
        className={cn("w-12", side ? "text-foreground" : "text-dim")}
        onClick={onLayout}
      >
        <Columns3 className="size-5" />
      </IconButton>
    </div>
  );
}

// ---------------------------------------------------------------- put back

/** The asks put back with "not now", soonest back first. */
export function useSnoozed(enabled = true) {
  return useQuery({
    queryKey: [...keys.asks, "snoozed"],
    enabled,
    queryFn: async () => {
      const open = (await client.listAsks({ state: "open", limit: 200 })).asks;
      const now = new Date().toISOString();
      return open
        .filter((ask) => ask.snoozedUntil !== undefined && ask.snoozedUntil > now)
        .toSorted((a, b) => a.snoozedUntil!.localeCompare(b.snoozedUntil!));
    },
  });
}

/** Bring a put-back ask in front again, and show it in the queue. */
export async function bringBack(id: number) {
  await client.unsnooze({ id });
  await queryClient.invalidateQueries({ queryKey: keys.queue });
  void queryClient.invalidateQueries({ queryKey: keys.asks });
  setDeck({ focus: id });
}

/** Put-back asks as rows a thumb can reach, each with Bring back. */
export function PutBackList({ onDone }: { onDone?: (id: number) => void }) {
  const asks = useSnoozed();
  const [busy, setBusy] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <ul className="flex flex-col">
      {asks.isPending && <li className="px-5 py-3 text-dim">Reading the asks put back…</li>}
      {asks.isError && <li className="px-5 py-3 text-dim">{describe(asks.error).message}</li>}
      {asks.data?.length === 0 && <li className="px-5 py-3 text-dim">Nothing is put back.</li>}
      {problem && <li className="px-5 py-2 text-sm text-danger">{problem}</li>}
      {asks.data?.map((ask) => (
        <li
          key={ask.id}
          className="flex min-h-14 items-center gap-3 border-t border-line pr-2 pl-5"
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px]">{ask.question}</span>
            <span className="text-xs text-dim">
              <span className="font-mono text-foreground">#{ask.id}</span> back{" "}
              {relative(ask.snoozedUntil!)}
            </span>
          </span>
          <button
            type="button"
            disabled={busy !== null}
            className="min-h-11 shrink-0 rounded-lg border border-line bg-raised px-3 text-sm disabled:opacity-50"
            onClick={async () => {
              setBusy(ask.id);
              setProblem(null);
              try {
                await bringBack(ask.id);
                onDone?.(ask.id);
              } catch (error) {
                setProblem(describe(error).message);
              } finally {
                setBusy(null);
              }
            }}
          >
            Bring back
          </button>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- the menu

function MenuItem({
  href,
  icon,
  name,
  right,
  on,
  onPick,
}: {
  href: string;
  icon: React.ReactNode;
  name: string;
  right?: React.ReactNode;
  on: boolean;
  onPick: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={onPick}
      aria-current={on ? "page" : undefined}
      className={cn(
        "flex min-h-14 items-center gap-3.5 px-5 [&>svg]:size-5",
        on ? "bg-raised [&>svg]:text-foreground" : "[&>svg]:text-dim",
      )}
    >
      {icon}
      <span className="flex-1 text-base">{name}</span>
      {right ?? <ChevronRight className="size-[18px] text-dim" />}
    </Link>
  );
}

/**
 * The menu: a sheet from the bottom, in reach, with what is in front, what
 * waits and what is put back (Q4), and the places. Opened by the menu button.
 */
export function MenuSheet({ me, pages }: { me: Me; pages: { id: string; name: string }[] }) {
  const { menu, onScreen } = useDeckState();
  const [location] = useLocation();
  const updated = useUpdateReady();
  const [putBack, setPutBack] = useState(false);
  const answer = can(me.scopes, "answer");
  const review = can(me.scopes, "review");
  const watch = can(me.scopes, "watch");
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue(), enabled: answer });
  const held = useQuery({
    queryKey: keys.held,
    queryFn: async () => (await client.held()).asks,
    enabled: review && !answer,
  });
  const close = () => {
    setDeck({ menu: false });
    setPutBack(false);
  };
  const active = (href: string) => (href === "/" ? location === "/" : location.startsWith(href));
  const view = queue.data;
  const heldCount = view?.held ?? held.data?.length ?? 0;

  return (
    <Sheet open={menu} onOpenChange={(open) => (open ? setDeck({ menu: true }) : close())}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="max-h-[calc(var(--vv-height,100dvh)-env(safe-area-inset-top)-1rem)] gap-0 overflow-y-auto rounded-t-[12px] border-line bg-surface pt-2 pr-[env(safe-area-inset-right)] pb-[calc(0.5rem+var(--deck-bottom))] pl-[env(safe-area-inset-left)] text-foreground shadow-none"
      >
        <SheetTitle className="sr-only">Menu</SheetTitle>
        <SheetDescription className="sr-only">
          What is in front of you, and the places of Showby.
        </SheetDescription>
        <div className="flex justify-center pb-2.5">
          <span className="h-1 w-9 rounded-full bg-dim/60" />
        </div>
        {view && (
          <div
            className={cn(
              "grid gap-2 border-b border-line px-5 pt-1 pb-3.5",
              view.paused > 0 ? "grid-cols-4" : "grid-cols-3",
            )}
          >
            <Count n={view.window.length} label="in front" sub={clock(view.windowPrice)} />
            <Count
              n={view.waiting.count}
              label="waiting"
              sub={view.waiting.count ? rough(view.waiting.price) : "none"}
            />
            {view.snoozed > 0 && watch ? (
              <button
                type="button"
                aria-expanded={putBack}
                className="text-left"
                onClick={() => setPutBack((open) => !open)}
              >
                <Count n={view.snoozed} label="put back" sub={putBack ? "hide" : "see them"} />
              </button>
            ) : (
              <Count n={view.snoozed} label="put back" sub={view.snoozed ? "later" : "none"} />
            )}
            {view.paused > 0 && (
              <Count
                n={view.paused}
                label="paused"
                sub={view.focus ? "out of focus" : "until resumed"}
              />
            )}
          </div>
        )}
        {putBack && (
          <div className="border-b border-line">
            <PutBackList onDone={close} />
          </div>
        )}
        {watch && (
          <section aria-label="Projects" className="border-b border-line pb-1">
            <h2 className="flex items-baseline gap-2 px-5 pt-3 pb-2 text-xs font-semibold tracking-[0.08em] text-dim uppercase">
              Projects
              <span
                className={cn(
                  "ml-auto text-[13px] font-normal tracking-normal normal-case",
                  view?.focus && "font-mono text-foreground",
                )}
              >
                {focusLabel(view?.focus ?? null)}
              </span>
            </h2>
            <ProjectList answer={answer} deck />
          </section>
        )}
        <nav className="flex flex-col pt-1.5">
          {answer && (
            <MenuItem
              href="/"
              icon={<ListVideo />}
              name="Queue"
              on={active("/")}
              onPick={close}
              right={
                onScreen !== null && active("/") ? (
                  <span className="font-mono text-[13px] text-dim">#{onScreen} on screen</span>
                ) : undefined
              }
            />
          )}
          {review && (
            <MenuItem
              href="/review"
              icon={<Eye />}
              name="Second look"
              on={active("/review")}
              onPick={close}
              right={
                heldCount > 0 ? (
                  <span className="rounded-[3px] bg-foreground px-[7px] py-px font-mono text-sm text-background tabular">
                    {heldCount}
                  </span>
                ) : undefined
              }
            />
          )}
          {watch && (
            <MenuItem
              href="/record"
              icon={<RotateCcwClock />}
              name="Record"
              on={active("/record")}
              onPick={close}
            />
          )}
          {pages.map((page) => (
            <MenuItem
              key={page.id}
              href={`/p/${page.id}`}
              icon={<FileText />}
              name={page.name}
              on={active(`/p/${page.id}`)}
              onPick={close}
            />
          ))}
          {(watch || answer || review) && (
            <MenuItem
              href="/settings"
              icon={<Settings />}
              name="Settings"
              on={active("/settings")}
              onPick={close}
            />
          )}
        </nav>
        {updated && (
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mx-5 mt-2 min-h-11 rounded-lg border border-line bg-raised text-[15px]"
          >
            A new version is ready: reload
          </button>
        )}
        <div className="mt-1.5 flex items-center justify-between gap-3 border-t border-line px-5 pt-3 text-[13px] text-dim">
          <span>
            {mock
              ? "Sample data"
              : me.open
                ? "On this machine, no sign-in needed"
                : `Signed in as ${me.session?.label ?? "this device"}`}
          </span>
          {!me.open && (
            <button
              type="button"
              className="min-h-11 text-foreground"
              onClick={async () => {
                await client.signOut().catch(() => {});
                // Start over: the cache, the socket and plugins belonged to the token.
                window.location.assign("/");
              }}
            >
              Sign out
            </button>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Count({ n, label, sub }: { n: number; label: string; sub: string }) {
  return (
    <div>
      <div className="font-mono text-[22px] tabular">{n}</div>
      <div className="text-[13px]">{label}</div>
      <div className="text-xs text-dim">{sub}</div>
    </div>
  );
}
