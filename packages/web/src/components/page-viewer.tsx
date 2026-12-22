import { PAGE_SANDBOX } from "@showby/protocol";
import { cn } from "cn";
import { useEffect, useRef, useState } from "react";
import { useSize } from "@/lib/use-layout";
import type { ViewerProps } from "./viewers";

// Chrome draws a page's scrollbar track in the frame's background: the stage's grey, under the
// thumb the server gives the page (FRAME_STYLE). Dark, so a page that sets no background shows
// on white, as in a tab: a page whose scheme differs from its frame's gets its own canvas.
const FRAME = "border-0 bg-stage [color-scheme:dark]";

/** A page take in a sandbox. Keys go to it once clicked into; the pointer leaving gives them back.
 * Over the whole screen (lib/full-screen.ts) it has the keys until Escape. */
export default function PageViewer({ file, url, pageWidth }: ViewerProps) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [inside, setInside] = useState(false);
  const [whole, setWhole] = useState(false);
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
      if (now) frame.current?.focus();
      else element.focus({ preventScroll: true });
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

  const iframe = (
    <iframe
      ref={frame}
      src={url}
      title={file.label ?? file.name}
      sandbox={PAGE_SANDBOX}
      // A game's pad. Said outright, since a browser may keep it from a frame of another origin.
      // Sound needs nothing: a click in the page starts it, and `autoplay` would let it start alone.
      allow="gamepad"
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
      {pageWidth ? <div className="relative min-h-0 flex-1 overflow-hidden">{iframe}</div> : iframe}
      {inside && !whole && (
        <p role="status" className="shrink-0 bg-surface px-2 py-1 text-xs text-dim">
          Keys go to this page now. Move the pointer off it to answer by keyboard.
        </p>
      )}
    </div>
  );
}
