import type { Playback } from "@showby/plugin";
import type { Ask, TakeFile } from "@showby/protocol";
import { cn } from "cn";
import { useEffect, useRef, useState } from "react";
import { bytes } from "@/lib/format";
import { useSize } from "@/lib/use-layout";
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
  /** Off screen, while the clip on screen is still coming: it neither loads nor plays yet. */
  waits?: boolean;
  /** The clip has come whole. */
  onWhole?: () => void;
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

/** `known` is the length read when the file was sent, for the time before the element knows it;
 * one nobody knows is endless, so it can still be started. */
export function mediaMember(element: HTMLMediaElement, playback: Playback, known?: number) {
  return {
    get duration() {
      return Number.isFinite(element.duration) ? element.duration : (known ?? Infinity);
    },
    get time() {
      return element.currentTime;
    },
    // Only the file in focus is unmuted, so the transport follows the one heard.
    get audible() {
      return !element.muted;
    },
    play() {
      element.play().catch((error: unknown) => {
        // A browser that wants a tap first: back to Play, never "playing" with nothing moving. One
        // nobody hears only sits out.
        if ((error as Error).name === "NotAllowedError" && !element.muted) playback.pause();
      });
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

const NO_MEDIA = { current: null };

/** The element is one of the transport's players from the moment it is on the page, loaded or not:
 * Safari plays a clip only when asked within the tap itself, never once it has loaded. */
export function useJoin(
  ref: React.RefObject<HTMLMediaElement | null>,
  playback: Playback,
  known: number | undefined,
  onDuration?: (seconds: number) => void,
) {
  const report = useRef(onDuration);
  report.current = onDuration;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const member = mediaMember(element, playback, known);
    let leave = playback.join(member);
    const ready = () => {
      if (Number.isFinite(element.duration)) report.current?.(element.duration);
      // Its length is known now, and a parked element that got its source back lost its rate.
      // One already playing goes on as it is.
      if (playback.playing) return member.setRate(playback.rate);
      leave();
      leave = playback.join(member);
    };
    if (element.readyState >= 1) ready();
    element.addEventListener("loadedmetadata", ready);
    return () => {
      element.removeEventListener("loadedmetadata", ready);
      leave();
    };
  }, [ref, playback, known]);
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
  onDuration,
  onShape,
  onStall,
  waits,
  onWhole,
}: ViewerProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useJoin(waits ? NO_MEDIA : ref, playback, file.duration, onDuration);
  useParkedMedia(ref);
  const pixels = useClipPixels(ref);
  if (failed) return <Unplayable file={file} url={url} />;
  return (
    <div className="relative size-full">
      <video
        ref={ref}
        src={url}
        poster={file.poster ? `${url}/poster` : undefined}
        muted={!focused}
        playsInline
        preload={waits ? "metadata" : "auto"}
        onProgress={(event) => {
          const { buffered, duration } = event.currentTarget;
          if (buffered.length === 1 && buffered.end(0) >= duration - 0.1) onWhole?.();
        }}
        {...stallHandlers(onStall)}
        onError={() => {
          // A parked video, its source let go, errs too; only a source that fails is unplayable.
          if (ref.current?.getAttribute("src")) setFailed(true);
        }}
        onLoadedMetadata={(event) => {
          const { videoWidth: width, videoHeight: height } = event.currentTarget;
          // Safari plays only the sound of a clip whose pictures it cannot decode.
          if (width === 0) setFailed(true);
          else reportShape(width, height, onShape);
        }}
        onClick={() => (playback.playing ? playback.pause() : playback.play())}
        className="size-full"
        style={pixels}
      />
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
  useJoin(audio, playback, file.duration, onDuration);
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
