import { type Ask, PATHS } from "@showby/protocol";
import { cn } from "cn";
import { Download, Maximize, Pause, Play, Repeat } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { knownShapes, rememberShape } from "@/lib/ahead";
import { useDelayed } from "@/lib/use-motion";
import { PluginViewer } from "@/plugins";
import { client, fileUrl } from "@/lib/client";
import { playhead } from "@/lib/format";
import { canFullScreen, enterFullScreen } from "@/lib/full-screen";
import { KEYS } from "@/lib/keys";
import type { Transport } from "@/lib/playback";
import { Key } from "./key";
import { BuiltinViewer } from "./viewers";

// Re-renders on every change of the transport. The snapshot is its version, not its time: the
// time moves on its own while playing, and a snapshot that changes between two reads makes
// React re-render forever.
export function useTransportState(transport: Transport) {
  return useSyncExternalStore(
    (listener) => transport.subscribe(listener),
    () => transport.version,
  );
}

/** The shapes of an ask's files: those learned while it waited next, then as each loads. */
export function useShapes(ask: Ask) {
  const [shapes, setShapes] = useState(() => knownShapes(ask, client.fileUrl));
  const onShape = (at: number, width: number, height: number) => {
    rememberShape(fileUrl(ask, at), { width, height });
    setShapes((current) =>
      current[at]?.width === width && current[at]?.height === height
        ? current
        : { ...current, [at]: { width, height } },
    );
  };
  return [shapes, onShape] as const;
}

/** A file's name on screen; a label that only repeats its choice letter gives way to the name. */
export function fileTitle(ask: Ask, index: number) {
  const file = ask.files[index]!;
  const choice = ask.choices.findIndex((c) => c.file === index);
  const title = file.label ?? (choice >= 0 ? ask.choices[choice]!.label : file.name);
  return choice >= 0 && title === String.fromCharCode(65 + choice) ? file.name : title;
}

/** Saves an ask's file as it was sent: the same bytes, under its own name. The link is the
 * page's own address, so the browser keeps the name and saves rather than opens. */
export function DownloadLink({
  ask,
  index,
  className,
  icon = "size-4",
}: {
  ask: Ask;
  index: number;
  className?: string;
  icon?: string;
}) {
  const file = ask.files[index];
  if (!file) return null;
  const saved = savedAs(ask, index);
  const label = `Download ${saved.name}`;
  return (
    <a
      href={saved.url}
      download={saved.name}
      aria-label={label}
      title={`${label} (${KEYS.download})`}
      className={cn("flex shrink-0 items-center justify-center", className)}
    >
      <Download className={icon} />
    </a>
  );
}

/** A file downloads as it is; a page of several files, as a zip of them all. */
function savedAs(ask: Ask, index: number): { url: string; name: string } {
  const file = ask.files[index]!;
  const url = fileUrl(ask, index);
  if (!file.parts) return { url, name: file.name };
  return { url: PATHS.zip(url), name: `${file.name.replace(/\.html?$/i, "")}.zip` };
}

/** A page over the whole screen, where the browser can: beside Download wherever a page is shown. */
export function FullScreenButton({
  ask,
  index,
  className,
  icon = "size-4",
}: {
  ask: Ask;
  index: number;
  className?: string;
  icon?: string;
}) {
  if (ask.files[index]?.kind !== "page" || !canFullScreen()) return null;
  return (
    <button
      type="button"
      onClick={() => enterFullScreen(fileUrl(ask, index))}
      aria-label="Full screen"
      title={`Full screen (${KEYS.fullScreen})`}
      className={cn("flex shrink-0 items-center justify-center", className)}
    >
      <Maximize className={icon} />
    </button>
  );
}

/** Whether an ask's keys sheet lists full screen. */
export const hasFullScreen = (ask: Ask) =>
  canFullScreen() && ask.files.some((file) => file.kind === "page");

/** The download key: the same link, pressed. */
export function downloadFile(ask: Ask, index: number) {
  const file = ask.files[index];
  if (!file) return false;
  const link = document.createElement("a");
  const saved = savedAs(ask, index);
  link.href = saved.url;
  link.download = saved.name;
  link.click();
  return true;
}

/**
 * A press that picks a file, and held down shows that file until the finger lifts (onHold). The
 * same handlers serve the desk's tabs and a phone's strip of thumbnails.
 */
function useHoldToPeek(onSelect: (index: number) => void, onHold?: (index: number | null) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (index: number, current: boolean) => ({
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === "Enter" && !current) {
        event.preventDefault();
        event.stopPropagation();
        onSelect(index);
      }
    },
    onClick: (event: React.MouseEvent) => {
      if (!held.current || event.detail === 0) onSelect(index);
      held.current = false;
    },
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      held.current = false;
      if (!onHold || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        held.current = true;
        onHold(index);
      }, 250);
    },
    onContextMenu: onHold ? (event: React.MouseEvent) => event.preventDefault() : undefined,
    onLostPointerCapture: () => {
      clearTimeout(timer.current);
      if (held.current) onHold?.(null);
    },
  });
}

/** Keeps the selected one of a row that scrolls sideways in view. */
function useInView(selected: number) {
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const tab = active.current;
    const strip = tab?.parentElement;
    if (!tab || !strip || strip.scrollWidth <= strip.clientWidth) return;
    const bounds = strip.getBoundingClientRect();
    const { left, right } = tab.getBoundingClientRect();
    strip.scrollLeft += Math.min(0, left - bounds.left) + Math.max(0, right - bounds.right);
  }, [selected]);
  return active;
}

/** The desk's tabs, one per file. */
export function FileTabs({
  ask,
  selected,
  onSelect,
  onHold,
}: {
  ask: Ask;
  selected: number;
  onSelect: (index: number) => void;
  onHold?: (index: number | null) => void;
}) {
  const active = useInView(selected);
  const press = useHoldToPeek(onSelect, onHold);
  return (
    <div
      role="tablist"
      aria-label="Files"
      className="flex min-w-0 max-w-full shrink gap-1 overflow-x-auto"
    >
      {ask.files.map((_, index) => {
        const title = fileTitle(ask, index);
        const current = selected === index;
        return (
          <button
            key={index}
            ref={current ? active : undefined}
            type="button"
            role="tab"
            aria-selected={current}
            title={title}
            className={cn(
              "flex min-h-8 shrink-0 select-none items-center gap-2 border-b-2 px-2 text-sm",
              current
                ? "border-foreground text-foreground"
                : "border-transparent text-dim hover:text-foreground",
            )}
            {...press(index, current)}
          >
            <span className="font-mono text-xs">{index + 1}</span>
            <span className="max-w-48 truncate">{title}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * A phone's way between files that are not the choices: a row of thumbnails, the one on screen
 * ringed. Holding one shows that file until the finger lifts.
 */
export function FileStrip({
  ask,
  selected,
  onSelect,
  onHold,
  thumb,
}: {
  ask: Ask;
  selected: number;
  onSelect: (index: number) => void;
  onHold?: (index: number | null) => void;
  /** Draws one file's thumbnail. */
  thumb: (index: number) => React.ReactNode;
}) {
  const active = useInView(selected);
  const press = useHoldToPeek(onSelect, onHold);
  return (
    <div
      role="tablist"
      aria-label="Files"
      className="flex shrink-0 gap-3 overflow-x-auto px-4 pt-1 pb-3"
    >
      {ask.files.map((_, index) => {
        const current = selected === index;
        return (
          <button
            key={index}
            ref={current ? active : undefined}
            type="button"
            role="tab"
            aria-selected={current}
            aria-label={`${index + 1}, ${fileTitle(ask, index)}`}
            title={fileTitle(ask, index)}
            className="flex shrink-0 touch-manipulation select-none p-0.5"
            {...press(index, current)}
          >
            <span
              className={cn(
                "flex rounded-[3px] ring-offset-2 ring-offset-background",
                current ? "ring-2 ring-foreground" : "opacity-70",
              )}
            >
              {thumb(index)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function FileView({
  ask,
  index,
  transport,
  focused,
  visible = true,
  offScreen = false,
  onOpen,
  onDuration,
  onShape,
  pageWidth,
}: {
  ask: Ask;
  index: number;
  transport: Transport;
  focused: boolean;
  visible?: boolean;
  /** Another file of the ask is on screen, not this one. */
  offScreen?: boolean;
  onOpen?: () => void;
  onDuration?: (index: number, seconds: number) => void;
  onShape?: (index: number, width: number, height: number) => void;
  pageWidth?: number;
}) {
  const file = ask.files[index]!;
  const url = fileUrl(ask, index);
  // This view's own key in the transport's set of stalled members.
  const self = useRef({});
  useEffect(() => () => transport.stall(self.current, false), [transport]);
  const settled = useSyncExternalStore(
    (listener) => transport.subscribe(listener),
    () => transport.settled,
    () => false,
  );
  return (
    <PluginViewer
      ask={ask}
      file={file}
      url={url}
      playback={transport}
      focused={focused}
      fallback={
        <BuiltinViewer
          key={url}
          ask={ask}
          file={file}
          url={url}
          playback={transport}
          focused={focused}
          visible={visible}
          waits={offScreen && !settled}
          onWhole={offScreen ? undefined : () => transport.settle()}
          onOpen={onOpen}
          onDuration={onDuration ? (seconds) => onDuration(index, seconds) : undefined}
          onShape={onShape ? (width, height) => onShape(index, width, height) : undefined}
          onStall={(waiting) => transport.stall(self.current, waiting)}
          pageWidth={pageWidth}
        />
      }
    />
  );
}

const BUFFERING_MS = 400;

/** Words, never a spinner: nothing loops while a take is on screen. */
export function Buffering({ transport }: { transport: Transport }) {
  useTransportState(transport);
  const shown = useDelayed(transport.stalled, BUFFERING_MS);
  return shown ? <span className="font-sans text-dim"> buffering</span> : null;
}

export function Scrubber({
  transport,
  deck,
  className,
}: {
  transport: Transport;
  deck?: boolean;
  className: string;
}) {
  const { time, duration } = transport;
  const share = `${(duration > 0 ? Math.min(1, time / duration) : 0) * 100}%`;
  const scrub = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    transport.seek(((event.clientX - rect.left) / rect.width) * duration);
  };
  return (
    <div
      role="slider"
      aria-label="Playhead"
      aria-valuemin={0}
      aria-valuemax={duration}
      aria-valuenow={time}
      tabIndex={-1}
      className={cn("relative touch-none", className)}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        scrub(event);
      }}
      onPointerMove={(event) => {
        if (event.buttons) scrub(event);
      }}
    >
      <div
        className={cn(
          "absolute inset-x-0 top-1/2 bg-line",
          deck ? "h-0.5 -translate-y-1/2" : "h-px",
        )}
      />
      <div
        className={cn(
          "absolute top-1/2 left-0 h-0.5 -translate-y-1/2",
          deck ? "bg-dim" : "bg-foreground",
        )}
        style={{ width: share }}
      />
      <div
        className={cn(
          "absolute w-0.5 bg-key",
          deck ? "top-1/2 h-4 -translate-y-1/2" : "top-1 bottom-1",
        )}
        style={{ left: share }}
      />
    </div>
  );
}

export function TransportBar({ transport }: { transport: Transport }) {
  useTransportState(transport);
  const { playing, time, duration, rate, loop } = transport;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
      <button
        type="button"
        onClick={() => transport.toggle()}
        className="flex items-center gap-2"
        aria-label={playing ? "Pause" : "Play"}
      >
        <Key next>{KEYS.playPause}</Key>
        {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
      </button>
      <span className="font-mono text-dim tabular">
        <span className="text-foreground">{playhead(time)}</span> / {playhead(duration)}
        <Buffering transport={transport} />
      </span>
      <Scrubber transport={transport} className="h-6 min-w-32 flex-1 cursor-pointer" />
      <button
        type="button"
        className="flex items-center gap-1.5 text-dim hover:text-foreground"
        onClick={() => transport.setRate(rate === 1 ? 0.5 : 1)}
      >
        <span className="font-mono text-foreground tabular">{rate}×</span>
      </button>
      <button
        type="button"
        className={cn("flex items-center gap-1.5", loop ? "text-foreground" : "text-dim")}
        onClick={() => transport.setLoop(!loop)}
        aria-pressed={loop}
      >
        <Repeat className="size-3.5" />
        {loop ? "loop" : "once"}
      </button>
    </div>
  );
}
