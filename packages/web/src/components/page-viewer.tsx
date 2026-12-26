import { PAGE_SANDBOX, type PageProgress } from "@showby/protocol";
import { cn } from "cn";
import { Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { forgetPage, openPage, openPageKnown, progressIn } from "@/lib/page-open";
import { pageTurns, type Turn } from "@/lib/page-turns";
import { useSize } from "@/lib/use-layout";
import { PageFailed, PageLoading } from "./page-loading";
import type { ViewerProps } from "./viewers";

// Chrome draws a page's scrollbar track in the frame's background: the stage's grey, under the
// thumb the server gives the page (FRAME_STYLE). Dark, so a page that sets no background shows
// on white, as in a tab: a page whose scheme differs from its frame's gets its own canvas.
const FRAME = "border-0 bg-stage [color-scheme:dark]";

const WHOLE: PageProgress = { state: "ready", painted: true, unit: "files", done: 0, total: 0 };

/** Whether this page may load yet, and a way to say it has. One the person started never waits. */
function useTurn(box: React.RefObject<HTMLElement | null>, wants: boolean, now: boolean) {
  // Drawn without a browser, as in a test, nothing is off screen.
  const [may, setMay] = useState(typeof IntersectionObserver === "undefined");
  const turn = useRef<Turn | null>(null);
  useEffect(() => {
    if (!wants) return;
    const { top, bottom } = box.current!.getBoundingClientRect();
    const mine: Turn = {
      onScreen: bottom > 0 && top < window.innerHeight,
      go: () => setMay(true),
    };
    turn.current = mine;
    pageTurns.wait(mine, now);
    const watch = new IntersectionObserver((entries) => {
      mine.onScreen = entries.at(-1)!.isIntersecting;
      pageTurns.moved();
    });
    watch.observe(box.current!);
    return () => {
      watch.disconnect();
      pageTurns.over(mine);
      turn.current = null;
      setMay(false);
    };
  }, [box, wants, now]);
  const over = useCallback(() => {
    if (turn.current) pageTurns.over(turn.current);
  }, []);
  return [may && wants, over] as const;
}

/** A page take in a sandbox. One to read opens at once. One that runs, such as a game, waits for the
 * person to start it, and is gone again once it leaves the screen, since nothing outside a frame can
 * pause what is in it. Keys go to it once clicked into; the pointer leaving gives them back.
 * Over the whole screen (lib/full-screen.ts) it has the keys until Escape. The page on screen loads
 * before the others (lib/page-turns.ts), and what it still waits for is said over it. */
export default function PageViewer({ file, url, pageWidth, visible = true }: ViewerProps) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [inside, setInside] = useState(false);
  const [whole, setWhole] = useState(false);
  const [page, setPage] = useState(() => openPageKnown(url));
  const [started, setStarted] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [progress, setProgress] = useState<PageProgress | null>(null);
  // Counts the tries, so the next one is a frame of its own.
  const [attempt, setAttempt] = useState(0);
  const runs = page?.runs;
  useEffect(() => {
    let here = true;
    openPage(url).then(
      (now) => here && setPage(now),
      (error: Error) => here && setProblem(error.message),
    );
    return () => void (here = false);
  }, [url, attempt]);
  const retry = () => {
    forgetPage(url);
    setProblem(null);
    setProgress(null);
    setPage(undefined);
    setAttempt((count) => count + 1);
  };

  const wants = !!page && problem === null && (!runs || started);
  const [mayLoad, over] = useTurn(box, wants, started);
  // Started by hand, it has the keys at once.
  useEffect(() => {
    if (started && mayLoad) frame.current?.focus();
  }, [started, mayLoad]);
  useEffect(() => {
    if (!mayLoad) setProgress(null);
    const heard = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const now = progressIn(event.data);
      if (!now) return;
      if (now.state === "failed") setProblem("The connection was lost before all of it came.");
      if (now.state !== "loading") over();
      setProgress((before) => (JSON.stringify(before) === JSON.stringify(now) ? before : now));
    };
    window.addEventListener("message", heard);
    return () => window.removeEventListener("message", heard);
  }, [mayLoad, over]);
  // Also when Showby shows another of its pages, which keeps this one mounted but hidden.
  useEffect(() => {
    if (visible) return () => setStarted(false);
  }, [visible]);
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
  const loaded = () => {
    over();
    // Its own word comes within moments. A page that has none, such as one in UTF-16, is whole now.
    setTimeout(() => setProgress((now) => now ?? { ...WHOLE }), 1000);
  };
  const iframe = page && (
    <iframe
      key={attempt}
      ref={frame}
      src={page.url}
      onLoad={loaded}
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
      {runs && !started ? (
        wait
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {mayLoad && iframe}
          {problem !== null ? (
            <PageFailed reason={problem} onRetry={retry} />
          ) : (
            progress?.state !== "ready" && (
              <PageLoading progress={progress} waits={wants && !mayLoad} onRetry={retry} />
            )
          )}
        </div>
      )}
      {inside && !whole && (
        <p role="status" className="shrink-0 bg-surface px-2 py-1 text-xs text-dim">
          Keys go to this page now. Move the pointer off it to answer by keyboard.
        </p>
      )}
    </div>
  );
}
