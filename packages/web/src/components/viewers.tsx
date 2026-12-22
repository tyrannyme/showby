import type { Playback } from "@showby/plugin";
import type { Ask, TakeFile } from "@showby/protocol";
import { cn } from "cn";
import { useEffect, useRef, useState } from "react";
import { bytes } from "@/lib/format";
import { useSize } from "@/lib/use-layout";
import { useWholeClip } from "@/lib/whole-clip";
import { useParkedMedia } from "@/lib/media-park";
import { drawsWaveform, loadWaveform, type Peak } from "@/lib/waveform";
import { fitScale } from "@/lib/zoom";
import { lazyView, LoadBoundary } from "./load-boundary";
import { Waiting } from "./waiting";

export interface ViewerProps {
  ask: Ask;
  file: TakeFile;
  url: string;
  playback: Playback;
  focused: boolean;
  visible: boolean;
  onOpen?: () => void;
  onDuration?: (seconds: number) => void;
  onShape?: (width: number, height: number) => void;
  /** Pages: draw the page this many CSS pixels wide and scale it to fit. */
  pageWidth?: number;
  onStall?: (waiting: boolean) => void;
}

export function stallHandlers(onStall?: (waiting: boolean) => void) {
  if (!onStall) return {};
  const on = () => onStall(true);
  const off = () => onStall(false);
  return {
    onWaiting: on,
    onPlaying: off,
    onCanPlay: off,
    onSeeked: off,
    onPause: off,
    onEmptied: off,
  };
}

function reportShape(width: number, height: number, onShape?: ViewerProps["onShape"]) {
  if (onShape && width > 0 && height > 0) onShape(width, height);
}

function mediaMember(element: HTMLMediaElement) {
  return {
    get duration() {
      return Number.isFinite(element.duration) ? element.duration : 0;
    },
    get time() {
      return element.currentTime;
    },
    // Only the file in focus is unmuted, so the transport follows the one heard.
    get audible() {
      return !element.muted;
    },
    play() {
      void element.play().catch(() => {});
    },
    pause() {
      element.pause();
    },
    seek(seconds: number) {
      if (Math.abs(element.currentTime - seconds) > 0.001) element.currentTime = seconds;
    },
    setRate(rate: number) {
      element.playbackRate = rate;
    },
  };
}

export function useJoin(
  ref: React.RefObject<HTMLMediaElement | null>,
  playback: Playback,
  onDuration?: (seconds: number) => void,
) {
  const report = useRef(onDuration);
  report.current = onDuration;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let leave: (() => void) | undefined;
    const ready = () => {
      // Again when a parked element gets its source back: its length is known anew.
      leave?.();
      if (Number.isFinite(element.duration)) report.current?.(element.duration);
      leave = playback.join(mediaMember(element));
    };
    if (element.readyState >= 1) ready();
    element.addEventListener("loadedmetadata", ready);
    return () => {
      element.removeEventListener("loadedmetadata", ready);
      leave?.();
    };
  }, [ref, playback]);
}

export function Unplayable({ file, url }: { file: TakeFile; url: string }) {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-2 p-4 text-center text-dim">
      <p>This browser cannot play {file.name}.</p>
      <a className="text-foreground underline" href={url} download={file.name}>
        Download it
      </a>
    </div>
  );
}

/** A clip fills its box; drawn larger than its own size, it keeps its pixels sharp. Most clips
 * are small game captures, and a smoothed pixel hides what the person must judge. */
export function useClipPixels(ref: React.RefObject<HTMLVideoElement | null>): React.CSSProperties {
  const box = useSize(ref);
  const [own, setOwn] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => setOwn({ width: element.videoWidth, height: element.videoHeight });
    read();
    element.addEventListener("loadedmetadata", read);
    return () => element.removeEventListener("loadedmetadata", read);
  }, [ref]);
  const blownUp = own.width > 0 && fitScale(box, { ...own, fill: true }) > 1;
  return { objectFit: "contain", imageRendering: blownUp ? "pixelated" : undefined };
}

export function ClipViewer({
  file,
  url,
  playback,
  focused,
  visible,
  onDuration,
  onShape,
  onStall,
}: ViewerProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useJoin(ref, playback, onDuration);
  useParkedMedia(ref);
  const pixels = useClipPixels(ref);
  // Fetched whole when small enough, so it never waits on the server range by range.
  const { src, progress } = useWholeClip(url, file);
  if (failed) return <Unplayable file={file} url={url} />;
  return (
    <div className="relative size-full">
      <video
        ref={ref}
        src={src}
        poster={file.poster ? `${url}/poster` : undefined}
        muted={!focused}
        playsInline
        preload={visible ? "auto" : "metadata"}
        {...stallHandlers(onStall)}
        onError={() => {
          // A video with no source yet errs too; only a source that fails is unplayable.
          if (ref.current?.getAttribute("src")) setFailed(true);
        }}
        onLoadedMetadata={(event) =>
          reportShape(event.currentTarget.videoWidth, event.currentTarget.videoHeight, onShape)
        }
        onClick={() => (playback.playing ? playback.pause() : playback.play())}
        className="size-full"
        style={pixels}
      />
      {src === undefined && (
        <div
          role="progressbar"
          aria-label={`Loading ${file.name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/40"
        >
          <div
            className="h-full bg-key transition-[width] duration-150"
            style={{ width: `${Math.max(2, progress * 100)}%` }}
          />
        </div>
      )}
    </div>
  );
}

export function PictureViewer({ file, url, onOpen, onShape }: ViewerProps) {
  return (
    <img
      src={url}
      // The full-size view finds the picture here, to grow from it and go back to it.
      data-stage-picture={url}
      alt={file.label ?? file.name}
      className={cn("size-full object-scale-down", onOpen && "cursor-zoom-in")}
      draggable={false}
      onClick={onOpen}
      onLoad={(event) =>
        reportShape(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight, onShape)
      }
    />
  );
}

function readVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function SoundViewer({
  file,
  url,
  playback,
  focused,
  visible,
  onDuration,
  onStall,
}: ViewerProps) {
  const audio = useRef<HTMLAudioElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const [wave, setWave] = useState<Peak[] | null>(null);
  const [failed, setFailed] = useState(false);
  useJoin(audio, playback, onDuration);
  useParkedMedia(audio);
  // A long sound decodes to hundreds of MB of samples, enough to end a phone's tab.
  const [longSound, setLongSound] = useState<string>();
  const drawn = drawsWaveform(file) && longSound !== url;
  const read = drawn && visible && wave === null;

  useEffect(() => {
    if (!read || !audio.current) return;
    const stop = new AbortController();
    void loadWaveform(url, audio.current, stop.signal).then(
      (samples) => {
        if (stop.signal.aborted) return;
        if (samples === null) setLongSound(url);
        else setWave(samples);
      },
      () => {
        if (!stop.signal.aborted) setWave([]);
      },
    );
    return () => stop.abort();
  }, [url, read]);

  useEffect(() => {
    const element = canvas.current;
    if (!visible || !element || !wave || size.width === 0) return;
    const draw = () => {
      const ratio = devicePixelRatio || 1;
      const width = Math.round(size.width * ratio);
      const height = Math.round(size.height * ratio);
      if (element.width !== width) element.width = width;
      if (element.height !== height) element.height = height;
      const context = element.getContext("2d");
      if (!context) return;
      const length =
        audio.current && Number.isFinite(audio.current.duration) ? audio.current.duration : 0;
      const played = length > 0 ? Math.min(1, playback.time / length) : 0;
      const middle = height / 2;
      context.clearRect(0, 0, width, height);
      context.fillStyle = readVar("--line");
      context.fillRect(0, middle, width, Math.max(1, ratio));
      const step = Math.max(1, Math.round(2 * ratio));
      const fore = readVar("--foreground");
      const dim = readVar("--dim");
      for (let x = 0; x < width; x += step) {
        const peak = wave[Math.floor((x / width) * wave.length)];
        if (!peak) continue;
        const top = middle - peak.max * middle * 0.95;
        const bottom = middle - peak.min * middle * 0.95;
        context.fillStyle = x / width < played ? fore : dim;
        context.fillRect(x, top, Math.max(1, step - ratio), Math.max(ratio, bottom - top));
      }
      context.fillStyle = readVar("--accent");
      context.fillRect(Math.round(played * width), 0, Math.max(1, Math.round(ratio * 1.5)), height);
    };
    draw();
    return playback.subscribe(draw);
  }, [wave, size, playback, visible]);

  const scrub = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const length = audio.current?.duration;
    if (!length || !Number.isFinite(length)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    playback.seek(((event.clientX - rect.left) / rect.width) * length);
  };

  return (
    <div className="flex size-full flex-col">
      <audio
        ref={audio}
        src={url}
        muted={!focused}
        preload={visible ? "auto" : "metadata"}
        {...stallHandlers(onStall)}
        onError={(event) => {
          // Parked off screen, it has no source; only a source that fails is unplayable.
          if (event.currentTarget.getAttribute("src")) setFailed(true);
        }}
      />
      {failed ? (
        <Unplayable file={file} url={url} />
      ) : (
        <div ref={box} className="relative min-h-24 flex-1">
          {!drawn && (
            <p className="absolute inset-0 flex items-center justify-center text-dim">
              No waveform for a sound this long; it still plays.
            </p>
          )}
          {drawn && wave === null && (
            <Waiting className="absolute inset-0 flex items-center justify-center text-dim">
              Reading the sound…
            </Waiting>
          )}
          {wave?.length === 0 && (
            <p className="absolute inset-0 flex items-center justify-center text-dim">
              No waveform for this sound; it still plays.
            </p>
          )}
          <canvas
            ref={canvas}
            aria-label={`Waveform of ${file.name}; click to move the playhead`}
            className="absolute inset-0 size-full cursor-pointer touch-none"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              scrub(event);
            }}
            onPointerMove={(event) => {
              if (event.buttons) scrub(event);
            }}
          />
        </div>
      )}
    </div>
  );
}

export function FileViewer({ file, url }: ViewerProps) {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-base break-all">{file.name}</p>
      <p className="font-mono text-xs text-dim tabular">
        {file.mime} · {bytes(file.size)}
      </p>
      <a
        className="rounded-md border border-line bg-raised px-3 py-1.5 hover:bg-surface"
        href={url}
        download={file.name}
      >
        Download
      </a>
    </div>
  );
}

const VIEWERS: Record<string, (props: ViewerProps) => React.ReactNode> = {
  clip: ClipViewer,
  picture: PictureViewer,
  sound: SoundViewer,
  page: lazyView(() => import("./page-viewer")),
};

export function BuiltinViewer(props: ViewerProps) {
  // Clocks join the transport from the start. Pages and pictures in other tabs
  // wait for their first showing, then stay mounted across comparisons.
  const [seen, setSeen] = useState(props.visible);
  if (props.visible && !seen) setSeen(true);
  if (!seen && (props.file.kind === "page" || props.file.kind === "picture")) return null;
  const Viewer = VIEWERS[props.file.kind] ?? FileViewer;
  return (
    <LoadBoundary file={props.file.name}>
      <Viewer {...props} />
    </LoadBoundary>
  );
}
