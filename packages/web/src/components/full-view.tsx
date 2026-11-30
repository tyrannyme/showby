// The full-size view (R1): one file fills the window over the page, on a
// neutral dark surround, with a thin bar for the files, the zoom and the
// answers, whose keys alone are drawn as keys; the rest are in the keys sheet. Moving between files keeps the zoom and the spot (R2), and the
// answer keys keep working, so a person can open, compare and answer without
// closing it by hand. The maths lives in lib/zoom.ts; this only wires it.
//
// Opened with a click or a tap, a picture grows from its own place on the
// stage and, closed the same way, goes back to wherever that place is now;
// opened or closed with a key, the view is there or gone at once (lib/fly.ts).
import { Dialog } from "@base-ui/react/dialog";
import { cn } from "cn";
import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  containedRect,
  readMatrix,
  transformCss,
  transformOver,
  viewMotion,
  type Rect,
} from "@/lib/fly";
import { KEYS, viewActionFor, type ViewAction } from "@/lib/keys";
import { lastInput, motionEase, motionMs, reducedMotion, type InputKind } from "@/lib/motion";
import { useSize } from "@/lib/use-layout";
import { useChangedBy } from "@/lib/use-motion";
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
  textInput?: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const toText = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const open = stage.full !== null;
  const openedBy = useChangedBy(open);
  // The view closed, still going back to the stage: drawn apart from the
  // dialog, which has already gone, so nothing waits on it.
  const [ghost, setGhost] = useState<Ghost | null>(null);
  useEffect(() => {
    if (open) setGhost(null);
  }, [open]);
  useBackCloses(open, stage.closeFull);
  return (
    <>
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) stage.closeFull();
        }}
      >
        <Dialog.Portal>
          <Dialog.Popup
            className="viewing-room fixed inset-0 z-50 flex flex-col text-foreground outline-none"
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
                openedBy={openedBy}
                onGhost={setGhost}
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
      {ghost && !open && <GhostView ghost={ghost} onDone={() => setGhost(null)} />}
    </>
  );
}

/** What the view leaves behind as it closes, to finish going back. */
interface Ghost {
  mode: "fly" | "fade";
  ms: number;
  /** The surround's opacity as it closed: less than 1 when closed while still opening. */
  surround: number;
  picture?: {
    url: string;
    image: Size;
    /** Where it is now, in the window: a transform from its top left corner. */
    from: Transform;
    /** Where it goes: its place on the stage, when it flies. */
    to?: Transform;
    crisp: boolean;
    /** The stage picture, hidden until this one lands on it. */
    origin: HTMLElement | null;
  };
}

const holds = new WeakMap<HTMLElement, number>();

/**
 * Hides the stage's picture while its copy moves over it, until every hold on
 * it is let go: a view closed while still opening hands its hold to the ghost.
 */
function holdHidden(element: HTMLElement): () => void {
  holds.set(element, (holds.get(element) ?? 0) + 1);
  element.style.visibility = "hidden";
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (holds.get(element) ?? 1) - 1;
    holds.set(element, left);
    if (left <= 0) element.style.visibility = "";
  };
}

/** The stage's own picture of a file, where the view grows from and goes back to. */
function stagePicture(url: string): HTMLImageElement | null {
  return document.querySelector<HTMLImageElement>(`img[data-stage-picture="${CSS.escape(url)}"]`);
}

/** Where the stage shows its picture now: the picture's rectangle inside its box. */
function stageRect(element: HTMLImageElement): Rect | null {
  const box = element.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0 || !element.naturalWidth) return null;
  return containedRect(box, { width: element.naturalWidth, height: element.naturalHeight });
}

function overWindow(rect: Rect, image: Size): Transform {
  return transformOver(rect, { left: 0, top: 0, width: innerWidth, height: innerHeight }, image);
}

/**
 * The view going back. Flying, the surround fades as the picture lands on its
 * place. Fading, the surround stays opaque while the picture fades, then goes,
 * so the stage's copy never shows beside it.
 */
function GhostView({ ghost, onDone }: { ghost: Ghost; onDone: () => void }) {
  const surround = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useLayoutEffect(() => {
    const timing = { duration: ghost.ms, easing: motionEase("out"), fill: "forwards" as const };
    const animations =
      ghost.mode === "fly"
        ? [surround.current!.animate([{ opacity: ghost.surround }, { opacity: 0 }], timing)]
        : [];
    const shown = ghost.picture;
    let release = () => {};
    if (shown && picture.current) {
      if (ghost.mode === "fly" && shown.to) {
        if (shown.origin) release = holdHidden(shown.origin);
        animations.push(
          picture.current.animate(
            [{ transform: transformCss(shown.from) }, { transform: transformCss(shown.to) }],
            timing,
          ),
        );
      } else {
        animations.push(picture.current.animate([{ opacity: 1 }, { opacity: 0 }], timing));
      }
    }
    let live = true;
    void Promise.all(animations.map((animation) => animation.finished)).then(
      () => live && done.current(),
      () => {},
    );
    return () => {
      live = false;
      for (const animation of animations) animation.cancel();
      release();
    };
  }, [ghost]);
  return createPortal(
    <div aria-hidden className="viewing-room pointer-events-none fixed inset-0 z-50">
      <div
        ref={surround}
        className="absolute inset-0 bg-stage"
        style={{ opacity: ghost.surround }}
      />
      {ghost.picture && (
        <img
          ref={picture}
          src={ghost.picture.url}
          alt=""
          draggable={false}
          className="absolute top-0 left-0 max-w-none origin-top-left"
          style={{
            width: ghost.picture.image.width,
            height: ghost.picture.image.height,
            transform: transformCss(ghost.picture.from),
            imageRendering: ghost.picture.crisp ? "pixelated" : undefined,
          }}
        />
      )}
    </div>,
    document.body,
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
  openedBy,
  onGhost,
  answers,
  onText,
}: {
  box: React.RefObject<HTMLDivElement | null>;
  stage: StageState;
  index: number;
  /** The input that opened the view: a key opens it at once. */
  openedBy: InputKind;
  onGhost: (ghost: Ghost) => void;
  answers: ViewAnswer[];
  onText?: () => void;
}) {
  const { ask, transport } = stage;
  useTransportState(transport);
  const room = useSize(box);
  // The stage's picture is already loaded: its size is known before this one loads.
  const [sizes, setSizes] = useState<Record<number, Size>>(() => {
    const origin = stagePicture(client.fileUrl(ask.id, index));
    return origin?.naturalWidth
      ? { [index]: { width: origin.naturalWidth, height: origin.naturalHeight } }
      : {};
  });
  const file = ask.files[index]!;
  const image = sizes[index];
  const picture = file.kind === "picture";
  const several = ask.files.length > 1;
  const t = picture && image && room.width > 0 ? toTransform(stage.view, room, image) : null;
  const surround = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const shownPicture = useRef<HTMLImageElement>(null);
  const opening = useRef<Animation[]>([]);
  const started = useRef(false);
  // A click on the zoom (or 100 %, or fit) moves in one short step; nothing else does.
  const [stepping, setStepping] = useState(false);
  useEffect(() => {
    if (!stepping) return;
    const timer = setTimeout(() => setStepping(false), motionMs("base") + 40);
    return () => clearTimeout(timer);
  }, [stepping, stage.view]);

  // Opening: from the picture's place on the stage, or the surround fading in around a clip.
  useLayoutEffect(() => {
    if (started.current) return;
    const url = client.fileUrl(ask.id, index);
    const origin = picture ? stagePicture(url) : null;
    const from = origin ? stageRect(origin) : null;
    const mode = viewMotion({ by: openedBy, reduced: reducedMotion(), picture, origin: !!from });
    if (mode === "fly" && (!t || !image || !shownPicture.current || !box.current)) return;
    started.current = true;
    if (mode === "instant") return;
    const ms = motionMs(mode === "fly" ? "slow" : "base");
    // Only a flying picture lets the page show through the surround: its stage copy is hidden.
    const timing = { duration: ms, easing: motionEase("out"), fill: "backwards" as const };
    const fading =
      mode === "fly"
        ? [surround.current, bar.current]
        : mode === "fade"
          ? [bar.current, box.current]
          : [bar.current];
    const animations = fading
      .filter((element): element is HTMLDivElement => !!element)
      .map((element) => element.animate([{ opacity: 0 }, { opacity: 1 }], timing));
    if (mode === "fly" && from && t && image && origin) {
      const where = box.current!.getBoundingClientRect();
      animations.push(
        shownPicture.current!.animate(
          [
            { transform: transformCss(transformOver(from, where, image)) },
            { transform: transformCss(t) },
          ],
          timing,
        ),
      );
      const release = holdHidden(origin);
      void Promise.all(animations.map((animation) => animation.finished))
        .catch(() => {})
        .finally(release);
    }
    opening.current = animations;
  });
  useEffect(
    () => () => {
      for (const animation of opening.current) animation.cancel();
    },
    [],
  );

  // Closing: measured here, while still on screen, then handed to the ghost.
  useLayoutEffect(() => {
    const capture = () => {
      const by = lastInput();
      const reduced = reducedMotion();
      const url = client.fileUrl(ask.id, index);
      const origin = picture ? stagePicture(url) : null;
      const target = origin ? stageRect(origin) : null;
      const zoomed = !!t && !!image && !isFit(t.scale, room, image);
      const mode = viewMotion({ by, reduced, picture, origin: !!target, zoomed });
      // A clip or a page closes at once: its copy must never show beside the stage's.
      if (mode === "instant" || mode === "bar") return;
      const ms = motionMs(mode === "fade" && reduced ? "fast" : "base");
      const surroundNow = surround.current ? Number(getComputedStyle(surround.current).opacity) : 1;
      let shown: Ghost["picture"];
      const element = shownPicture.current;
      if (picture && image && element && t) {
        const now = element.getBoundingClientRect();
        shown = {
          url,
          image,
          from: overWindow(now, image),
          to: mode === "fly" && target ? overWindow(target, image) : undefined,
          crisp: t.scale >= 2,
          origin: mode === "fly" ? origin : null,
        };
      }
      onGhost({ mode, ms, surround: mode === "fade" ? 1 : surroundNow, picture: shown });
    };
    stage.beforeClose.current = capture;
    return () => {
      if (stage.beforeClose.current === capture) stage.beforeClose.current = null;
    };
  });

  const flip = (to: number) => {
    stage.setFocus(to);
    stage.openFull(to);
  };
  const apply = (next: Transform) => {
    if (image) stage.setView(toView(next, room, image));
  };
  const step = () => {
    if (lastInput() !== "keyboard") setStepping(true);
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
      className="relative flex min-h-0 flex-1 flex-col"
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
      <div ref={surround} aria-hidden className="absolute inset-0 bg-stage" />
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
              imageRef={at === index ? shownPicture : undefined}
              stepping={at === index && stepping}
              onStep={(on) => (on ? step() : setStepping(false))}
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
        barRef={bar}
        stage={stage}
        index={index}
        t={t}
        image={image}
        onFlip={flip}
        onActual={() => {
          step();
          act({ type: "actual" });
        }}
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
  imageRef,
  stepping,
  onStep,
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
  imageRef?: React.RefObject<HTMLImageElement | null>;
  /** A click's zoom step is moving: the picture eases to its new zoom. */
  stepping: boolean;
  onStep: (on: boolean) => void;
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
  const begin = (start = t) => {
    const points = [...pointers.current.values()];
    if (!start) return;
    gesture.current = {
      kind: points.length >= 2 ? "pinch" : "drag",
      start,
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
        // A press on the picture while it is still growing finishes the growing at
        // once, so a zoom or a drag starts from where it lands. A press beside it
        // (to close) leaves it be, so the picture goes back from where it is.
        const growing = (imageRef?.current?.getAnimations() ?? []).filter(
          (animation) => !(animation instanceof CSSTransition),
        );
        if (growing.length > 0) {
          const box = imageRef!.current!.getBoundingClientRect();
          const inside =
            event.clientX >= box.left &&
            event.clientX <= box.right &&
            event.clientY >= box.top &&
            event.clientY <= box.bottom;
          if (inside) for (const animation of growing) animation.finish();
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        pointers.current.set(event.pointerId, local(event));
        if (pointers.current.size === 1) gesture.current = null;
        // Caught mid-step, a drag starts from where the picture is, not where it was going.
        let from = t;
        if (stepping && imageRef?.current && image) {
          const now = readMatrix(getComputedStyle(imageRef.current).transform);
          if (now) {
            from = now;
            onView(toView(now, room, image));
          }
          onStep(false);
        }
        begin(from);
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
        onStep(true);
        set(zoomAt(t, toggleScale(t.scale, fitScale(room, image)), at, room, image));
      }}
      onPointerCancel={(event) => {
        pointers.current.delete(event.pointerId);
        if (pointers.current.size === 0) gesture.current = null;
      }}
    >
      <img
        ref={imageRef}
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
        className={cn("absolute top-0 left-0 max-w-none origin-top-left", stepping && "zoom-step")}
        style={{
          width: image?.width,
          height: image?.height,
          visibility: t ? undefined : "hidden",
          transform: t ? transformCss(t) : undefined,
          // Crisp pixels once a step has landed, never while it moves.
          imageRendering: crisp && !stepping ? "pixelated" : undefined,
        }}
      />
    </div>
  );
}

/** The thin bar: the files, the zoom and the picture's size, the answers, and close. */
function Bar({
  barRef,
  stage,
  index,
  t,
  image,
  onFlip,
  onActual,
  answers,
}: {
  barRef: React.RefObject<HTMLDivElement | null>;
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
    <div
      ref={barRef}
      className="relative flex shrink-0 flex-col gap-1 border-t border-line/60 bg-stage pr-[max(env(safe-area-inset-right),0.75rem)] pb-[max(env(safe-area-inset-bottom),0.375rem)] pl-[max(env(safe-area-inset-left),0.75rem)] pt-1.5 text-xs"
    >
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
                <span className="font-mono text-dim">{at + 1}</span>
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
              {actual ? "fit" : "100%"}
            </button>
          </span>
        )}
        <Dialog.Close
          className="ml-auto flex h-8 items-center gap-1.5 text-dim hover:text-foreground"
          aria-label="Close the full-size view"
        >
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
                "pointer-coarse:border pointer-coarse:border-line pointer-coarse:bg-raised pointer-coarse:px-3",
                "text-foreground hover:bg-raised",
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
