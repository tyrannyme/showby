import { PAGE_SANDBOX } from "@showby/protocol";
import { cn } from "cn";
import { Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { pageRuns, pageRunsKnown } from "@/lib/page-runs";
import { useSize } from "@/lib/use-layout";
import type { ViewerProps } from "./viewers";

// Chrome draws a page's scrollbar track in the frame's background: the stage's grey, under the
// thumb the server gives the page (FRAME_STYLE). Dark, so a page that sets no background shows
// on white, as in a tab: a page whose scheme differs from its frame's gets its own canvas.
const FRAME = "border-0 bg-stage [color-scheme:dark]";

/** A page take in a sandbox. One to read opens at once. One that runs, such as a game, waits for the
 * person to start it, and is gone again once it leaves the screen, since nothing outside a frame can
 * pause what is in it. Keys go to it once clicked into; the pointer leaving gives them back.
 * Over the whole screen (lib/full-screen.ts) it has the keys until Escape. */
export default function PageViewer({ file, url, pageWidth, visible = true }: ViewerProps) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [inside, setInside] = useState(false);
  const [whole, setWhole] = useState(false);
  const [runs, setRuns] = useState(() => pageRunsKnown(url));
  const [started, setStarted] = useState(false);
  useEffect(() => {
    let here = true;
    void pageRuns(url).then((now) => here && setRuns(now));
    return () => void (here = false);
  }, [url]);
  // Also when Showby shows another of its pages, which keeps this one mounted but hidden.
  useEffect(() => {
    if (visible) return () => setStarted(false);
  }, [visible]);
  // Started by hand, it has the keys at once.
  useEffect(() => {
    if (started) frame.current?.focus();
  }, [started]);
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
    const element = box.current!;
    // Both ways: the page has the keys as it opens, and Showby has them once Escape closes it.
    const changed = () => {
      const now = document.fullscreenElement === element;
      setWhole(now);
      if (now) {
        // Asking for the whole screen starts one that waits.
        setStarted(true);
        frame.current?.focus();
      } else element.focus({ preventScroll: true });
    };
    element.addEventListener("fullscreenchange", changed);
    return () => element.removeEventListener("fullscreenchange", changed);
  }, []);

  useEffect(() => {
    // Over the whole screen there is nowhere to leave to, only the strips beside a narrow page.
    if (!inside || whole) return;
    // The page sees no pointer events while the pointer is over the frame, so
    // the first one it sees means the pointer has left it.
    const giveBack = (event: PointerEvent) => {
      if (event.target === frame.current) return;
      if (document.activeElement === frame.current) box.current?.focus({ preventScroll: true });
      setInside(false);
    };
    document.addEventListener("pointermove", giveBack);
    return () => document.removeEventListener("pointermove", giveBack);
  }, [inside, whole]);

  const wait = (
    <button
      type="button"
      data-start-page={url}
      onClick={() => setStarted(true)}
      aria-label={`Start ${file.label ?? file.name}`}
      className="group flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-3 outline-offset-[-4px]"
    >
      <span className="flex size-16 items-center justify-center rounded-full bg-raised group-hover:bg-line">
        <Play className="ml-0.5 size-7 fill-current" />
      </span>
      <span className="max-w-[80%] truncate text-sm text-dim">{file.label ?? file.name}</span>
    </button>
  );
  const iframe = (
    <iframe
      ref={frame}
      src={url}
      title={file.label ?? file.name}
      sandbox={PAGE_SANDBOX}
      // A game's pad. Said outright, since a browser may keep it from a frame of another origin.
      // One started by hand may sound at once. In any other a click starts it, never the page alone.
      allow={runs ? "gamepad; autoplay" : "gamepad"}
      className={cn(FRAME, pageWidth ? "absolute top-0 origin-top-left" : "min-h-0 w-full flex-1")}
      style={
        pageWidth
          ? {
              left: Math.max(0, (room.width - pageWidth) / 2),
              width: pageWidth,
              height: room.height > 0 ? room.height / scale : "100%",
              transform: `scale(${scale})`,
            }
          : undefined
      }
    />
  );
  return (
    <div
      ref={box}
      tabIndex={-1}
      // Full screen finds the page here.
      data-stage-page={url}
      // A press beside a narrow page never sends the next keys to the answers behind it.
      onFocus={(event) => {
        if (event.target === box.current && document.fullscreenElement === box.current)
          frame.current?.focus();
      }}
      className="flex size-full flex-col bg-stage outline-none"
    >
      {runs === undefined ? null : runs && !started ? (
        wait
      ) : pageWidth ? (
        <div className="relative min-h-0 flex-1 overflow-hidden">{iframe}</div>
      ) : (
        iframe
      )}
      {inside && !whole && (
        <p role="status" className="shrink-0 bg-surface px-2 py-1 text-xs text-dim">
          Keys go to this page now. Move the pointer off it to answer by keyboard.
        </p>
      )}
    </div>
  );
}
