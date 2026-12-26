// How far a page in its frame has come, over it until it is whole: in the middle while nothing of it
// shows, then a strip at the foot. It never takes a press, but for "Try again".
import type { PageProgress } from "@showby/protocol";
import { cn } from "cn";
import { useEffect, useState } from "react";
import { bytes } from "@/lib/format";
import { useDelayed } from "@/lib/use-motion";

/** With nothing new for this long, the person is told what to do. */
export const STALL_MS = 15_000;

export function loadingWords(progress: PageProgress | null): string {
  if (!progress || progress.total === 0) return "Loading the page…";
  if (progress.unit === "bytes")
    return `Loading the page: ${bytes(progress.done)} of ${bytes(progress.total)}`;
  return `Loading the page: ${progress.done} of ${progress.total} pictures`;
}

export function PageLoading({
  progress,
  waits = false,
  onRetry,
}: {
  progress: PageProgress | null;
  /** Another page loads first. */
  waits?: boolean;
  onRetry: () => void;
}) {
  const shown = useDelayed(true);
  const [stalled, setStalled] = useState(false);
  const done = progress?.done;
  const painted = progress?.painted ?? false;
  useEffect(() => {
    setStalled(false);
    if (waits) return;
    const timer = setTimeout(() => setStalled(true), STALL_MS);
    return () => clearTimeout(timer);
  }, [done, painted, waits]);
  if (!shown) return null;
  if (waits) {
    return (
      <p className="wait-in absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-dim">
        This page loads after the one before it.
      </p>
    );
  }
  const part = progress && progress.total > 0 ? progress.done / progress.total : 0;
  return (
    <div
      className={cn(
        "wait-in pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center text-center text-sm",
        // Until something of it shows, over the white a frame draws, which a dark theme would glare with.
        painted ? "bg-surface/90" : "top-0 justify-center gap-3 bg-stage p-6",
      )}
    >
      <div
        role="progressbar"
        aria-label="Loading the page"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={part > 0 ? Math.round(part * 100) : undefined}
        className={cn("h-1 overflow-hidden bg-line", painted ? "w-full" : "w-48 rounded-full")}
      >
        <div className="h-full bg-foreground" style={{ width: `${part * 100}%` }} />
      </div>
      <p className={cn("tabular text-dim", painted && "px-3 py-1.5 text-xs")}>
        {loadingWords(progress)}
      </p>
      {stalled && <Retry onRetry={onRetry}>Nothing new has come for a while.</Retry>}
    </div>
  );
}

export function PageFailed({ reason, onRetry }: { reason: string; onRetry: () => void }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-stage p-6 text-center">
      <p>This page did not load.</p>
      <Retry onRetry={onRetry}>{reason}</Retry>
    </div>
  );
}

function Retry({ children, onRetry }: { children: React.ReactNode; onRetry: () => void }) {
  return (
    <div className="pointer-events-auto flex flex-col items-center gap-3 pb-3">
      <p className="text-dim">{children}</p>
      <button
        type="button"
        onClick={onRetry}
        className="min-h-11 rounded-lg border border-line bg-raised px-4 text-foreground"
      >
        Try again
      </button>
    </div>
  );
}
