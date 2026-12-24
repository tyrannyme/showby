import type { Ask, Me } from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { AskId } from "./ask-id";
import { FavoriteStar } from "./favorite";
import {
  AudioLines,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Eye,
  FileText,
  Film,
  ListVideo,
  Maximize2,
  Map as MapIcon,
  Megaphone,
  Menu,
  Monitor,
  Pause,
  Play,
  Repeat,
  RefreshCw,
  RotateCcwClock,
  Settings,
  Smartphone,
  Star,
  Trophy,
  UserRound,
  X,
  Zap,
} from "lucide-react";
import { Collapsible } from "@base-ui/react/collapsible";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { client } from "@/lib/client";
import {
  can,
  changeProjects,
  describe,
  keys,
  queryClient,
  useHall,
  useMapList,
  useProjects,
} from "@/lib/data";
import { clearDrafts } from "@/lib/drafts";
import { playhead, relative } from "@/lib/format";
import { actionFor, choiceKey, choiceName, KEYS } from "@/lib/keys";
import { canFullScreen } from "@/lib/full-screen";
import { DESK_PAGE, menuRows, PHONE_PAGE, stageHeight, startPageWidth } from "@/lib/layout";
import type { Transport } from "@/lib/playback";
import { useUpdateReady } from "@/lib/pwa";
import { currentLayout } from "@/lib/use-layout";
import { useChangedBy } from "@/lib/use-motion";
import { focusLabel, lanePath } from "@/lib/projects";
import { hasClock, withoutGone } from "@/lib/queue-view";
import { useGiven } from "@/lib/hold";
import { choiceOf } from "@/lib/unfold";
import { hasFullView } from "@/lib/zoom";
import { ProjectIcon, ProjectMark, useProjectIcons } from "./project-icon";
import { FocusWords, ProjectList } from "./projects";
import { openShare } from "./share";
import { behind, shared, useKeys, type StageState } from "./stage";
import { FirstRun, PasskeyOffer, useOfferWaiting } from "./this-device";
import {
  Buffering,
  DownloadLink,
  FileStrip,
  FileView,
  FullScreenButton,
  fileTitle,
  Scrubber,
  useShapes,
  useTransportState,
} from "./take";
import { Linked } from "./linked";
import { Opinions } from "./opinions";
import { Note } from "./note";
import { Waiting } from "./waiting";

// onScreen: the ask on screen in the queue. focus: an ask the queue should show next,
// as one brought back from the menu. keys: the desk's keys sheet is open.
const deckState = shared({
  menu: false,
  onScreen: null as number | null,
  focus: null as number | null,
  keys: false,
});
export const setDeck = (next: Partial<ReturnType<typeof deckState.get>>) =>
  deckState.set({ ...deckState.get(), ...next });
export const useDeckField = deckState.useField;
/** The ask on screen in the queue right now, for a screen that stopped working to name. */
export const onScreenNow = () => deckState.get().onScreen;

function IconButton({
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

// A full load starts over: the cache, the socket and plugins belonged to the token.
export const signOut = () =>
  void client
    .signOut()
    .catch(() => {})
    .then(() => {
      clearDrafts();
      window.location.assign("/");
    });

// How many pages on screen draw the menu button in their own answer bar; while any does, the
// deck's floating button stays away so it never covers an answer.
const ownMenus = shared(0);

export function useOwnMenu(own: boolean) {
  useEffect(() => {
    if (!own) return;
    ownMenus.set(ownMenus.get() + 1);
    return () => ownMenus.set(ownMenus.get() - 1);
  }, [own]);
}

/** What the menu button carries: the quick asks waiting (on every page but Quick, which counts
 * them itself), and whether something new waits in the menu, such as an update. */
export function useMenuBadge(): { quick: number; dot: boolean; label: string } {
  const dot = useMenuNotice();
  const [location] = useLocation();
  // The queue as some page already reads it; this button never fetches it on its own.
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue(), enabled: false });
  const quick = location.startsWith("/quick") ? 0 : (queue.data?.quick ?? 0);
  const label = [
    "Menu",
    quick > 0 && `${quick} quick ${quick === 1 ? "ask" : "asks"} waiting`,
    dot && "something new",
  ]
    .filter(Boolean)
    .join(", ");
  return { quick, dot, label };
}

/** The count of quick asks at the button's corner, or a dot when only news waits. */
function MenuBadge({ quick, dot, round }: { quick: number; dot: boolean; round?: boolean }) {
  if (quick > 0) {
    return (
      <span
        className={cn(
          "absolute flex h-5 min-w-5 items-center justify-center rounded-full bg-key px-1 font-mono text-xs font-medium text-key-foreground tabular",
          round
            ? "-top-1 -right-1 h-6 min-w-6 bg-foreground px-1.5 text-[13px] text-background ring-2 ring-key"
            : "-top-1.5 -right-1.5 ring-2 ring-background",
        )}
      >
        {quick > 99 ? "99+" : quick}
      </span>
    );
  }
  if (!dot) return null;
  return (
    <span
      className={cn(
        "absolute size-2 rounded-full",
        round ? "top-3 right-3 bg-key-foreground" : "top-1.5 right-1.5 bg-key",
      )}
    />
  );
}

/** The deck's menu button: in thumb reach at the bottom right, clear of the home indicator. */
// In the accent, so it reads on a dark list, a coloured backdrop and the light theme alike.
function MenuFab() {
  const own = ownMenus.useValue();
  const badge = useMenuBadge();
  if (own > 0) return null;
  return (
    <button
      type="button"
      aria-label={badge.label}
      onClick={() => setDeck({ menu: true })}
      className="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[calc(1rem+var(--deck-bottom))] z-40 flex size-14 items-center justify-center rounded-full bg-key text-key-foreground shadow-[0_2px_6px_rgb(0_0_0/0.3),0_8px_24px_rgb(0_0_0/0.35)] active:brightness-90"
    >
      <Menu className="size-6" />
      <MenuBadge {...badge} round />
    </button>
  );
}

/** The menu button as one more cell of an answer bar. */
export function BarMenuButton({ className }: { className?: string }) {
  const badge = useMenuBadge();
  return (
    <button
      type="button"
      aria-label={badge.label}
      onClick={() => setDeck({ menu: true })}
      className={cn(
        "relative flex w-14 shrink-0 items-center justify-center rounded-lg border border-line bg-raised text-foreground active:border-dim active:bg-line",
        className,
      )}
    >
      <Menu className="size-5" />
      <MenuBadge {...badge} />
    </button>
  );
}

export function MenuButton({ small }: { small?: boolean }) {
  const badge = useMenuBadge();
  return (
    <IconButton label={badge.label} className="relative" onClick={() => setDeck({ menu: true })}>
      <Menu className={small ? "size-5" : "size-[22px]"} />
      <MenuBadge {...badge} />
    </IconButton>
  );
}

export function DeckTop({ children, className, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("flex h-12 shrink-0 items-center px-1", className)} {...props}>
      {children}
    </div>
  );
}

/** "‹ 1 of 6 ›": moving along the window, or along the held asks. */
export function Along({
  index,
  count,
  onMove,
  asks,
  onJump,
  title,
  tight,
  edge,
  narrow,
}: {
  index: number;
  count: number;
  onMove: (by: number) => void;
  /** The asks counted, on the desk's queue and an fyi's page: a press on the count lists them. */
  asks?: Ask[];
  /** Goes to the one picked from that list. */
  onJump?: (id: number) => void;
  title?: string;
  /** The desk's column: the arrows close beside the count, as one "‹ 2 of 5 ›". */
  tight?: boolean;
  /** A phone's row: "2 of 5 ‹ ›", both arrows at the end of the row, so a thumb landing
   * mid-row taps nothing. */
  edge?: boolean;
  /** A phone's ask: "‹ 2 of 5 ›" in less width, beside the menu on the ask's top line. */
  narrow?: boolean;
}) {
  const several = count > 1 || (index < 0 && count > 0);
  const button = tight ? "w-6 text-dim" : narrow ? "w-9 text-dim" : "text-dim";
  const arrow = tight ? "size-[18px]" : "size-[22px]";
  const previous = (
    <IconButton label="Previous" className={button} disabled={!several} onClick={() => onMove(-1)}>
      <ChevronLeft className={arrow} />
    </IconButton>
  );
  const place = `${index >= 0 ? index + 1 : "–"} of ${count}`;
  return (
    <>
      {!edge && previous}
      {title && <span className="mr-1 text-[15px] font-medium">{title}</span>}
      {asks && onJump && several ? (
        <JumpList asks={asks} index={index} place={place} onJump={onJump} />
      ) : (
        <span
          className={cn(
            "text-center font-mono text-[13px] tabular",
            tight || narrow
              ? "px-0.5 whitespace-nowrap"
              : edge
                ? "mr-2 whitespace-nowrap"
                : "min-w-[52px]",
          )}
        >
          {place}
        </span>
      )}
      {edge && previous}
      <IconButton label="Next" className={button} disabled={!several} onClick={() => onMove(1)}>
        <ChevronRight className={arrow} />
      </IconButton>
    </>
  );
}

/** "2 of 5" as a button: every one counted, in order, and a press goes to it. */
function JumpList({
  asks,
  index,
  place,
  onJump,
}: {
  asks: Ask[];
  index: number;
  place: string;
  onJump: (id: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const words = `Jump to an ${asks[0]?.kind === "fyi" ? "fyi" : "ask"}`;
  const here = useRef<HTMLButtonElement>(null);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`${place}: ${words.toLowerCase()}`}
        title={words}
        className="min-h-8 rounded-md px-1.5 font-mono text-[13px] whitespace-nowrap tabular hover:bg-raised data-popup-open:bg-raised"
      >
        {place}
      </PopoverTrigger>
      <PopoverContent
        data-own-keys
        align="start"
        initialFocus={here}
        aria-label={words}
        className="max-h-[min(70vh,560px)] w-[min(340px,calc(100vw-24px))] gap-0 overflow-y-auto p-1"
        onKeyDown={(event) => {
          const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (!by) return;
          event.preventDefault();
          const rows = [...event.currentTarget.querySelectorAll("button")];
          rows[rows.indexOf(document.activeElement as HTMLButtonElement) + by]?.focus();
        }}
      >
        {asks.map((ask, at) => (
          <button
            key={ask.id}
            ref={at === index ? here : undefined}
            type="button"
            aria-current={at === index ? "true" : undefined}
            onClick={() => {
              setOpen(false);
              onJump(ask.id);
            }}
            className={cn(
              "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm hover:bg-line/60 focus-visible:bg-line/60",
              at === index && "bg-line/60",
            )}
          >
            <span className="w-5 shrink-0 text-right font-mono text-xs text-dim tabular">
              {at + 1}
            </span>
            <ProjectIcon project={ask.project} size={18} />
            <span className="min-w-0 flex-1 truncate">{ask.question}</span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function TopCount({ n, words, more }: { n: number; words: string; more?: string }) {
  return (
    <span className="ml-auto truncate pr-3 pl-2 text-xs text-dim">
      <span className="font-mono text-foreground tabular">{n}</span> {words}
      {more ? ` · ${more}` : ""}
    </span>
  );
}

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
    <div
      className={cn(
        "flex h-12 shrink-0 items-center border-b border-line px-1",
        !onClose && !back && "pl-4",
      )}
    >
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
      ) : null}
      <span className="ml-0.5 truncate text-base font-medium">{title}</span>
      {right !== undefined && (
        <span className="ml-auto shrink-0 pr-3.5 pl-2 font-mono text-sm text-dim">{right}</span>
      )}
    </div>
  );
}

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

// plain: done as asked. news: changed by someone else, as an agent's new version. warn: it failed.
export type NoticeTone = "plain" | "news" | "warn";

export function DeckNotice({
  tone,
  children,
  action,
  onAction,
  onDismiss,
  textKey,
  steady,
  sameWords,
  float,
  urgent,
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
  /** A phone: the line floats over the top of the page and fades by itself, so the take keeps
   * the room. A warning stays until dismissed; a line with an action stays longer. */
  float?: boolean;
  /** The action in the accent, like the menu button: one the person should take. */
  urgent?: boolean;
}) {
  const fades = float && tone !== "warn" && onDismiss;
  return (
    <div
      role="status"
      key={float ? textKey : undefined}
      data-steady={steady ? "" : undefined}
      data-fade={fades ? (action ? "slow" : "") : undefined}
      onAnimationEnd={(event) => {
        if (fades && event.target === event.currentTarget) onDismiss();
      }}
      className={cn(
        "notice flex min-h-11 shrink-0 items-center gap-2.5 bg-surface pr-1 pl-4 text-[13px]",
        float
          ? "absolute inset-x-2 top-2 z-30 rounded-lg border bg-raised/95 shadow-lg backdrop-blur-sm"
          : "border-b",
        tone === "warn" ? "border-danger/45 text-foreground" : "border-line",
        tone === "plain" ? "text-dim" : "text-foreground",
      )}
    >
      {tone === "warn" ? (
        <span className="size-1.5 shrink-0 rounded-full bg-danger" />
      ) : tone === "news" ? (
        <RefreshCw className="size-4 shrink-0 text-dim" />
      ) : (
        <Check className="size-4 shrink-0" />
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
          className={cn(
            "min-h-11 shrink-0 px-2.5 text-sm text-foreground",
            urgent &&
              "my-1.5 mr-1.5 min-h-9 rounded-md bg-key px-3.5 font-medium text-key-foreground active:brightness-90",
          )}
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

export function Meta({ ask, ago = true, star }: { ask: Ask; ago?: boolean; star?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="flex min-w-0 flex-1 gap-2.5 overflow-hidden font-mono text-xs whitespace-nowrap text-dim">
        <AskId id={ask.id} />
        <span className="flex min-w-0 items-center gap-1.5">
          <ProjectIcon project={ask.project} size={16} />
          <span className="truncate">{lanePath(ask)}</span>
        </span>
        {ago && <span className="shrink-0 font-sans">{relative(ask.queuedAt)}</span>}
        {ask.replaces !== undefined && (
          <span className="min-w-0 shrink-[100] truncate">replaces #{ask.replaces}</span>
        )}
      </div>
      {star && <FavoriteStar ask={ask} />}
    </div>
  );
}

export function Question({
  ask,
  oneLine,
  along,
  passOn,
  star,
  meta = true,
  className,
  children,
}: {
  ask: Ask;
  oneLine?: boolean;
  /** The id and lane over the question; a phone's ask has them on its top line instead. */
  meta?: boolean;
  /** The person's star, to find the ask again under Favorites. */
  star?: boolean;
  /** The person answers here: friends' views carry the box that sends them with the answer. */
  passOn?: boolean;
  /** "‹ 1 of 2 ›", beside the ask's id rather than in a row of its own above the take. */
  along?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cn("shrink-0 px-4 pt-2.5 pb-3", className)}>
      {!meta ? null : along ? (
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <Meta ask={ask} ago={false} star={star} />
          </div>
          <div className="-my-2.5 -mr-3 flex shrink-0 items-center">{along}</div>
        </div>
      ) : (
        <Meta ask={ask} ago={!oneLine} star={star} />
      )}
      <h1
        className={cn(
          meta ? "mt-1 font-medium" : "font-semibold",
          oneLine
            ? "truncate text-base leading-[1.3]"
            : meta
              ? "text-[19px] leading-[1.3] break-words"
              : "text-[17px] leading-[1.35] break-words",
        )}
      >
        {oneLine ? ask.question : <Linked text={ask.question} />}
      </h1>
      {/* Kept while typing: the person answers with the views, and their box, in sight. */}
      <Opinions ask={ask} passOn={passOn} className="mt-2.5 mb-1" />
      {!oneLine && ask.note && <Note text={ask.note} className="mt-[3px] text-sm leading-[1.4]" />}
      {!oneLine && children}
    </div>
  );
}

export function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-line bg-surface px-4 pt-3 pb-[calc(0.5rem+var(--deck-bottom))]">
      {children}
    </div>
  );
}

/** A clip shows its poster, made when it was sent; one sent before posters shows a mark, so a
 * list never loads a clip to draw its thumbnail. */
export function Thumb({ ask, index, className }: { ask: Ask; index: number; className?: string }) {
  const file = ask.files[index];
  const kind = file?.kind;
  const url = client.fileUrl(ask.id, index);
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-[2px] bg-stage text-dim",
        className,
      )}
    >
      {kind === "clip" && !file?.poster ? (
        <Film className="size-5" />
      ) : kind === "clip" || kind === "picture" ? (
        <img
          src={kind === "clip" ? client.posterUrl(ask.id, index) : url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className="size-full object-cover"
        />
      ) : kind === "sound" ? (
        <AudioLines className="size-5" />
      ) : kind ? (
        <FileText className="size-5" />
      ) : null}
    </span>
  );
}

export function defaultAspect(kind: string, pageWidth: number = DESK_PAGE): number {
  if (kind === "picture") return 16 / 10;
  if (kind === "page") return pageWidth === PHONE_PAGE ? 390 / 693 : 1280 / 800;
  return 16 / 9;
}

const TRANSPORT = 44;
const LINE = 44;
const STRIP = 52;
/** A sound's waveform is this tall, whatever the width. */
const SOUND = 260;

/** Play, the playhead, the time and loop: the row under a clip or a sound. */
function DeckTransport({ transport }: { transport: Transport }) {
  useTransportState(transport);
  const { playing, time, duration, loop } = transport;
  return (
    <div className="flex h-11 shrink-0 items-center gap-1.5 px-1">
      <IconButton label={playing ? "Pause" : "Play"} onClick={() => transport.toggle()}>
        {playing ? <Pause className="size-[22px]" /> : <Play className="size-[22px]" />}
      </IconButton>
      <Scrubber transport={transport} deck className="h-11 min-w-16 flex-1" />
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

/** What is on screen, in the words the person answers with: a choice's letter and label when
 * the file is that choice's own, else the file's title. */
export function StageLabel({ ask, index }: { ask: Ask; index: number }) {
  const choice = choiceOf(ask, index);
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-2.5 text-[15px]">
      {choice !== undefined && (
        <span className="shrink-0 font-mono font-semibold text-key">{choiceKey(choice)}</span>
      )}
      <span className="min-w-0 truncate">
        {choice !== undefined ? choiceName(ask, choice) : fileTitle(ask, index)}
      </span>
    </span>
  );
}

/** The take at full width and its own shape, with its transport, facts and file tabs under it. */
export const noFiles = (ask: Ask) =>
  ask.kind === "fyi" ? "Nothing to answer." : "No files: answer from the words alone.";

/** A file the page has no viewer for shows its own Download in the stage. */
const ownDownload = (kind: string) =>
  !["clip", "picture", "sound", "page"].includes(kind) && !kind.includes("/");

/** The room the stage's rows under the take need, for the stage's limit. */
export function underStage(ask: Ask, switcher = true): number {
  if (ask.files.length === 0) return 0;
  const clocked = ask.files.some((each) => hasClock(each.kind));
  return (clocked ? TRANSPORT : 0) + LINE + (switcher && ask.files.length > 1 ? STRIP : 0);
}

/** Several files, all pictures: a finger swipes between them on the stage. */
export const swipes = (ask: Pick<Ask, "files">) =>
  ask.files.length > 1 && ask.files.every((file) => file.kind === "picture");

/** The browser's own sideways scroll, one picture a stop, kept in step with the file shown. */
function usePager(on: boolean, shown: number, width: number, onShow: (index: number) => void) {
  const pager = useRef<HTMLDivElement>(null);
  const at = (box: HTMLDivElement) =>
    box.clientWidth > 0 ? Math.round(box.scrollLeft / box.clientWidth) : shown;
  // Moved from elsewhere (a thumbnail, the full-size view, a new width): there at once. Moved by
  // the finger, the picture is already there and the swipe finishes by itself.
  useLayoutEffect(() => {
    const box = pager.current;
    if (on && box && at(box) !== shown) box.scrollLeft = shown * box.clientWidth;
  }, [on, shown, width]);
  const onScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const index = at(event.currentTarget);
    if (index !== shown) onShow(index);
  };
  return { ref: pager, onScroll: on ? onScroll : undefined };
}

export function DeckStage({
  stage,
  limit,
  sideways,
  bare,
  switcher = true,
  tools,
  onDuration,
  stageRef,
}: {
  stage: StageState;
  /** The most room the stage may take, everything under the take included. */
  limit: { width: number; height: number };
  /** Laid out on the left of a phone on its side: the width follows the take. */
  sideways?: boolean;
  /** Only the take: no transport, facts or tabs (while writing a line). */
  bare?: boolean;
  /** A row of thumbnails to move between several files. The queue leaves it out when the
   * files are the choices, whose own thumbnails show them. */
  switcher?: boolean;
  /** More quiet icons for the line under the take, before its own. */
  tools?: React.ReactNode;
  onDuration?: (index: number, seconds: number) => void;
  /** The take's box, to bring it into view. */
  stageRef?: React.Ref<HTMLDivElement>;
}) {
  // No subscription to the transport here: it ticks every frame while playing, and
  // only the transport bar and the viewers, which subscribe themselves, change with it.
  const { ask, transport } = stage;
  const [shapes, onShape] = useShapes(ask);
  const { held, setHeld } = stage;
  const [pageWidth, setPageWidth] = useState(() => startPageWidth(currentLayout()));
  const paged = swipes(ask) && stage.layout !== "side";
  const pager = usePager(paged, held ?? stage.focus, limit.width, stage.setFocus);
  if (ask.files.length === 0) {
    return (
      <div className="flex min-h-16 shrink-0 items-center justify-center bg-stage px-4 text-[13px] text-dim">
        {noFiles(ask)}
      </div>
    );
  }
  const several = ask.files.length > 1;
  const strip = several && switcher;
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

  const below = bare ? 0 : underStage(ask, switcher);
  // Swiped pictures share one box, the size of the largest, so nothing jumps under the finger;
  // one still loading takes the shape of the one shown.
  const aspects = ask.files.map((_, index) => aspectOf(paged && !shapes[index] ? shown : index));
  const aspect = side
    ? aspects.reduce((sum, each) => sum + each, 0)
    : paged
      ? sideways
        ? Math.max(...aspects)
        : Math.min(...aspects)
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

  const view = (index: number) => (
    <FileView
      ask={ask}
      index={index}
      transport={transport}
      offScreen={!side && index !== shown}
      visible={(side || paged || index === shown) && !behind(stage, index)}
      focused={index === shown && stage.full === null}
      onOpen={() => stage.openFull(index)}
      onDuration={onDuration}
      onShape={onShape}
      pageWidth={ask.files[index]!.kind === "page" ? pageWidth : undefined}
    />
  );

  const box = (
    <div
      ref={stageRef}
      className="relative shrink-0 overflow-hidden bg-stage"
      style={{ width: sideways ? width : "100%", height }}
    >
      <div
        {...pager}
        tabIndex={paged ? -1 : undefined}
        className={cn(
          "relative size-full",
          side
            ? "flex"
            : paged
              ? "flex snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none]"
              : "grid",
          file.kind === "sound" && !side && "px-3 py-5",
        )}
      >
        {ask.files.map((_, index) => (
          <div
            key={index}
            aria-hidden={paged && index !== shown ? true : undefined}
            className={cn(
              "relative min-h-0 min-w-0",
              side
                ? "h-full flex-1"
                : paged
                  ? "size-full shrink-0 snap-start snap-always"
                  : "[grid-area:1/1]",
              !side && !paged && index !== shown && "invisible",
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
            {held + 1} · {fileTitle(ask, held)} while held
          </span>
        )}
      </div>
    </div>
  );

  // One line under the take: what is on screen, then the quiet tools for it. Download is last,
  // at the right end; a file of an unknown kind has its Download in the stage instead.
  const line = (
    <div className="flex h-11 shrink-0 items-center gap-0.5 pr-1 pl-4">
      <StageLabel ask={ask} index={shown} />
      {tools}
      {file.kind === "page" && (
        <span
          role="group"
          aria-label="Page width"
          className="mr-1 ml-2 flex shrink-0 overflow-hidden rounded-md border border-line"
        >
          {[
            { value: DESK_PAGE, icon: <Monitor className="size-[14px]" /> },
            { value: PHONE_PAGE, icon: <Smartphone className="size-[14px]" /> },
          ].map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={pageWidth === option.value}
              onClick={() => setPageWidth(option.value)}
              className={cn(
                "flex h-8 items-center gap-1 px-2",
                pageWidth === option.value ? "bg-raised text-foreground" : "text-dim",
              )}
            >
              {option.icon}
              <span className="font-mono text-xs tabular">{option.value}</span>
            </button>
          ))}
        </span>
      )}
      {several && (
        <IconButton
          label={side ? "One at a time" : "Side by side"}
          aria-pressed={side}
          className={side ? "text-foreground" : "text-dim"}
          onClick={stage.toggleLayout}
        >
          <Columns3 className="size-[19px]" />
        </IconButton>
      )}
      {/* The answers are under the take here, so a page has one way to be bigger, not two. */}
      {file.kind === "page" && canFullScreen() ? (
        <FullScreenButton ask={ask} index={shown} className="size-11 text-dim" icon="size-[18px]" />
      ) : (
        hasFullView(file.kind) && (
          <IconButton label="Full size" className="text-dim" onClick={() => stage.openFull(shown)}>
            <Maximize2 className="size-[18px]" />
          </IconButton>
        )
      )}
      {!ownDownload(file.kind) && (
        <DownloadLink ask={ask} index={shown} className="size-11 text-dim" icon="size-[19px]" />
      )}
    </div>
  );

  return (
    <div
      className={cn("flex shrink-0 flex-col", sideways && "h-full justify-center")}
      style={sideways ? { width } : undefined}
    >
      {box}
      {/* The row stays with nothing to play in it, so the tabs under it never move. */}
      {!bare &&
        clocked &&
        (stage.still ? <div className="h-11 shrink-0" /> : <DeckTransport transport={transport} />)}
      {!bare && line}
      {!bare && strip && (
        <FileStrip
          ask={ask}
          selected={shown}
          onSelect={stage.setFocus}
          onHold={setHeld}
          thumb={(index) => <Thumb ask={ask} index={index} className="h-9 w-14" />}
        />
      )}
    </div>
  );
}

export function useSnoozed(enabled = true) {
  return useQuery({
    queryKey: [...keys.asks, "snoozed"],
    enabled,
    queryFn: async () => {
      const open = (await client.listAsks({ state: "open", kind: "ask", limit: 200 })).asks;
      const now = new Date().toISOString();
      return open
        .filter((ask) => ask.snoozedUntil !== undefined && ask.snoozedUntil > now)
        .toSorted((a, b) => a.snoozedUntil!.localeCompare(b.snoozedUntil!));
    },
  });
}

export async function bringBack(id: number) {
  await client.unsnooze({ id });
  await queryClient.invalidateQueries({ queryKey: keys.queue });
  void queryClient.invalidateQueries({ queryKey: keys.asks });
  setDeck({ focus: id });
}

// The sheet opens over the page, so the menu goes first.
function share(ask: Ask) {
  setDeck({ menu: false });
  openShare(ask);
}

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
      {asks.data?.map((ask) => {
        // An agent's snooze names its lane, so the person knows it was not their own "not now".
        const agent = ask.snoozedBy === "agent";
        return (
          <li
            key={ask.id}
            className="flex min-h-14 items-center gap-3 border-t border-line pr-2 pl-5"
            // A shared ask's links, from its row: "@" with the row's button in focus, as in the queue.
            onKeyDown={(event) => {
              if (event.key !== KEYS.share || !ask.shares) return;
              event.preventDefault();
              share(ask);
            }}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px]">{ask.question}</span>
              <span className="flex items-center gap-1.5 text-xs text-dim">
                <AskId id={ask.id} className="font-mono" />
                <ProjectIcon project={ask.project} size={14} />
                <span className="truncate font-mono">{agent ? lanePath(ask) : ask.project}</span>
                <span className="shrink-0">back {relative(ask.snoozedUntil!)}</span>
              </span>
              {agent && (
                <span className="block text-xs text-dim">Put back by an agent, not you</span>
              )}
            </span>
            {ask.shares && (
              <button
                type="button"
                aria-label={`Links to #${ask.id}`}
                title={`Links to #${ask.id} (${KEYS.share})`}
                className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm text-dim hover:text-foreground"
                onClick={() => share(ask)}
              >
                <UserRound className="size-4" />
                Links
              </button>
            )}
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
        );
      })}
    </ul>
  );
}

/** The Record keeping to the person's favorites. */
const FAVORITES = "/record?favorites=1";

export function usePlaces(me: Me, pages: { id: string; name: string }[]) {
  const [location] = useLocation();
  const answer = can(me.scopes, "answer");
  const review = can(me.scopes, "review");
  const watch = can(me.scopes, "watch");
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue(), enabled: answer });
  const held = useQuery({
    queryKey: keys.held,
    queryFn: async () => (await client.held()).asks,
    enabled: review && !answer,
  });
  const maps = useMapList(answer || review || watch);
  const hall = useHall(answer || review || watch);
  // An answer given here counts at once, as on the queue page, not when the server has it.
  const given = useGiven();
  const view = queue.data && withoutGone(queue.data, given);
  // Favorites is the Record keeping to the person's favorites, so the two are told apart by it.
  const favorites = new URLSearchParams(useSearch()).has("favorites");
  const on = (href: string) =>
    href === "/"
      ? location === "/"
      : href === "/record"
        ? location.startsWith(href) && !favorites
        : href === FAVORITES
          ? location === "/record" && favorites
          : location.startsWith(href);
  const places: {
    href: string;
    icon: React.ReactNode;
    name: string;
    on: boolean;
    count?: number;
  }[] = [];
  const add = (href: string, icon: React.ReactNode, name: string, count?: number) =>
    places.push({ href, icon, name, on: on(href), count: count || undefined });
  if (answer) add("/", <ListVideo />, "Queue", view?.window.length);
  if (answer) add("/quick", <Zap />, "Quick", view?.quick);
  if (review) add("/review", <Eye />, "Second look", view?.held ?? held.data?.length);
  if (watch) add("/fyi", <Megaphone />, "FYI", view?.fyi);
  if (watch) add("/record", <RotateCcwClock />, "Record");
  if (watch && answer) add(FAVORITES, <Star />, "Favorites");
  if (answer || review || watch) add("/hall", <Trophy />, "Hall of fame", hall.data?.length);
  if (answer || review || watch) {
    const unseen = maps.data?.reduce((sum, m) => sum + m.unseen, 0);
    add("/maps", <MapIcon />, "Maps", unseen);
  }
  for (const page of pages) add(`/p/${page.id}`, <FileText />, page.name);
  if (watch || answer || review) add("/settings", <Settings />, "Settings");
  return { places, view, answer, review, watch };
}

export function useMenuNotice(): boolean {
  // Both hooks run on every render: `a() || b()` would skip b's hooks once an update is ready.
  const update = useUpdateReady();
  const offer = useOfferWaiting();
  return update || offer;
}

/** The menu: from the bottom on the deck; from the right on the desk, with what is in front. */
export function MenuSheet({
  me,
  pages,
  desk,
}: {
  me: Me;
  pages: { id: string; name: string }[];
  desk?: boolean;
}) {
  const { menu, onScreen } = deckState.useValue();
  // Opened or closed by a key ("-", Esc): at once. By a click or a tap: from its edge.
  const instant = useChangedBy(menu) === "keyboard";
  const [location, navigate] = useLocation();
  const updated = useUpdateReady();
  const [putBack, setPutBack] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const { places, view, answer, review, watch } = usePlaces(me, pages);
  const projects = useProjects();
  const close = () => {
    setDeck({ menu: false });
    setPutBack(false);
  };

  // "-" opens the menu on the desk, wherever the page is; inside, it closes it.
  useKeys((event, inText) => {
    if (!desk || event.repeat || menu) return;
    const action = actionFor(event, { choices: 0, files: 0, inText, mode: "review" });
    if (action?.type !== "menu") return;
    event.preventDefault();
    setDeck({ menu: true, keys: false });
  });

  const held = view && (
    <Count n={view.held} label="held" sub={view.held ? "second look" : "none"} />
  );
  const counts = view && (
    <div
      className={cn(
        "grid gap-2 border-b border-line px-5 pt-1 pb-3.5",
        desk || view.paused > 0 ? "grid-cols-3" : "grid-cols-2",
      )}
    >
      {!desk && (
        <Count
          n={view.window.length}
          label="in front"
          sub={view.window.length ? "to answer" : "none"}
        />
      )}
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
            {held}
          </Link>
        ) : (
          held
        ))}
    </div>
  );

  return (
    <>
      {!desk && <MenuFab />}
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
          {updated && !desk && (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mx-5 mb-3 min-h-11 rounded-lg bg-key text-[15px] font-medium text-key-foreground shadow-[0_2px_6px_rgb(0_0_0/0.3)] active:brightness-90"
            >
              A new version is ready: reload
            </button>
          )}
          {desk && (
            <div className="flex flex-col empty:hidden">
              <PasskeyOffer deck />
              <FirstRun deck />
              {updated && (
                <DeckNotice
                  tone="plain"
                  action="Reload"
                  urgent
                  onAction={() => window.location.reload()}
                >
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
          {!desk && (
            <nav className="grid grid-cols-3 gap-2 border-b border-line px-4 py-3">
              {places.map((place) => (
                <Link
                  key={place.href}
                  href={place.href}
                  onClick={close}
                  aria-current={place.on ? "page" : undefined}
                  className={cn(
                    "relative flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-[10px] border bg-raised px-1 text-[13px] [&>svg]:size-5",
                    place.on ? "border-foreground/60" : "border-transparent [&>svg]:text-dim",
                  )}
                >
                  {place.icon}
                  <span className="max-w-full truncate">{place.name}</span>
                  {!!place.count && place.href !== "/" && (
                    <span className="absolute top-1.5 right-1.5 rounded-[3px] bg-foreground px-[5px] font-mono text-[11px] text-background tabular">
                      {place.count}
                    </span>
                  )}
                </Link>
              ))}
            </nav>
          )}
          {desk && view && view.window.length > 0 && (
            <section aria-label="In front" className="border-b border-line pb-1.5">
              <h2 className="flex items-baseline gap-2 px-5 pt-3 pb-1.5 text-xs font-semibold tracking-[0.08em] text-dim uppercase">
                In front
                <span className="ml-auto font-mono text-[13px] font-normal tracking-normal normal-case tabular">
                  {view.window.length}
                </span>
              </h2>
              <FrontList
                asks={view.window}
                current={location === "/" ? onScreen : null}
                choose={(id) => {
                  if (location !== "/") navigate("/");
                  setDeck({ focus: id });
                  close();
                }}
              />
            </section>
          )}
          {watch && (
            <Collapsible.Root
              open={desk || projectsOpen}
              onOpenChange={setProjectsOpen}
              render={<section aria-label="Projects" />}
              className="border-b border-line pb-1"
            >
              {/* On a phone the projects fold into this one row, under the places. */}
              <Collapsible.Trigger
                disabled={desk}
                className={cn(
                  "flex w-full items-baseline gap-2 px-5 pt-3 pb-2 text-left text-xs font-semibold tracking-[0.08em] text-dim uppercase",
                  !desk && "min-h-12 items-center pt-2",
                )}
              >
                Projects
                {!desk && projects.data && (
                  <span className="font-mono font-normal tracking-normal">
                    {projects.data.length}
                  </span>
                )}
                <span
                  className={cn(
                    "ml-auto text-[13px] font-normal tracking-normal normal-case",
                    view?.focus && "font-mono text-foreground",
                  )}
                >
                  {focusLabel(view?.focus ?? null)}
                </span>
                {!desk && <ChevronRight className="fold-chevron size-4 shrink-0 self-center" />}
              </Collapsible.Trigger>
              <Collapsible.Panel className="fold">
                <ProjectList answer={answer} deck={!desk} />
              </Collapsible.Panel>
            </Collapsible.Root>
          )}
          {/* On a phone the menu opens from the bottom right, so a second tap lands here: on
              plain words, never on Sign out, which sits at the other end. */}
          <div className="mt-1.5 flex min-h-11 items-center gap-3 border-t border-line px-5 pt-3 text-[13px] text-dim">
            {!me.open && (
              <button type="button" className="min-h-11 shrink-0 text-foreground" onClick={signOut}>
                Sign out
              </button>
            )}
            <span className="ml-auto min-w-0 truncate text-right">
              {me.open
                ? "On this machine, no sign-in needed"
                : `Signed in as ${me.session?.label ?? "this device"}`}
            </span>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** Mounted by the sheet portal only while the menu is open. Measure an actual
 * row so the list follows the theme's spacing and the browser's text size. */
function FrontList({
  asks,
  current,
  choose,
}: {
  asks: Ask[];
  current: number | null;
  choose: (id: number) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const icons = useProjectIcons();
  const [focused, setFocused] = useState<number | null>(null);
  const [box, setBox] = useState({ top: 0, height: 900, row: 40 });
  const listId = useId();
  const [showAll, setShowAll] = useState(false);
  const large = asks.length > 40;
  const virtual = large && !showAll;
  useLayoutEffect(() => {
    const element = list.current;
    const sheet = element?.closest<HTMLElement>('[data-slot="sheet-content"]');
    if (!virtual || !element || !sheet) return;
    const measure = () => {
      const row = element.firstElementChild?.getBoundingClientRect().height;
      if (!row) return;
      const offset = sheet.getBoundingClientRect().top - element.getBoundingClientRect().top;
      const top = Math.floor(offset / row) * row;
      const height = sheet.clientHeight;
      setBox((old) =>
        old.top === top && old.height === height && old.row === row ? old : { top, height, row },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(sheet);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    // Offers and the expandable list above this one can move it without scrolling.
    for (const child of sheet.children) observer.observe(child);
    sheet.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      sheet.removeEventListener("scroll", measure);
    };
  }, [virtual, asks.length]);

  const rows = virtual
    ? menuRows(
        asks.length,
        box.top,
        box.height,
        box.row,
        asks.findIndex((ask) => ask.id === focused),
        asks.findIndex((ask) => ask.id === current),
      )
    : asks.map((_, index) => index);
  return (
    <>
      {large && (
        <button
          type="button"
          aria-controls={listId}
          aria-pressed={showAll}
          onClick={() => setShowAll((all) => !all)}
          className="flex min-h-10 w-full items-center gap-2 px-5 text-left text-sm text-dim hover:bg-raised/60 aria-pressed:text-foreground"
        >
          Show all questions
          {showAll && <Check className="size-4" aria-hidden />}
        </button>
      )}
      <ul
        id={listId}
        ref={list}
        className="relative"
        style={virtual ? { height: asks.length * box.row } : undefined}
      >
        {rows.map((index) => {
          const ask = asks[index]!;
          const on = current === ask.id;
          return (
            <li
              key={ask.id}
              aria-posinset={index + 1}
              aria-setsize={asks.length}
              className={virtual ? "absolute inset-x-0" : undefined}
              style={virtual ? { top: index * box.row } : undefined}
            >
              <button
                type="button"
                onClick={() => choose(ask.id)}
                onFocus={() => setFocused(ask.id)}
                aria-current={on ? "true" : undefined}
                title={ask.question}
                className={cn(
                  "flex min-h-10 w-full items-center gap-2.5 px-5 text-left text-sm",
                  on ? "bg-raised text-foreground" : "hover:bg-raised/60",
                )}
              >
                <span className="w-9 shrink-0 font-mono text-xs text-dim tabular">#{ask.id}</span>
                <ProjectMark project={ask.project} url={icons.get(ask.project)} />
                <span className="min-w-0 flex-1 truncate">{ask.question}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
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
