import { cn } from "cn";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/** How long "Copied" stays on screen. */
const SHOWN_MS = 1600;

/** An ask's "#12": a tap copies the number, and a small line over the page says so. */
export function AskId({ id, className }: { id: number; className?: string }) {
  const [said, setSaid] = useState<{ words: string; at: number } | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <>
      <button
        type="button"
        aria-label={`Copy ask number ${id}`}
        title="Copy the number"
        onClick={(event) => {
          // A row or a take under it must not take the tap as its own.
          event.stopPropagation();
          const copied = navigator.clipboard?.writeText(String(id));
          if (!copied) return setSaid({ words: "This browser cannot copy", at: Date.now() });
          void copied.then(
            () => setSaid({ words: `Copied ${id}`, at: Date.now() }),
            () => setSaid({ words: "This browser did not let the page copy", at: Date.now() }),
          );
        }}
        className={cn(
          "relative shrink-0 cursor-copy text-foreground tabular after:absolute after:-inset-x-2 after:-inset-y-3 active:text-key",
          className,
        )}
      >
        #{id}
      </button>
      {said &&
        createPortal(
          <div
            key={said.at}
            role="status"
            className="pointer-events-none fixed top-[calc(0.75rem+env(safe-area-inset-top))] left-1/2 z-50 -translate-x-1/2 rounded-full bg-foreground px-3.5 py-1.5 font-sans text-sm whitespace-nowrap text-background shadow-lg"
          >
            {said.words}
          </div>,
          document.body,
        )}
    </>
  );
}
