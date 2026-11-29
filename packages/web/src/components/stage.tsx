// What the queue, the second look and the record share: the state of an ask's
// take (its transport, layout, focus and full-size view) and the keys that
// play and inspect it.
import type { Ask } from "@showby/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyAction } from "@/lib/keys";
import { stepRate, type Transport } from "@/lib/playback";
import { askShape, layoutFor, type Layout } from "@/lib/queue-view";
import { currentLayout } from "@/lib/use-layout";
import { FIT, hasFullView, type View } from "@/lib/zoom";
import { useTransport } from "./take";

const LAYOUTS = "showby.layouts";

function readLayouts(): Record<string, Layout> {
  try {
    return JSON.parse(localStorage.getItem(LAYOUTS) ?? "{}") as Record<string, Layout>;
  } catch {
    return {};
  }
}

function rememberLayout(shape: string, layout: Layout) {
  try {
    localStorage.setItem(LAYOUTS, JSON.stringify({ ...readLayouts(), [shape]: layout }));
  } catch {
    // Not remembered; the choice still holds for now.
  }
}

export interface StageState {
  ask: Ask;
  transport: Transport;
  layout: Layout;
  focus: number;
  setFocus: (index: number) => void;
  /** The file shown in the full-size view, or null while it is closed. */
  full: number | null;
  /** Open the full-size view on a file, when its kind has one. */
  openFull: (index: number) => void;
  closeFull: () => void;
  /**
   * Set by the open full-size view: called as it is about to close, while it is
   * still on screen, so it can measure where its picture is and go back from there.
   */
  beforeClose: React.RefObject<(() => void) | null>;
  /** The zoom and spot of the full-size view, kept while moving between files (R2). */
  view: View;
  setView: (view: View) => void;
  toggleLayout: () => void;
  /** Handle the keys that play and inspect; false when the action is not one of them. */
  handle: (action: KeyAction) => boolean;
}

/** Render the component that calls this with `key={ask.id}`, so a new ask starts fresh. */
export function useStage(ask: Ask): StageState {
  const transport = useTransport(ask.id);
  const shape = askShape(ask);
  const [layout, setLayout] = useState<Layout>(() => {
    const remembered = readLayouts();
    // A phone has no room to put options side by side: they stack, and the
    // answers fall far below. Flip in place unless the person chose otherwise.
    const deck = currentLayout() !== "desk";
    if (remembered[askShape(ask)] === undefined && ask.files.length > 1 && deck) return "flip";
    return layoutFor(ask, remembered);
  });
  const [focus, setFocus] = useState(0);
  const [full, setFull] = useState<number | null>(null);
  const [view, setView] = useState<View>(FIT);

  const toggleLayout = useCallback(() => {
    setLayout((current) => {
      const next = current === "side" ? "flip" : "side";
      rememberLayout(shape, next);
      return next;
    });
  }, [shape]);

  const openFull = useCallback(
    (index: number) => {
      const file = ask.files[index];
      if (!file || !hasFullView(file.kind)) return;
      setFocus(index);
      // Opening starts fitted; moving to another file inside keeps the view (R2).
      if (full === null) setView(FIT);
      setFull(index);
    },
    [ask, full],
  );
  const beforeClose = useRef<(() => void) | null>(null);
  const closeFull = useCallback(() => {
    beforeClose.current?.();
    setFull(null);
  }, []);

  const handle = (action: KeyAction): boolean => {
    switch (action.type) {
      case "playPause":
        transport.toggle();
        return true;
      case "seek":
        transport.seek(transport.time + action.by);
        return true;
      case "step":
        transport.pause();
        transport.seek(transport.time + action.frames / 30);
        return true;
      case "rate":
        transport.setRate(stepRate(transport.rate, action.by));
        return true;
      case "loop":
        transport.setLoop(!transport.loop);
        return true;
      case "file":
        if (action.index < ask.files.length) setFocus(action.index);
        if (full !== null && ask.files[action.index]) setFull(action.index);
        return true;
      case "layout":
        toggleLayout();
        return true;
      case "full":
        if (full !== null) closeFull();
        else openFull(focus);
        return true;
      default:
        return false;
    }
  };

  return {
    ask,
    transport,
    layout,
    focus,
    setFocus,
    full,
    openFull,
    closeFull,
    beforeClose,
    view,
    setView,
    toggleLayout,
    handle,
  };
}

/** Listen to keys on the window, skipping ones typed into other controls. */
export function useKeys(handler: (event: KeyboardEvent, inText: boolean) => void) {
  const [current] = useState(() => ({ handler }));
  current.handler = handler;
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inText =
        !!target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (target?.closest("[data-own-keys]")) return;
      current.handler(event, inText);
    };
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [current]);
}
