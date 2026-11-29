// The deck: the phone layout (M1). Everything in reach, nothing hidden: the take
// full width on top at its own shape, every answer a big row under the thumb.
// These are its parts; the pages put them together around the same state and
// handlers the desk uses.
import type { Ask, Me, QueueView } from "@showby/protocol";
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
  Monitor,
  Pause,
  Play,
  Repeat,
  RefreshCw,
  RotateCcwClock,
  Settings,
  Smartphone,
  X,
} from "lucide-react";
import { Collapsible } from "@base-ui/react/collapsible";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link, useLocation } from "wouter";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { knownShapes } from "@/lib/ahead";
import { client, mock } from "@/lib/client";
import { can, changeProjects, describe, keys, queryClient } from "@/lib/data";
import { clock, playhead, relative, rough } from "@/lib/format";
import { actionFor, choiceKey } from "@/lib/keys";
import { stageHeight } from "@/lib/layout";
import type { Transport } from "@/lib/playback";
import { useUpdateReady } from "@/lib/pwa";
import { useChangedBy } from "@/lib/use-motion";
import { focusLabel, lanePath } from "@/lib/projects";
import { hasClock } from "@/lib/queue-view";
import { hasFullView } from "@/lib/zoom";
import { Key } from "./key";
import { ProjectIcon } from "./project-icon";
import { FocusWords, ProjectList } from "./projects";
import { useKeys } from "./stage";
import { FirstRun, PasskeyOffer, useOfferWaiting } from "./this-device";
import type { StageState } from "./stage";
import { Buffering, FileView, fileTitle, useTransportState } from "./take";
import { Waiting } from "./waiting";

// ---------------------------------------------------------------- shared state

interface DeckState {
  /** The menu sheet is open. */
  menu: boolean;
  /** The ask on screen in the queue, for the menu to name. */
  onScreen: number | null;
  /** An ask the queue should show next, as one brought back from the menu. */
  focus: number | null;
  /** The desk's sheet of every key is open. */
  keys: boolean;
}

let deckState: DeckState = { menu: false, onScreen: null, focus: null, keys: false };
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

export function MenuButton({ dot, small }: { dot?: boolean; small?: boolean }) {
  return (
    <IconButton
      label={dot ? "Menu, with something new" : "Menu"}
      className="relative"
      onClick={() => setDeck({ menu: true })}
    >
      <Menu className={small ? "size-5" : "size-[22px]"} />
      {dot && <span className="absolute top-2.5 right-2 size-1.5 rounded-full bg-foreground" />}
    </IconButton>
  );
}

/** The top bar: 48 px, the menu first. */
export function DeckTop({
  children,
  className,
  style,
}: {
  children?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div className={cn("flex h-12 shrink-0 items-center px-1", className)} style={style}>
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
  tight,
}: {
  index: number;
  count: number;
  onMove: (by: number) => void;
  title?: string;
  /** The desk's column: the arrows close beside the count, as one "‹ 2 of 5 ›". */
  tight?: boolean;
}) {
  const several = count > 1 || (index < 0 && count > 0);
  const button = tight ? "w-6 text-dim" : "text-dim";
  const arrow = tight ? "size-[18px]" : "size-[22px]";
  return (
    <>
      <IconButton
        label="Previous"
        className={button}
        disabled={!several}
        onClick={() => onMove(-1)}
      >
        <ChevronLeft className={arrow} />
      </IconButton>
      {title && <span className="mr-1 text-[15px] font-medium">{title}</span>}
      <span
        className={cn(
          "text-center font-mono text-[13px] tabular",
          tight ? "px-0.5 whitespace-nowrap" : "min-w-[52px]",
        )}
      >
        {index >= 0 ? index + 1 : "–"} of {count}
      </span>
      <IconButton label="Next" className={button} disabled={!several} onClick={() => onMove(1)}>
        <ChevronRight className={arrow} />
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

/**
 * A slim line at the top saying what just happened, with what can be done about it.
 * plain: done as asked (a tick). news: something changed that the person did not do,
 * such as an agent sending a new version (a refresh mark, in full colour). warn: it failed.
 */
export type NoticeTone = "plain" | "news" | "warn";

/** A slim line at the top saying what just happened, with what can be done about it. */
export function DeckNotice({
  tone,
  children,
  action,
  onAction,
  onDismiss,
  textKey,
  steady,
  sameWords,
}: {
  tone: NoticeTone;
  children: React.ReactNode;
  action?: string;
  onAction?: () => void;
  onDismiss?: () => void;
  /** Changes with what it says, so a later line keeps its place and only its words fade in. */
  textKey?: React.Key;
  /** Already on screen (useLine): drawn again under a new ask, it does not arrive again. */
  steady?: boolean;
  /** Its words did not change either. */
  sameWords?: boolean;
}) {
  return (
    <div
      role="status"
      data-steady={steady ? "" : undefined}
      className={cn(
        "notice flex min-h-11 shrink-0 items-center gap-2.5 border-b bg-surface pr-1 pl-4 text-[13px]",
        tone === "warn" ? "border-danger/45 text-foreground" : "border-line",
        tone === "plain" ? "text-dim" : "text-foreground",
      )}
    >
      {tone === "warn" ? (
        <span className="size-1.5 shrink-0 rounded-full bg-danger" />
      ) : tone === "news" ? (
        <RefreshCw className="size-4 shrink-0 text-dim" />
      ) : (
        <CheckMark />
      )}
      <span
        key={textKey}
        data-steady={sameWords ? "" : undefined}
        className="notice-text flex-1 py-1.5 leading-snug"
      >
        {children}
      </span>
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
      <span className="flex min-w-0 items-center gap-1.5">
        <ProjectIcon project={ask.project} size={16} />
        <span className="truncate">{lanePath(ask)}</span>
      </span>
      <span className="shrink-0 tabular">{clock(ask.price)}</span>
      {ago && <span className="shrink-0 font-sans">{relative(ask.queuedAt)}</span>}
      {ask.replaces !== undefined && (
        <span className="min-w-0 shrink-[100] truncate">replaces #{ask.replaces}</span>
      )}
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
  desk,
  pressed,
}: {
  index: number;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  onScreen?: boolean;
  thumb?: React.ReactNode;
  compact?: boolean;
  /** The desk's column: the letter as a key cap, as every answer key is shown there. */
  desk?: boolean;
  /** The answer just given, by key or by pointer: it looks pressed at once. */
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      data-choice={index}
      data-pressed={pressed ? "" : undefined}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "answer press flex w-full items-center rounded-lg border border-line bg-raised text-left active:border-dim active:bg-line disabled:cursor-progress",
        desk
          ? "min-h-[52px] gap-3 px-3 hover:border-dim"
          : compact
            ? "min-h-[46px] gap-3 px-3"
            : "min-h-[52px] gap-3.5 pr-2.5 pl-4",
      )}
    >
      {desk && (
        <Key next className="h-6 min-w-6 text-xs">
          {choiceKey(index)}
        </Key>
      )}
      <span
        className={cn(
          "w-3 shrink-0 font-mono font-semibold text-key",
          compact ? "text-sm" : "text-[15px]",
          desk && "hidden pointer-coarse:inline",
        )}
      >
        {choiceKey(index)}
      </span>
      {/* A choice is read before it is picked: a long one wraps, never cut short. */}
      <span
        className={cn(
          "min-w-0 flex-1 py-2.5 leading-snug [overflow-wrap:anywhere]",
          compact || desk ? "text-[15px]" : "text-base",
        )}
      >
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
  pressed,
}: {
  icon: React.ReactNode;
  label: string;
  /** Its key, shown as a key where there is a keyboard (a narrow desk window). */
  k?: string;
  onClick: () => void;
  disabled?: boolean;
  compact?: boolean;
  /** The answer just given: it looks pressed at once. */
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-pressed={pressed ? "" : undefined}
      className={cn(
        "answer press relative flex min-w-0 flex-1 flex-col items-center justify-center gap-[3px] rounded-lg border border-line bg-raised px-1 text-foreground active:border-dim active:bg-line disabled:cursor-progress [&_svg]:size-[19px]",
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
export function defaultAspect(kind: string, pageWidth: number = DESK_PAGE): number {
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
        <Buffering transport={transport} />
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
  // Shapes learned while this ask waited next are known before its files load.
  const [shapes, setShapes] = useState(() => knownShapes(ask, client.fileUrl));
  const [held, setHeld] = useState<number | null>(null);
  const [pageWidth, setPageWidth] = useState(DESK_PAGE);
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
    : (clocked ? TRANSPORT : 0) + (hasFullView(file.kind) ? INFO : 0) + (several ? TABS : 0);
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
      focused={index === shown && stage.full === null}
      onOpen={() => stage.openFull(index)}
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
      className="relative shrink-0 overflow-hidden bg-stage"
      style={{ width: sideways ? width : "100%", height }}
    >
      <div
        className={cn(
          "relative size-full",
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
      {!bare && hasFullView(file.kind) && file.kind !== "page" && (
        <div className="flex h-11 shrink-0 items-center gap-2 bg-stage pr-1 pl-4 text-xs text-dim">
          <span className="min-w-0 truncate font-mono">
            {file.name}
            {shapes[shown] ? ` · ${shapes[shown]!.width} × ${shapes[shown]!.height}` : ""}
          </span>
          <button
            type="button"
            onClick={() => stage.openFull(shown)}
            className="ml-auto flex min-h-11 shrink-0 items-center gap-1.5 px-2 text-foreground"
          >
            <Maximize2 className="size-[18px]" />
            Full size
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
          <IconButton label="Full size" onClick={() => stage.openFull(shown)}>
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
export function tabLetter(ask: Ask, index: number): string {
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
      {asks.isPending && (
        <Waiting as="li" className="px-5 py-3 text-dim">
          Reading the asks put back…
        </Waiting>
      )}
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
            <span className="flex items-center gap-1.5 text-xs text-dim">
              <span className="font-mono text-foreground">#{ask.id}</span>
              <ProjectIcon project={ask.project} size={14} />
              <span className="truncate font-mono">{ask.project}</span>
              <span className="shrink-0">back {relative(ask.snoozedUntil!)}</span>
            </span>
          </span>
          <button
            type="button"
            disabled={busy !== null}
            className="min-h-11 shrink-0 rounded-lg border border-line bg-raised px-3 text-sm disabled:cursor-progress disabled:border-dashed disabled:opacity-40"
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
  desk,
}: {
  href: string;
  icon: React.ReactNode;
  name: string;
  right?: React.ReactNode;
  on: boolean;
  onPick: () => void;
  desk?: boolean;
}) {
  return (
    <Link
      href={href}
      onClick={onPick}
      aria-current={on ? "page" : undefined}
      className={cn(
        "flex items-center gap-3.5 px-5 [&>svg]:size-5",
        desk ? "min-h-11 hover:bg-raised/60 [&>svg]:size-[18px]" : "min-h-14",
        on ? "bg-raised [&>svg]:text-foreground" : "[&>svg]:text-dim",
      )}
    >
      {icon}
      <span className={cn("flex-1", desk ? "text-[15px]" : "text-base")}>{name}</span>
      {right ?? <ChevronRight className="size-[18px] text-dim" />}
    </Link>
  );
}

/** True when the menu holds something new for the person: an offer or a new version. */
export function useMenuNotice(): boolean {
  // Both hooks run on every render: `a() || b()` would skip b's hooks once an update is ready.
  const update = useUpdateReady();
  const offer = useOfferWaiting();
  return update || offer;
}

/**
 * The menu, opened by the menu button or "-": what is in front, what waits and
 * what is put back (Q4), the projects (J4, J5) and the places. On the deck it
 * is a sheet from the bottom, in reach; on the desk a sheet from the right over
 * the column, which also lists the window's asks to jump to and the notices
 * that no longer sit above a take.
 */
export function MenuSheet({
  me,
  pages,
  desk,
}: {
  me: Me;
  pages: { id: string; name: string }[];
  desk?: boolean;
}) {
  const { menu, onScreen } = useDeckState();
  // Opened or closed by a key ("-", Esc): at once. By a click or a tap: from its edge.
  const instant = useChangedBy(menu) === "keyboard";
  const [location, navigate] = useLocation();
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

  // "-" opens the menu on the desk, wherever the page is; inside, it closes it.
  useKeys((event, inText) => {
    if (!desk || event.repeat || menu) return;
    const action = actionFor(event, { choices: 0, files: 0, inText, mode: "review" });
    if (action?.type !== "menu") return;
    event.preventDefault();
    setDeck({ menu: true, keys: false });
  });

  const counts = view && (
    <div
      className={cn(
        "grid gap-2 border-b border-line px-5 pt-1 pb-3.5",
        desk ? "grid-cols-4" : view.paused > 0 ? "grid-cols-4" : "grid-cols-3",
      )}
    >
      {!desk && <Count n={view.window.length} label="in front" sub={clock(view.windowPrice)} />}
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
      {(desk || view.paused > 0) && (
        <Count
          n={view.paused}
          label="paused"
          sub={view.paused ? (view.focus ? "out of focus" : "until resumed") : "none"}
        />
      )}
      {desk &&
        (review ? (
          <Link href="/review" onClick={close} className="text-left">
            <Count n={view.held} label="held" sub={view.held ? "second look" : "none"} />
          </Link>
        ) : (
          <Count n={view.held} label="held" sub={view.held ? "second look" : "none"} />
        ))}
    </div>
  );

  return (
    <Sheet open={menu} onOpenChange={(open) => (open ? setDeck({ menu: true }) : close())}>
      <SheetContent
        side={desk ? "right" : "bottom"}
        showCloseButton={false}
        instant={instant}
        onDragClose={desk ? undefined : close}
        data-own-keys=""
        onKeyDown={(event) => {
          if (desk && event.key === "-" && !(event.target instanceof HTMLInputElement)) {
            event.preventDefault();
            close();
          }
        }}
        className={
          desk
            ? "w-[400px] max-w-full gap-0 overflow-y-auto border-line bg-surface pb-3 text-foreground shadow-none data-[side=right]:sm:max-w-[400px]"
            : "max-h-[calc(var(--vv-height,100dvh)-env(safe-area-inset-top)-1rem)] gap-0 overflow-y-auto rounded-t-[12px] border-line bg-surface pt-2 pr-[env(safe-area-inset-right)] pb-[calc(0.5rem+var(--deck-bottom))] pl-[env(safe-area-inset-left)] text-foreground shadow-none"
        }
      >
        <SheetTitle className="sr-only">Menu</SheetTitle>
        <SheetDescription className="sr-only">
          What is in front of you, and the places of Showby.
        </SheetDescription>
        {desk ? (
          <div className="flex h-12 shrink-0 items-center gap-1 pr-1 pl-5">
            <span className="text-[15px] font-medium">Menu</span>
            <IconButton label="Close the menu" className="ml-auto text-dim" onClick={close}>
              <X className="size-5" />
            </IconButton>
          </div>
        ) : (
          <div
            data-sheet-handle=""
            className="-mt-2 flex cursor-grab touch-none justify-center pt-2 pb-2.5 active:cursor-grabbing"
          >
            <span className="h-1 w-9 rounded-full bg-dim/60" />
          </div>
        )}
        {desk && (
          <div className="flex flex-col empty:hidden">
            <PasskeyOffer deck />
            <FirstRun deck />
            {updated && (
              <DeckNotice tone="plain" action="Reload" onAction={() => window.location.reload()}>
                A new version of Showby is ready.
              </DeckNotice>
            )}
          </div>
        )}
        <Collapsible.Root open={putBack}>
          {counts}
          <Collapsible.Panel className="fold">
            <div className="border-b border-line">
              <PutBackList onDone={close} />
            </div>
          </Collapsible.Panel>
        </Collapsible.Root>
        {desk && view && view.window.length > 0 && (
          <WindowList
            view={view}
            onScreen={location === "/" ? onScreen : null}
            onPick={(id) => {
              if (location !== "/") navigate("/");
              setDeck({ focus: id });
              close();
            }}
          />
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
            <ProjectList answer={answer} deck={!desk} />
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
              desk={desk}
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
              desk={desk}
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
              desk={desk}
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
              desk={desk}
            />
          ))}
          {(watch || answer || review) && (
            <MenuItem
              href="/settings"
              icon={<Settings />}
              name="Settings"
              on={active("/settings")}
              onPick={close}
              desk={desk}
            />
          )}
        </nav>
        {updated && !desk && (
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

/** The desk menu's list of the asks in front, to jump to one. */
function WindowList({
  view,
  onScreen,
  onPick,
}: {
  view: QueueView;
  onScreen: number | null;
  onPick: (id: number) => void;
}) {
  return (
    <section aria-label="In front" className="border-b border-line pb-1.5">
      <h2 className="flex items-baseline gap-2 px-5 pt-3 pb-1.5 text-xs font-semibold tracking-[0.08em] text-dim uppercase">
        In front
        <span className="ml-auto font-mono text-[13px] font-normal tracking-normal normal-case tabular">
          {view.window.length} · {clock(view.windowPrice)}
        </span>
      </h2>
      <ul className="flex flex-col">
        {view.window.map((ask) => (
          <li key={ask.id}>
            <button
              type="button"
              onClick={() => onPick(ask.id)}
              aria-current={ask.id === onScreen ? "true" : undefined}
              title={ask.question}
              className={cn(
                "flex min-h-10 w-full items-center gap-2.5 px-5 text-left text-sm",
                ask.id === onScreen ? "bg-raised text-foreground" : "hover:bg-raised/60",
              )}
            >
              <span className="w-9 shrink-0 font-mono text-xs text-dim tabular">#{ask.id}</span>
              <ProjectIcon project={ask.project} size={16} />
              <span className="min-w-0 flex-1 truncate">{ask.question}</span>
              <span className="shrink-0 font-mono text-xs text-dim tabular">
                {clock(ask.price)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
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
