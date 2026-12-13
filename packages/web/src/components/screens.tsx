import { cn } from "cn";
import { useVisualViewport } from "@/lib/use-layout";

/**
 * The signed-in frame. The deck and the desk differ only in classes and the
 * rail, so the pages keep their place in the tree: a window resized across
 * the deck's width moves them, never remounts them.
 */
export function SignedFrame({
  deck,
  rail,
  menu,
  children,
}: {
  deck: boolean;
  rail: React.ReactNode;
  menu: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      // Room at the end of a deck page's scroll, so the floating menu button covers nothing.
      style={deck ? ({ "--fab-room": "4.5rem" } as React.CSSProperties) : undefined}
      className={
        deck
          ? // The visual viewport, above any keyboard; each screen pads its own bottom
            // for the home indicator, so its surface runs to the edge.
            "fixed inset-x-0 top-[var(--vv-top,0px)] flex h-[var(--vv-height,100dvh)] flex-col overflow-hidden overscroll-none bg-background pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]"
          : // The installed app draws under the notch and the home indicator
            // (viewport-fit=cover), so the frame keeps clear of them.
            "flex h-full overflow-hidden pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
      }
    >
      {deck ? null : rail}
      <main className={cn("flex min-h-0 flex-1 flex-col", !deck && "min-w-0")}>{children}</main>
      {menu}
    </div>
  );
}

/** A deck screen outside the signed-in frame: sign-in and offline. */
export function DeckScreen({ children }: { children: React.ReactNode }) {
  useVisualViewport(true);
  return (
    <div className="fixed inset-x-0 top-[var(--vv-top,0px)] flex h-[var(--vv-height,100dvh)] flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
      {children}
    </div>
  );
}

export function Plain({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="flex w-full max-w-md flex-col gap-3">
        <h1 className="text-lg font-medium">{title}</h1>
        {children}
      </div>
    </div>
  );
}
