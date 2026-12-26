import type { Ask } from "@showby/protocol";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { fileUrl } from "@/lib/client";
import { enterFullScreen } from "@/lib/full-screen";
import { ownsKey, type Focused, type KeyAction } from "@/lib/keys";
import { startPage } from "@/lib/page-open";
import { pauseWhenAway, stepRate, Transport } from "@/lib/playback";
import { askShape, isStill, layoutFor, type Layout } from "@/lib/queue-view";
import { FIT, hasFullView, type View } from "@/lib/zoom";
import { downloadFile } from "./take";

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

const PLAYS = new Set<KeyAction["type"]>(["playPause", "seek", "step", "rate", "loop"]);

export type StageState = ReturnType<typeof useStage>;

/** Render the component that calls this with `key={ask.id}`, so a new ask starts fresh. `column`
 * when its files stand one under another, all on screen at once. */
export function useStage(ask: Ask, { column = false } = {}) {
  const transport = useMemo(() => new Transport(), [ask.id]);
  useEffect(() => {
    const stay = pauseWhenAway([transport]);
    return () => {
      stay();
      transport.dispose();
    };
  }, [transport]);
  const shape = askShape(ask);
  const [layout, setLayout] = useState<Layout>(() => layoutFor(ask, readLayouts()));
  const [focus, setFocus] = useState(0);
  // On the deck, a tab held down shows and sounds its file until the finger lifts.
  const [held, setHeld] = useState<number | null>(null);
  const shown = held ?? focus;
  const [full, setFull] = useState<number | null>(null);
  const [view, setView] = useState<View>(FIT);
  // One file on screen, with nothing to play: the clips behind it wait, and no key starts them.
  const alone = full !== null || (!column && layout !== "side");
  const still = alone && isStill(ask.files[full ?? shown]?.kind ?? "");
  useEffect(() => {
    if (still) transport.pause();
  }, [still, transport]);
  // Runs after the render that moves `muted` to the file now shown, so only it sounds the restart.
  const heard = useRef(shown);
  useEffect(() => {
    if (heard.current === shown) return;
    heard.current = shown;
    if (!still) transport.refocus();
  }, [shown, still, transport]);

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
      // Opening starts fitted; moving to another file inside keeps the view.
      if (full === null) setView(FIT);
      setFull(index);
    },
    [ask, full],
  );
  // Set by the open full-size view, and called while it is still on screen, so it can
  // measure where its picture is and go back from there.
  const beforeClose = useRef<(() => void) | null>(null);
  const closeFull = useCallback(() => {
    beforeClose.current?.();
    setFull(null);
  }, []);

  const handle = (action: KeyAction): boolean => {
    const { type } = action;
    const at = full ?? focus;
    const page = ask.files[at]?.kind === "page";
    if (type === "playPause" && page && startPage(fileUrl(ask, at))) return true;
    if (still && PLAYS.has(type)) return true;
    if (type === "playPause") transport.toggle();
    else if (type === "seek") transport.seek(transport.time + action.by);
    else if (type === "step") {
      transport.pause();
      transport.seek(transport.time + action.frames / 30);
    } else if (type === "rate") transport.setRate(stepRate(transport.rate, action.by));
    else if (type === "loop") transport.setLoop(!transport.loop);
    else if (type === "file") {
      if (action.index < ask.files.length) setFocus(action.index);
      if (full !== null && ask.files[action.index]) setFull(action.index);
    } else if (type === "layout") toggleLayout();
    else if (type === "download") return downloadFile(ask, full ?? focus);
    else if (type === "fullScreen" && ask.files[focus]?.kind === "page" && full === null) {
      // Where the page is not on the stage, or the browser cannot, full size is the nearest.
      if (!enterFullScreen(fileUrl(ask, focus))) openFull(focus);
    } else if (type === "full" || type === "fullScreen") {
      if (full !== null) closeFull();
      else openFull(focus);
    } else return false;
    return true;
  };

  return {
    ask,
    transport,
    still,
    layout,
    focus,
    setFocus,
    held,
    setHeld,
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

/** A page on the stage while the full-size view shows its own copy: a game runs once. */
export const behind = (stage: StageState, index: number) =>
  stage.full !== null && stage.ask.files[index]?.kind === "page";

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
      // A control reached with Tab presses itself; one clicked keeps the page's keys.
      if (target?.matches(":focus-visible") && ownsKey(event.key, focusedAs(target))) return;
      current.handler(event, inText);
    };
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [current]);
}

function focusedAs(element: HTMLElement): Focused {
  return {
    tag: element.tagName,
    role: element.getAttribute("role"),
    href: element.hasAttribute("href"),
  };
}

/** True while an ask's words come up, for `ms`; a key or a press finishes it at once. */
export function useArriving(arrives: boolean, ms: number): boolean {
  const [arriving, setArriving] = useState(arrives);
  useEffect(() => {
    if (!arriving) return;
    const end = () => setArriving(false);
    const timer = setTimeout(end, ms + 40);
    addEventListener("keydown", end, true);
    addEventListener("pointerdown", end, true);
    return () => {
      clearTimeout(timer);
      removeEventListener("keydown", end, true);
      removeEventListener("pointerdown", end, true);
    };
  }, [arriving, ms]);
  return arriving;
}

/** A value every component that reads it shares, kept outside React. */
export function shared<T>(value: T) {
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  return {
    get: () => value,
    set(next: T) {
      value = next;
      for (const listener of listeners) listener();
    },
    useValue: () => useSyncExternalStore(subscribe, () => value),
    useField: <K extends keyof T>(key: K) => useSyncExternalStore(subscribe, () => value[key]),
  };
}
