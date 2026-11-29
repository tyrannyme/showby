// What every take shares: one transport per ask, which every file with a
// clock follows (R2), one file's view, and the transport bar of the full-size view.
import type { Ask } from "@showby/protocol";
import { cn } from "cn";
import { Pause, Play, Repeat } from "lucide-react";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useDelayed } from "@/lib/use-motion";
import { PluginViewer } from "@/plugins";
import { client } from "@/lib/client";
import { playhead } from "@/lib/format";
import { KEYS } from "@/lib/keys";
import { Transport } from "@/lib/playback";
import type { Layout } from "@/lib/queue-view";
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

/** A file's name on screen; a label that only repeats its choice letter gives way to the name. */
export function fileTitle(ask: Ask, index: number) {
  const file = ask.files[index]!;
  const choice = ask.choices.findIndex((c) => c.file === index);
  const title = file.label ?? (choice >= 0 ? ask.choices[choice]!.label : file.name);
  return choice >= 0 && title === String.fromCharCode(65 + choice) ? file.name : title;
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
  // This view's own key in the transport's set of stalled members.
  const self = useRef({});
  useEffect(() => () => transport.stall(self.current, false), [transport]);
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
          onStall={(waiting) => transport.stall(self.current, waiting)}
          pageWidth={pageWidth}
        />
      }
    />
  );
}

/** A clip that has waited for data this long says so. */
const BUFFERING_MS = 400;

/**
 * "buffering", beside the transport's time, while a clip has waited for data
 * for over 400 ms. Words, at once, in the dim colour: never a spinner, since
 * nothing loops while a take is on screen.
 */
export function Buffering({ transport }: { transport: Transport }) {
  useTransportState(transport);
  const shown = useDelayed(transport.stalled, BUFFERING_MS);
  return shown ? <span className="font-sans text-dim"> buffering</span> : null;
}

/** Play, the playhead, a scrubber, rate, loop and the layout switch; only Space drawn as a key. */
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
            <Buffering transport={transport} />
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
        </>
      )}
      {files > 1 && (
        <button
          type="button"
          className="flex items-center gap-1.5 text-dim hover:text-foreground"
          onClick={onLayout}
        >
          <span className={layout === "side" ? "text-foreground" : ""}>side by side</span>/
          <span className={layout === "flip" ? "text-foreground" : ""}>flip</span>
        </button>
      )}
      {children}
    </div>
  );
}
