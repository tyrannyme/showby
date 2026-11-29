// A take at full size: one file, or several side by side or flipped in place
// (R2), all following one transport.
import type { Ask } from "@showby/protocol";
import { cn } from "cn";
import { Maximize2, Pause, Play, Repeat } from "lucide-react";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { PluginViewer } from "@/plugins";
import { client } from "@/lib/client";
import { clock, playhead } from "@/lib/format";
import { KEYS } from "@/lib/keys";
import { Transport } from "@/lib/playback";
import type { Layout } from "@/lib/queue-view";
import { hasFullView } from "@/lib/zoom";
import { Key } from "./key";
import { BuiltinViewer } from "./viewers";

/** One transport per ask, disposed when the ask leaves the screen. */
export function useTransport(askId: number | undefined): Transport {
  const transport = useMemo(() => new Transport(), [askId]);
  useEffect(() => () => transport.dispose(), [transport]);
  return transport;
}

/**
 * Re-render on every change of the transport. The snapshot is its version, not
 * its time: the time moves on its own while playing, and a snapshot that
 * changes between two reads makes React re-render forever.
 */
export function useTransportState(transport: Transport) {
  return useSyncExternalStore(
    (listener) => transport.subscribe(listener),
    () => transport.version,
  );
}

export interface TakeProps {
  ask: Ask;
  transport: Transport;
  layout: Layout;
  focus: number;
  onFocus: (index: number) => void;
  /** The file open in the full-size view, if any: the take under it stays quiet. */
  full: number | null;
  onFull: (index: number) => void;
  onDuration?: (index: number, seconds: number) => void;
  className?: string;
}

/** A file's name on screen; a label that only repeats its choice letter gives way to the name. */
export function fileTitle(ask: Ask, index: number) {
  const file = ask.files[index]!;
  const choice = ask.choices.findIndex((c) => c.file === index);
  const title = file.label ?? (choice >= 0 ? ask.choices[choice]!.label : file.name);
  return choice >= 0 && title === String.fromCharCode(65 + choice) ? file.name : title;
}

function FileHead({
  ask,
  index,
  focused,
  several,
  onFocus,
  onFull,
  compact,
}: {
  ask: Ask;
  index: number;
  focused: boolean;
  several: boolean;
  compact?: boolean;
  onFocus: () => void;
  onFull: () => void;
}) {
  const file = ask.files[index]!;
  const choice = ask.choices.findIndex((c) => c.file === index);
  const title = fileTitle(ask, index);
  return (
    <div className="flex h-8 min-w-0 items-center gap-2 px-1 text-xs">
      <button type="button" onClick={onFocus} className="flex min-w-0 items-center gap-2">
        {several && <Key next={focused}>{index + 1}</Key>}
        {choice >= 0 && (
          <span className="font-mono text-dim">{String.fromCharCode(65 + choice)}</span>
        )}
        <span className={cn("truncate", focused ? "text-foreground" : "text-dim")}>{title}</span>
        {title !== file.name && !compact && (
          <span className="hidden truncate text-dim sm:inline">{file.name}</span>
        )}
      </button>
      <span className="ml-auto flex shrink-0 items-center gap-2 pl-2 font-mono text-dim tabular">
        {hasFullView(file.kind) && (
          <button
            type="button"
            onClick={onFull}
            className="flex items-center gap-1.5 hover:text-foreground"
            aria-label={`Show ${title} full size`}
          >
            {focused && <Key>{KEYS.full}</Key>}
            <Maximize2 className="size-3.5" />
            {!compact && <span className="font-sans">full size</span>}
          </button>
        )}
        {!compact && file.duration !== undefined && <span>{clock(file.duration)}</span>}
        {!compact && <span>{file.kind}</span>}
      </span>
    </div>
  );
}

/** One file of a take: a plugin's viewer for its kind when one is on, else the built-in one. */
export function FileView({
  ask,
  index,
  transport,
  focused,
  onOpen,
  onDuration,
  onShape,
  pageWidth,
}: {
  ask: Ask;
  index: number;
  transport: Transport;
  focused: boolean;
  /** A click on a picture opens it full size. */
  onOpen?: () => void;
  onDuration?: (index: number, seconds: number) => void;
  onShape?: (index: number, width: number, height: number) => void;
  pageWidth?: number;
}) {
  const file = ask.files[index]!;
  const url = client.fileUrl(ask.id, index);
  return (
    <PluginViewer
      ask={ask}
      file={file}
      url={url}
      playback={transport}
      focused={focused}
      fallback={
        <BuiltinViewer
          ask={ask}
          file={file}
          url={url}
          playback={transport}
          focused={focused}
          onOpen={onOpen}
          onDuration={onDuration ? (seconds) => onDuration(index, seconds) : undefined}
          onShape={onShape ? (width, height) => onShape(index, width, height) : undefined}
          pageWidth={pageWidth}
        />
      }
    />
  );
}

export function Take(props: TakeProps) {
  const { ask, transport, layout, focus, onFocus, full, onFull, onDuration } = props;
  const several = ask.files.length > 1;
  const viewer = (index: number) => (
    <FileView
      ask={ask}
      index={index}
      transport={transport}
      focused={index === focus && full === null}
      onOpen={() => onFull(index)}
      onDuration={onDuration}
    />
  );

  if (layout === "flip" && several) {
    return (
      <div className={cn("flex min-h-0 flex-col", props.className)}>
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {ask.files.map((_, index) => (
            <div
              key={index}
              className={cn(
                "min-w-0 border-b-2",
                index === focus ? "border-key" : "border-transparent",
              )}
            >
              <FileHead
                ask={ask}
                index={index}
                focused={index === focus}
                several
                compact
                onFocus={() => onFocus(index)}
                onFull={() => onFull(index)}
              />
            </div>
          ))}
        </div>
        <div className="grid min-h-[40vh] flex-1 bg-stage md:min-h-0">
          {ask.files.map((_, index) => (
            <div
              key={index}
              className={cn("relative min-h-0 [grid-area:1/1]", index !== focus && "invisible")}
            >
              {viewer(index)}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const count = ask.files.length;
  return (
    <div
      className={cn(
        "grid min-h-0 gap-x-2 gap-y-1",
        count === 2 && "md:grid-cols-2",
        count === 3 && "md:grid-cols-2 lg:grid-cols-3",
        count >= 4 && "md:grid-cols-2 xl:grid-cols-3",
        props.className,
      )}
      style={{ gridAutoRows: "minmax(0, 1fr)" }}
    >
      {ask.files.map((_, index) => (
        <div key={index} className="flex min-h-0 min-w-0 flex-col">
          <FileHead
            ask={ask}
            index={index}
            focused={index === focus}
            several={several}
            onFocus={() => onFocus(index)}
            onFull={() => onFull(index)}
          />
          <div
            className="relative min-h-[40vh] flex-1 bg-stage md:min-h-0"
            onPointerDown={() => onFocus(index)}
          >
            {viewer(index)}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Play, the playhead, a scrubber, rate, loop and the layout switch. */
export function TransportBar({
  transport,
  files,
  layout,
  onLayout,
  children,
}: {
  transport: Transport;
  files: number;
  layout: Layout;
  onLayout: () => void;
  children?: React.ReactNode;
}) {
  useTransportState(transport);
  const bar = useRef<HTMLDivElement>(null);
  const { playing, time, duration, rate, loop } = transport;
  const hasClock = duration > 0;
  const scrub = (event: React.PointerEvent) => {
    const rect = bar.current!.getBoundingClientRect();
    transport.seek(((event.clientX - rect.left) / rect.width) * duration);
  };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
      {hasClock && (
        <>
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
          </span>
          <div
            ref={bar}
            role="slider"
            aria-label="Playhead"
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={time}
            tabIndex={-1}
            className="relative h-6 min-w-32 flex-1 cursor-pointer touch-none"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              scrub(event);
            }}
            onPointerMove={(event) => {
              if (event.buttons) scrub(event);
            }}
          >
            <div className="absolute inset-x-0 top-1/2 h-px bg-line" />
            <div
              className="absolute top-1/2 left-0 h-0.5 -translate-y-1/2 bg-foreground"
              style={{ width: `${(time / duration) * 100}%` }}
            />
            <div
              className="absolute top-1 bottom-1 w-0.5 bg-key"
              style={{ left: `${(time / duration) * 100}%` }}
            />
          </div>
          <span className="hidden items-center gap-1.5 text-dim sm:flex pointer-coarse:hidden">
            <Key>{KEYS.seekBack}</Key>
            <Key>{KEYS.seekForward}</Key>
            seek
            <Key>{KEYS.stepBack}</Key>
            <Key>{KEYS.stepForward}</Key>
            frame
          </span>
          <button
            type="button"
            className="flex items-center gap-1.5 text-dim hover:text-foreground"
            onClick={() => transport.setRate(rate === 1 ? 0.5 : 1)}
          >
            <Key>{KEYS.slower}</Key>
            <span className="font-mono text-foreground tabular">{rate}×</span>
            <Key>{KEYS.faster}</Key>
          </button>
          <button
            type="button"
            className={cn("flex items-center gap-1.5", loop ? "text-foreground" : "text-dim")}
            onClick={() => transport.setLoop(!loop)}
            aria-pressed={loop}
          >
            <Key>{KEYS.loop}</Key>
            <Repeat className="size-3.5" />
            {loop ? "loop" : "once"}
          </button>
        </>
      )}
      {files > 1 && (
        <button
          type="button"
          className="flex items-center gap-1.5 text-dim hover:text-foreground"
          onClick={onLayout}
        >
          <Key>{KEYS.layout}</Key>
          <span className={layout === "side" ? "text-foreground" : ""}>side by side</span>/
          <span className={layout === "flip" ? "text-foreground" : ""}>flip</span>
        </button>
      )}
      {children}
    </div>
  );
}
