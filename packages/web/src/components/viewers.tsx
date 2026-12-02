// The built-in viewers: clip, picture, sound, page, and a plain file. Each one
// with a clock joins the ask's transport, so every file plays in step (R2).
import type { Playback } from "@showby/plugin";
import type { Ask, TakeFile } from "@showby/protocol";
import { cn } from "cn";
import { useEffect, useRef, useState } from "react";
import { bytes } from "@/lib/format";
import { useSize } from "@/lib/use-layout";
import { peaks as measurePeaks, type Peak } from "@/lib/waveform";
import { Waiting } from "./waiting";

export interface ViewerProps {
  ask: Ask;
  file: TakeFile;
  url: string;
  playback: Playback;
  focused: boolean;
  /** Pictures: a click opens the full-size view. */
  onOpen?: () => void;
  /** The real length of a clip or sound, once known. */
  onDuration?: (seconds: number) => void;
  /** The natural size of a clip or picture, once known, so the stage can hug it. */
  onShape?: (width: number, height: number) => void;
  /** Pages: draw the page this many CSS pixels wide and scale it to fit. */
  pageWidth?: number;
  /** A clip or sound waits for data to play on (`waiting`), or plays on again. */
  onStall?: (waiting: boolean) => void;
}

/** The media events that say it waits for data, and the ones that say it no longer does. */
function stallHandlers(onStall?: (waiting: boolean) => void) {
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

/** A media element as a member of the transport. */
function mediaMember(element: HTMLMediaElement) {
  return {
    get duration() {
      return Number.isFinite(element.duration) ? element.duration : 0;
    },
    get time() {
      return element.currentTime;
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

/** Join the transport once the element knows its length. */
function useJoin(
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
      if (leave) return;
      if (Number.isFinite(element.duration)) report.current?.(element.duration);
      leave = playback.join(mediaMember(element));
    };
    if (element.readyState >= 1) ready();
    else element.addEventListener("loadedmetadata", ready);
    return () => {
      element.removeEventListener("loadedmetadata", ready);
      leave?.();
    };
  }, [ref, playback]);
}

function Unplayable({ file, url }: { file: TakeFile; url: string }) {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-2 p-4 text-center text-dim">
      <p>This browser cannot play {file.name}.</p>
      <a className="text-foreground underline" href={url} download={file.name}>
        Download it
      </a>
    </div>
  );
}

export function ClipViewer({
  file,
  url,
  playback,
  focused,
  onDuration,
  onShape,
  onStall,
}: ViewerProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useJoin(ref, playback, onDuration);
  if (failed) return <Unplayable file={file} url={url} />;
  return (
    <video
      ref={ref}
      src={url}
      muted={!focused}
      playsInline
      preload="auto"
      {...stallHandlers(onStall)}
      onError={() => setFailed(true)}
      onLoadedMetadata={(event) =>
        reportShape(event.currentTarget.videoWidth, event.currentTarget.videoHeight, onShape)
      }
      onClick={() => (playback.playing ? playback.pause() : playback.play())}
      className="size-full object-scale-down"
    />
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

export function SoundViewer({ file, url, playback, focused, onDuration, onStall }: ViewerProps) {
  const audio = useRef<HTMLAudioElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const [wave, setWave] = useState<Peak[] | null>(null);
  const [failed, setFailed] = useState(false);
  useJoin(audio, playback, onDuration);

  useEffect(() => {
    let alive = true;
    setWave(null);
    void (async () => {
      try {
        const data = await (await fetch(url)).arrayBuffer();
        const decoded = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(data);
        const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) =>
          decoded.getChannelData(i),
        );
        if (alive) setWave(measurePeaks(channels, 2000));
      } catch {
        if (alive) setWave([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [url]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !wave || size.width === 0) return;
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
  }, [wave, size, playback]);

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
        preload="auto"
        {...stallHandlers(onStall)}
        onError={() => setFailed(true)}
      />
      {failed ? (
        <Unplayable file={file} url={url} />
      ) : (
        <div ref={box} className="relative min-h-24 flex-1">
          {wave === null && (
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

/**
 * A page's frame. Chrome draws the page's scrollbar track over the frame's own
 * background, not the page's, so that is the stage's neutral grey, under the
 * thin grey thumb the server gives the page (FRAME_STYLE). The frame is dark
 * so a page that sets no background still shows on white, as in a tab: a page
 * whose colour scheme differs from its frame's is drawn on its own canvas.
 */
const FRAME = "border-0 bg-stage [color-scheme:dark]";

/**
 * A page take in a sandbox. Clicking into it sends keys to the page, which is
 * how the person uses it on purpose; when the pointer leaves it, focus comes
 * back so every answer works by keyboard again (R4).
 */
export function PageViewer({ file, url, pageWidth }: ViewerProps) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [inside, setInside] = useState(false);
  const room = useSize(box);
  // Drawn at the width the page was made for, then scaled down to the stage.
  const scale = pageWidth && room.width > 0 ? Math.min(1, room.width / pageWidth) : 1;

  useEffect(() => {
    // The window blurs when focus moves into the frame.
    const check = () =>
      setTimeout(() => setInside(!!frame.current && document.activeElement === frame.current));
    window.addEventListener("blur", check);
    window.addEventListener("focus", check);
    return () => {
      window.removeEventListener("blur", check);
      window.removeEventListener("focus", check);
    };
  }, []);

  useEffect(() => {
    if (!inside) return;
    // The page sees no pointer events while the pointer is over the frame, so
    // the first one it sees means the pointer has left it.
    const giveBack = (event: PointerEvent) => {
      if (event.target === frame.current) return;
      if (document.activeElement === frame.current) box.current?.focus({ preventScroll: true });
      setInside(false);
    };
    document.addEventListener("pointermove", giveBack);
    return () => document.removeEventListener("pointermove", giveBack);
  }, [inside]);

  return (
    <div ref={box} tabIndex={-1} className="flex size-full flex-col outline-none">
      {pageWidth ? (
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <iframe
            ref={frame}
            src={url}
            title={file.label ?? file.name}
            sandbox="allow-scripts"
            className={cn(FRAME, "absolute top-0 left-0 origin-top-left")}
            style={{
              width: pageWidth,
              height: room.height > 0 ? room.height / scale : "100%",
              transform: `scale(${scale})`,
            }}
          />
        </div>
      ) : (
        <iframe
          ref={frame}
          src={url}
          title={file.label ?? file.name}
          sandbox="allow-scripts"
          className={cn(FRAME, "min-h-0 w-full flex-1")}
        />
      )}
      {inside && (
        <p role="status" className="shrink-0 bg-surface px-2 py-1 text-xs text-dim">
          Keys go to this page now. Move the pointer off it to answer by keyboard.
        </p>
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

/** The built-in view of a file, by kind; anything unknown is a plain file. */
export function BuiltinViewer(props: ViewerProps) {
  switch (props.file.kind) {
    case "clip":
      return <ClipViewer {...props} />;
    case "picture":
      return <PictureViewer {...props} />;
    case "sound":
      return <SoundViewer {...props} />;
    case "page":
      return <PageViewer {...props} />;
    default:
      return <FileViewer {...props} />;
  }
}
