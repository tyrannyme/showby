import type { Ask } from "@showby/protocol";
import { cn } from "cn";
import { Pause, Play, Repeat } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { playhead, relative } from "@/lib/format";
import { actionFor, choiceKey, keySheet, KEYS, type SheetContext } from "@/lib/keys";
import { deskColumn, paneGrid } from "@/lib/layout";
import type { Transport } from "@/lib/playback";
import { lanePath } from "@/lib/projects";
import { hasClock } from "@/lib/queue-view";
import { useSize } from "@/lib/use-layout";
import { motionMs } from "@/lib/motion";
import { useChangedBy, usePresence } from "@/lib/use-motion";
import { defaultAspect, setDeck, useDeckState } from "./deck";
import { Key } from "./key";
import { ProjectIcon } from "./project-icon";
import { useKeys, type StageState } from "./stage";
import { Buffering, FileTabs, FileView, Scrubber, useShapes, useTransportState } from "./take";

function subscribeWidth(listener: () => void) {
  addEventListener("resize", listener);
  return () => removeEventListener("resize", listener);
}

export function useColumnWidth(): number {
  return useSyncExternalStore(
    subscribeWidth,
    () => deskColumn(innerWidth),
    () => deskColumn(1440),
  );
}

export function DeskFrame({ take, column }: { take: React.ReactNode; column: React.ReactNode }) {
  const width = useColumnWidth();
  return (
    <div className="flex min-h-0 flex-1">
      <section aria-label="The take" className="flex min-w-0 flex-1 flex-col">
        {take}
      </section>
      <aside
        aria-label="The ask"
        className="flex shrink-0 flex-col border-l border-line bg-surface"
        style={{ width }}
      >
        {column}
      </aside>
    </div>
  );
}

export function ColumnTop({
  children,
  right,
}: {
  children?: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <div className="flex h-12 shrink-0 items-center pr-3 pl-1">
      {children}
      {right !== undefined && (
        <span className="ml-auto truncate pl-2 text-xs text-dim">{right}</span>
      )}
    </div>
  );
}

export function ColumnQuestion({
  ask,
  id,
  children,
}: {
  ask: Ask;
  id?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="px-5 pt-3.5">
      <div className="flex min-w-0 items-center gap-2.5 text-xs whitespace-nowrap text-dim">
        {id && <span className="font-mono text-foreground tabular">#{ask.id}</span>}
        <span className="flex min-w-0 items-center gap-1.5">
          <ProjectIcon project={ask.project} size={16} />
          <span className="truncate font-mono">{lanePath(ask)}</span>
        </span>
        <span className="shrink-0">{relative(ask.queuedAt)}</span>
      </div>
      <h1 className="mt-1.5 text-[21px] leading-[1.3] font-medium break-words">{ask.question}</h1>
      {ask.note && <p className="mt-1.5 leading-[1.45] text-dim">{ask.note}</p>}
      {children}
    </div>
  );
}

/** An answer or an action as a full-width row in the column, its key as a key. */
export function DeskRow({
  k,
  children,
  onClick,
  disabled,
  icon,
  next,
  tall,
  className,
  pressed,
}: {
  k: string;
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  icon?: React.ReactNode;
  /** The key in the accent: what the keyboard does next. */
  next?: boolean;
  tall?: boolean;
  className?: string;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-pressed={pressed ? "" : undefined}
      className={cn(
        "answer press flex w-full min-w-0 items-center gap-3 rounded-lg border border-line px-3 text-left text-[15px] hover:border-dim disabled:cursor-progress",
        tall ? "min-h-[52px]" : "min-h-11",
        "bg-raised text-foreground",
        className,
      )}
    >
      <Key next={next} className="h-6 min-w-6 text-xs">
        {k}
      </Key>
      {icon && <span className="-ml-1 shrink-0 text-dim [&>svg]:size-4">{icon}</span>}
      <span className="min-w-0 truncate">{children}</span>
    </button>
  );
}

/** "? all keys" and the sheet it opens. `instead` takes the line's place, at the same height. */
export function KeysFoot({
  context,
  instead,
}: {
  context: SheetContext;
  instead?: React.ReactNode;
}) {
  const open = useDeckState().keys;
  // Opened or closed with "?" or Esc: at once. With a click: out of its corner.
  const instant = useChangedBy(open) === "keyboard";
  const sheet = usePresence(open, instant ? 0 : motionMs("fast"));
  const toggle = () => setDeck({ keys: !open });
  useKeys((event, inText) => {
    if (event.repeat) return;
    const action = actionFor(event, { ...context, inText });
    if (action?.type === "keys") {
      event.preventDefault();
      toggle();
    } else if (open && event.key === "Escape" && !inText) {
      event.preventDefault();
      setDeck({ keys: false });
    }
  });
  // A page that goes leaves the sheet closed.
  useEffect(() => () => setDeck({ keys: false }), []);
  const line =
    "mx-auto mt-0.5 flex h-6 shrink-0 items-center px-1 text-xs text-dim pointer-coarse:hidden";
  return (
    <>
      {instead ? (
        <div className={cn(line, "whitespace-nowrap")}>{instead}</div>
      ) : (
        <button
          type="button"
          data-keys-toggle=""
          aria-expanded={open}
          onClick={toggle}
          className={cn(line, "gap-1.5 hover:text-foreground")}
        >
          <Key className={cn(open && "border-foreground bg-foreground text-background")}>
            {KEYS.keys}
          </Key>
          all keys
        </button>
      )}
      {sheet.mounted && (
        <KeysSheet
          context={context}
          instant={instant}
          leaving={sheet.leaving}
          onClose={() => setDeck({ keys: false })}
        />
      )}
    </>
  );
}

function KeysSheet({
  context,
  instant,
  leaving,
  onClose,
}: {
  context: SheetContext;
  instant: boolean;
  leaving: boolean;
  onClose: () => void;
}) {
  const column = useColumnWidth();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (leaving) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (box.current?.contains(target) || target?.closest("[data-keys-toggle]")) return;
      onClose();
    };
    addEventListener("pointerdown", away);
    return () => removeEventListener("pointerdown", away);
  }, [onClose, leaving]);
  const groups = keySheet(context);
  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Keys"
      aria-hidden={leaving || undefined}
      data-instant={instant ? "" : undefined}
      data-leaving={leaving ? "" : undefined}
      className="keys-sheet fixed bottom-4 z-40 max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-md border border-line bg-raised px-[18px] py-4 text-[13px] shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
      style={{ right: column - 8, width: `min(560px, calc(100vw - ${column + 8}px))` }}
    >
      <div className="mb-3 flex items-baseline">
        <span className="font-medium">Keys</span>
        <span className="ml-auto text-xs text-dim">Esc or ? to close</span>
      </div>
      <div className="grid grid-cols-2 gap-x-6 gap-y-3.5">
        {groups.map((group) => (
          <section key={group.title}>
            <h2 className="mb-1.5 text-[11px] tracking-[0.07em] text-dim uppercase">
              {group.title}
            </h2>
            {group.rows.map((row) => (
              <div key={row.what} className="flex min-h-[26px] items-center gap-2.5">
                <span className="flex w-[92px] shrink-0 flex-wrap items-center gap-1">
                  {row.keys.map((k) => (
                    <Key key={k} next={row.answer}>
                      {k}
                    </Key>
                  ))}
                </span>
                <span className="min-w-0">{row.what}</span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

/** The letter a file goes by: its choice's, or its number. */
function tabLetter(ask: Ask, index: number): string {
  const choice = ask.choices.findIndex((each) => each.file === index);
  return choice >= 0 ? choiceKey(choice) : String(index + 1);
}

const LABEL = 26;
const GAP = 10;

export function DeskTake(props: {
  stage: StageState;
  onDuration?: (index: number, seconds: number) => void;
}) {
  if (props.stage.ask.files.length === 0) return <NoFiles ask={props.stage.ask} />;
  return <DeskTakeFiles {...props} />;
}

function NoFiles({ ask }: { ask: Ask }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-stage px-10 text-center">
      <p className="max-w-[36ch] text-2xl leading-snug text-balance">{ask.question}</p>
      <p className="text-sm text-dim">
        {ask.kind === "fyi" ? "Nothing to answer." : "No files: answer from the words alone."}
      </p>
    </div>
  );
}

function DeskTakeFiles({
  stage,
  onDuration,
}: {
  stage: StageState;
  onDuration?: (index: number, seconds: number) => void;
}) {
  const { ask, transport } = stage;
  const room = useRef<HTMLDivElement>(null);
  const size = useSize(room);
  const [shapes, onShape] = useShapes(ask);
  const n = ask.files.length;
  const several = n > 1;
  const side = several && stage.layout === "side";
  const clocked = ask.files.some((file) => hasClock(file.kind));

  const aspectOf = (index: number) => {
    const known = shapes[index];
    const kind = ask.files[index]!.kind;
    if (known && (kind === "clip" || kind === "picture")) return known.width / known.height;
    return defaultAspect(kind);
  };
  const grid = side
    ? paneGrid(
        size,
        ask.files.map((_, index) => aspectOf(index)),
        { gap: GAP, label: LABEL },
      )
    : { cols: 1, rows: 1 };
  const rest = n % grid.cols;
  const lastRowStart = rest === 0 ? n : n - rest;

  const view = (index: number) => (
    <FileView
      ask={ask}
      index={index}
      transport={transport}
      focused={index === stage.focus && stage.full === null}
      onOpen={() => stage.openFull(index)}
      onDuration={onDuration}
      onShape={onShape}
    />
  );
  const letter = (index: number, on: boolean, onClick: () => void) => (
    <button
      key={index}
      type="button"
      onClick={onClick}
      aria-label={`File ${index + 1}${on ? ", on screen" : ""}`}
      className={cn(
        "flex h-[26px] min-w-5 items-center font-mono text-[13px] font-medium",
        on ? "text-foreground" : "text-dim hover:text-foreground",
      )}
    >
      {tabLetter(ask, index)}
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 pt-4 pr-4 pb-4 pl-5">
      {several && !side && <FileTabs ask={ask} selected={stage.focus} onSelect={stage.setFocus} />}
      <div
        ref={room}
        className="grid min-h-0 flex-1"
        style={
          side
            ? {
                gap: GAP,
                gridTemplateColumns: `repeat(${grid.cols * 2}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${grid.rows}, minmax(0, 1fr))`,
              }
            : undefined
        }
      >
        {ask.files.map((_, index) => {
          if (!side) {
            return (
              <div
                key={index}
                className={cn(
                  "relative min-h-0 min-w-0 bg-stage [grid-area:1/1]",
                  index !== stage.focus && "invisible",
                )}
              >
                {view(index)}
              </div>
            );
          }
          // A short last row sits centred: its first pane starts half a pane in per pane missing.
          const start = index === lastRowStart && rest > 0 ? grid.cols - rest + 1 : undefined;
          return (
            <div
              key={index}
              className="flex min-h-0 min-w-0 flex-col"
              style={{ gridColumn: start ? `${start} / span 2` : "span 2" }}
            >
              {letter(index, index === stage.focus, () => stage.setFocus(index))}
              <div
                className="relative min-h-0 flex-1 bg-stage"
                onPointerDown={() => stage.setFocus(index)}
              >
                {view(index)}
              </div>
            </div>
          );
        })}
      </div>
      {clocked && <DeskTransport transport={transport} />}
    </div>
  );
}

function DeskTransport({ transport }: { transport: Transport }) {
  useTransportState(transport);
  const { playing, time, duration, loop } = transport;
  return (
    <div className="flex h-8 shrink-0 items-center gap-3.5 text-xs">
      <button
        type="button"
        onClick={() => transport.toggle()}
        aria-label={playing ? "Pause" : "Play"}
        className="flex items-center gap-2"
      >
        <Key>{KEYS.playPause}</Key>
        {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
      </button>
      <Scrubber transport={transport} className="h-6 min-w-20 flex-1 cursor-pointer outline-none" />
      <span className="shrink-0 font-mono tabular">
        {playhead(time)}
        <span className="text-dim"> / {playhead(duration)}</span>
        <Buffering transport={transport} />
      </span>
      <button
        type="button"
        aria-label={loop ? "Looping; play once" : "Playing once; loop"}
        aria-pressed={loop}
        onClick={() => transport.setLoop(!loop)}
        className={cn(
          "shrink-0",
          loop ? "text-dim hover:text-foreground" : "text-dim/40 hover:text-dim",
        )}
      >
        <Repeat className="size-4" />
      </button>
    </div>
  );
}
