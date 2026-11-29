// The full-size view (R1): one file fills the window over the page, on a
// neutral dark surround, with a thin bar for the files, the zoom and the
// answers. Moving between files keeps the zoom and the spot (R2), and the
// answer keys keep working, so a person can open, compare and answer without
// closing it by hand. The maths lives in lib/zoom.ts; this only wires it.
import { Dialog } from "@base-ui/react/dialog";
import { cn } from "cn";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { KEYS, viewActionFor, type ViewAction } from "@/lib/keys";
import { useSize } from "@/lib/use-layout";
import {
  fitScale,
  isFit,
  onPicture,
  pan,
  percent,
  pinch,
  stepFile,
  stepScale,
  swipeStep,
  toggleScale,
  toTransform,
  toView,
  wheelScale,
  zoomAt,
  type Point,
  type Size,
  type Transform,
} from "@/lib/zoom";
import { client } from "@/lib/client";
import { Key } from "./key";
import type { StageState } from "./stage";
import { FileView, fileTitle, TransportBar, useTransportState } from "./take";

/** An answer shown in the bar: its key, what it is called, and what it does. */
export interface ViewAnswer {
  k: string;
  label: string;
  act: () => void;
  quiet?: boolean;
}

export function FullView({
  stage,
  answers = [],
  textInput,
}: {
  stage: StageState;
  answers?: ViewAnswer[];
  /** The text line: its key closes the view and goes there. */
  textInput?: React.RefObject<HTMLInputElement | null>;
}) {
  const toText = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  useBackCloses(stage.full !== null, stage.closeFull);
  return (
    <Dialog.Root
      open={stage.full !== null}
      onOpenChange={(open) => {
        if (!open) stage.closeFull();
      }}
    >
      <Dialog.Portal>
        <Dialog.Popup
          className="viewing-room fixed inset-0 z-50 flex flex-col bg-stage text-foreground outline-none"
          initialFocus={box}
          finalFocus={() => {
            if (toText.current) {
              toText.current = false;
              return textInput?.current ?? true;
            }
            // Something outside took the focus as the view closed, such as a
            // field opened by a key: leave it there.
            const active = document.activeElement;
            return !active || active === document.body || !!active.closest(".viewing-room");
          }}
        >
          {stage.full !== null && (
            <Room
              box={box}
              stage={stage}
              index={stage.full}
              answers={
                textInput
                  ? [
                      ...answers,
                      {
                        k: KEYS.text,
                        label: "Write a line",
                        quiet: true,
                        act: () => {
                          toText.current = true;
                          stage.closeFull();
                        },
                      },
                    ]
                  : answers
              }
              onText={
                textInput
                  ? () => {
                      toText.current = true;
                      stage.closeFull();
                    }
                  : undefined
              }
            />
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** While open, the browser's Back closes the view instead of leaving the page. */
function useBackCloses(open: boolean, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    history.pushState({ ...history.state, showbyFull: true }, "");
    let popped = false;
    const onPop = () => {
      if (history.state?.showbyFull) return;
      popped = true;
      latest.current();
    };
    addEventListener("popstate", onPop);
    return () => {
      removeEventListener("popstate", onPop);
      if (!popped && history.state?.showbyFull) history.back();
    };
  }, [open]);
}

function Room({
  box,
  stage,
  index,
  answers,
  onText,
}: {
  box: React.RefObject<HTMLDivElement | null>;
  stage: StageState;
  index: number;
  answers: ViewAnswer[];
  onText?: () => void;
}) {
  const { ask, transport } = stage;
  useTransportState(transport);
  const room = useSize(box);
  const [sizes, setSizes] = useState<Record<number, Size>>({});
  const file = ask.files[index]!;
  const image = sizes[index];
  const picture = file.kind === "picture";
  const several = ask.files.length > 1;
  const t = picture && image && room.width > 0 ? toTransform(stage.view, room, image) : null;

  const flip = (to: number) => {
    stage.setFocus(to);
    stage.openFull(to);
  };
  const apply = (next: Transform) => {
    if (image) stage.setView(toView(next, room, image));
  };
  const centre = { x: room.width / 2, y: room.height / 2 };

  const act = (action: ViewAction) => {
    switch (action.type) {
      case "close":
        return stage.closeFull();
      case "text":
        return onText?.();
      case "file":
        return flip(stepFile(index, action.by, ask.files.length));
      case "seek":
        return transport.seek(transport.time + action.by);
      case "zoom":
        if (t && image)
          apply(
            zoomAt(t, stepScale(t.scale, action.by, fitScale(room, image)), centre, room, image),
          );
        return;
      case "actual":
        if (t && image)
          apply(zoomAt(t, toggleScale(t.scale, fitScale(room, image)), centre, room, image));
        return;
    }
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        const action = viewActionFor(event, {
          files: ask.files.length,
          clocked: transport.duration > 0,
          text: !!onText,
        });
        if (!action) return;
        // Taken here, so the page's own map never sees it.
        event.preventDefault();
        event.stopPropagation();
        act(action);
      }}
    >
      <Dialog.Title className="sr-only">{fileTitle(ask, index)}, full size</Dialog.Title>
      <Dialog.Description className="sr-only">
        {picture
          ? "Click or press plus to zoom, drag to pan, Escape to close."
          : "Escape to close."}
      </Dialog.Description>
      <div ref={box} tabIndex={-1} className="relative min-h-0 flex-1 overflow-hidden outline-none">
        {ask.files.map((each, at) =>
          each.kind === "picture" ? (
            <ZoomPicture
              key={at}
              url={client.fileUrl(ask.id, at)}
              alt={fileTitle(ask, at)}
              shown={at === index}
              room={room}
              view={stage.view}
              image={sizes[at]}
              onImage={(size) => setSizes((current) => ({ ...current, [at]: size }))}
              onView={stage.setView}
              onClose={stage.closeFull}
              onSwipe={several ? (by) => flip(stepFile(index, by, ask.files.length)) : undefined}
            />
          ) : at === index ? (
            <div key={at} className="absolute inset-0">
              <FileView ask={ask} index={at} transport={transport} focused />
            </div>
          ) : null,
        )}
      </div>
      <Bar
        stage={stage}
        index={index}
        t={t}
        image={image}
        onFlip={flip}
        onActual={() => act({ type: "actual" })}
        answers={answers}
      />
    </div>
  );
}

interface Gesture {
  kind: "drag" | "pinch";
  start: Transform;
  from: Point[];
  moved: boolean;
}

/** How close in time and place two taps must be to count as a double tap. */
const DOUBLE_MS = 300;
const DOUBLE_PX = 30;

function ZoomPicture({
  url,
  alt,
  shown,
  room,
  view,
  image,
  onImage,
  onView,
  onClose,
  onSwipe,
}: {
  url: string;
  alt: string;
  shown: boolean;
  room: Size;
  view: StageState["view"];
  image?: Size;
  onImage: (size: Size) => void;
  onView: (view: StageState["view"]) => void;
  onClose: () => void;
  onSwipe?: (by: 1 | -1) => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ at: Point; time: number } | null>(null);
  const ready = !!image && room.width > 0;
  const t = ready ? toTransform(view, room, image) : null;
  const latest = useRef({ t, room, image, onView });
  latest.current = { t, room, image, onView };

  // The wheel needs a listener that may cancel the page's own scroll and zoom.
  useEffect(() => {
    const element = layer.current;
    if (!element || !shown) return;
    const wheel = (event: WheelEvent) => {
      const now = latest.current;
      if (!now.t || !now.image) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const next =
        event.ctrlKey || event.metaKey
          ? zoomAt(now.t, wheelScale(now.t.scale, event.deltaY), at, now.room, now.image)
          : pan(now.t, -event.deltaX, -event.deltaY, now.room, now.image);
      now.onView(toView(next, now.room, now.image));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [shown]);

  const local = (event: React.PointerEvent): Point => {
    const rect = layer.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const set = (next: Transform) => {
    if (image) onView(toView(next, room, image));
  };
  const begin = () => {
    const points = [...pointers.current.values()];
    if (!t) return;
    gesture.current = {
      kind: points.length >= 2 ? "pinch" : "drag",
      start: t,
      from: points.slice(0, 2),
      moved: gesture.current?.moved ?? false,
    };
  };

  const zoomed = !!t && !!image && !isFit(t.scale, room, image);
  const crisp = !!t && t.scale >= 2;

  return (
    <div
      ref={layer}
      aria-hidden={!shown}
      className={cn(
        "absolute inset-0 touch-none select-none",
        !shown && "invisible",
        zoomed ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in",
      )}
      onPointerDown={(event) => {
        if (event.button !== 0 && event.pointerType === "mouse") return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointers.current.set(event.pointerId, local(event));
        if (pointers.current.size === 1) gesture.current = null;
        begin();
      }}
      onPointerMove={(event) => {
        const g = gesture.current;
        if (!g || !pointers.current.has(event.pointerId) || !image) return;
        pointers.current.set(event.pointerId, local(event));
        const points = [...pointers.current.values()];
        if (g.kind === "pinch" && points.length >= 2) {
          g.moved = true;
          set(pinch(g.start, [g.from[0]!, g.from[1]!], [points[0]!, points[1]!], room, image));
          return;
        }
        const now = points[0]!;
        const dx = now.x - g.from[0]!.x;
        const dy = now.y - g.from[0]!.y;
        if (Math.hypot(dx, dy) > 4) g.moved = true;
        if (g.moved && !isFit(g.start.scale, room, image)) set(pan(g.start, dx, dy, room, image));
      }}
      onPointerUp={(event) => {
        const g = gesture.current;
        const at = local(event);
        pointers.current.delete(event.pointerId);
        if (pointers.current.size > 0) {
          // One finger of a pinch left: carry on dragging with the other.
          begin();
          return;
        }
        gesture.current = null;
        if (!g || !t || !image) return;
        const start = g.from[0]!;
        if (g.moved) {
          if (
            g.kind === "drag" &&
            event.pointerType !== "mouse" &&
            isFit(g.start.scale, room, image)
          ) {
            const step = swipeStep(at.x - start.x, at.y - start.y);
            if (step) onSwipe?.(step);
          }
          return;
        }
        // A tap or a click.
        if (!onPicture(t, at, image)) return onClose();
        const previous = lastTap.current;
        const double =
          !!previous &&
          event.timeStamp - previous.time < DOUBLE_MS &&
          Math.hypot(at.x - previous.at.x, at.y - previous.at.y) < DOUBLE_PX;
        lastTap.current = double ? null : { at, time: event.timeStamp };
        // A click zooms at once, and the second click of a double one does
        // nothing more; a finger zooms on a double tap only.
        if (event.pointerType === "mouse" ? double : !double) return;
        set(zoomAt(t, toggleScale(t.scale, fitScale(room, image)), at, room, image));
      }}
      onPointerCancel={(event) => {
        pointers.current.delete(event.pointerId);
        if (pointers.current.size === 0) gesture.current = null;
      }}
    >
      <img
        src={url}
        alt={shown ? alt : ""}
        draggable={false}
        decoding="async"
        onLoad={(event) =>
          onImage({
            width: event.currentTarget.naturalWidth,
            height: event.currentTarget.naturalHeight,
          })
        }
        // Drawn at its own size and moved and scaled only by a transform, so
        // the browser never shrinks it first and a zoom touches no layout.
        className="absolute top-0 left-0 max-w-none origin-top-left"
        style={{
          width: image?.width,
          height: image?.height,
          visibility: t ? undefined : "hidden",
          transform: t ? `translate(${t.x}px, ${t.y}px) scale(${t.scale})` : undefined,
          imageRendering: crisp ? "pixelated" : undefined,
        }}
      />
    </div>
  );
}

/** The thin bar: the files, the zoom and the picture's size, the answers, and close. */
function Bar({
  stage,
  index,
  t,
  image,
  onFlip,
  onActual,
  answers,
}: {
  stage: StageState;
  index: number;
  t: Transform | null;
  image?: Size;
  onFlip: (index: number) => void;
  onActual: () => void;
  answers: ViewAnswer[];
}) {
  const { ask, transport } = stage;
  const several = ask.files.length > 1;
  const actual = !!t && Math.abs(t.scale - 1) < 1e-6;
  return (
    <div className="flex shrink-0 flex-col gap-1 border-t border-line/60 bg-stage pr-[max(env(safe-area-inset-right),0.75rem)] pb-[max(env(safe-area-inset-bottom),0.375rem)] pl-[max(env(safe-area-inset-left),0.75rem)] pt-1.5 text-xs">
      {transport.duration > 0 && (
        <TransportBar transport={transport} files={1} layout="flip" onLayout={() => {}} />
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {several && (
          <div role="tablist" aria-label="Files" className="flex min-w-0 items-center gap-1">
            {ask.files.map((_, at) => (
              <button
                key={at}
                type="button"
                role="tab"
                aria-selected={at === index}
                onClick={() => onFlip(at)}
                className={cn(
                  "flex h-8 min-w-8 items-center gap-1.5 border-b-2 px-1.5",
                  at === index
                    ? "border-foreground text-foreground"
                    : "border-transparent text-dim hover:text-foreground",
                )}
              >
                <Key>{at + 1}</Key>
                <span className="max-w-32 truncate">{fileTitle(ask, at)}</span>
              </button>
            ))}
          </div>
        )}
        {!several && <span className="min-w-0 truncate text-dim">{fileTitle(ask, index)}</span>}
        {t && image && (
          <span className="flex items-center gap-2 font-mono text-dim tabular">
            <span className="text-foreground">{percent(t.scale)}</span>
            <span>
              {image.width} × {image.height}
            </span>
            <button
              type="button"
              onClick={onActual}
              aria-pressed={actual}
              className={cn(
                "flex h-8 items-center gap-1.5 px-1",
                actual ? "text-foreground underline underline-offset-4" : "hover:text-foreground",
              )}
            >
              <Key>{KEYS.actual}</Key>
              {actual ? "fit" : "100%"}
            </button>
            <span className="hidden items-center gap-1 lg:flex pointer-coarse:hidden">
              <Key>{KEYS.zoomOut}</Key>
              <Key>{KEYS.zoomIn}</Key>
            </span>
          </span>
        )}
        <Dialog.Close
          className="ml-auto flex h-8 items-center gap-1.5 text-dim hover:text-foreground"
          aria-label="Close the full-size view"
        >
          <Key>{KEYS.blur}</Key>
          <X className="size-4" />
        </Dialog.Close>
      </div>
      {answers.length > 0 && (
        <div className="grid grid-cols-2 gap-1 pb-0.5 sm:flex sm:flex-wrap sm:items-center sm:gap-x-3">
          {answers.map((answer) => (
            <button
              key={answer.k}
              type="button"
              onClick={answer.act}
              className={cn(
                "flex min-h-11 min-w-0 items-center gap-2 rounded-sm px-1.5 text-left sm:min-h-8",
                "pointer-coarse:border pointer-coarse:border-line pointer-coarse:px-3",
                answer.quiet ? "text-dim hover:text-foreground" : "text-foreground",
              )}
            >
              <Key next={!answer.quiet}>{answer.k}</Key>
              {!answer.quiet && (
                <span className="hidden font-mono text-dim pointer-coarse:inline">{answer.k}</span>
              )}
              <span className="min-w-0 truncate">{answer.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
