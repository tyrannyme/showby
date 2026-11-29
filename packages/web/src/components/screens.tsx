// Screens outside the signed-in frame: sign-in, /pair, offline and errors.
import { useVisualViewport } from "@/lib/use-layout";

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
