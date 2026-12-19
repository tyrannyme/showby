import { useEffect, useRef, type PointerEvent, type RefObject } from "react";
import { zoomAt, type Box, type Place } from "./map-view";

type Point = { x: number; y: number };
export type Mover = { id: number; x: number; y: number };

type Gesture =
  | { kind: "pan"; sx: number; sy: number; from: Place; moved: boolean }
  | { kind: "item"; movers: Mover[]; sx: number; sy: number; moved: boolean }
  | { kind: "box"; sx: number; sy: number; moved: boolean }
  | { kind: "resize"; id: number; w: number; sx: number; sy: number; moved: boolean }
  | { kind: "pinch"; d: number; cx: number; cy: number; from: Place };

/**
 * Pointers on the map's room: a drag on the empty map pans it, two fingers pinch it, and the wheel
 * pans it or, with Ctrl or a touchpad's pinch, zooms where the pointer is. A press on an item asks
 * `grab`, which says what moves with it and from where; the drag shows in `setMoving` and ends in
 * `drop`. With Shift, a drag on the empty map draws a box (`boxed`, in map units, `done` at the
 * end). A selected picture's corner (`data-resize`) sizes it (`sized`). A press and release on the
 * empty map without moving is `tap`.
 */
export function useMapGestures({
  room,
  view,
  ready,
  setPlace,
  setMoving,
  grab,
  drop,
  tap,
  boxed,
  sized,
}: {
  room: RefObject<HTMLElement | null>;
  view: Place;
  ready: boolean;
  setPlace: (place: Place) => void;
  setMoving: (moving: Map<number, Point>) => void;
  grab: (id: number, shift: boolean) => Mover[] | null;
  drop: (from: Mover[]) => void;
  tap: () => void;
  boxed: (box: Box | null, done: boolean) => void;
  sized: (id: number, w: number | null, done: boolean) => void;
}) {
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, Point>());

  useEffect(() => {
    const element = room.current;
    if (!element || !ready) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        const scale = view.scale * Math.exp(-event.deltaY * 0.01);
        setPlace(
          zoomAt(view, scale, { x: event.clientX - rect.left, y: event.clientY - rect.top }),
        );
      } else setPlace({ ...view, x: view.x - event.deltaX, y: view.y - event.deltaY });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  });

  const two = () => [...pointers.current.values()] as [Point, Point];

  function down(event: PointerEvent) {
    if ((event.target as HTMLElement).closest("textarea, input, button, video")) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    room.current?.setPointerCapture(event.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = two();
      setMoving(new Map());
      gesture.current = {
        kind: "pinch",
        d: Math.hypot(a.x - b.x, a.y - b.y),
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
        from: view,
      };
      return;
    }
    const target = event.target as HTMLElement;
    const corner = target.closest<HTMLElement>("[data-resize]");
    const [sx, sy] = [event.clientX, event.clientY];
    if (corner) {
      const [id, w] = [Number(corner.dataset.resize), Number(corner.dataset.w)];
      gesture.current = { kind: "resize", id, w, sx, sy, moved: false };
      return;
    }
    const id = itemAt(target);
    if (id !== undefined) {
      const movers = grab(id, event.shiftKey);
      if (movers) gesture.current = { kind: "item", movers, sx, sy, moved: false };
      return;
    }
    gesture.current = event.shiftKey
      ? { kind: "box", sx, sy, moved: false }
      : { kind: "pan", sx, sy, from: view, moved: false };
  }

  function move(event: PointerEvent) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pinch") {
      const [a, b] = two();
      if (!a || !b) return;
      const rect = room.current!.getBoundingClientRect();
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const zoomed = zoomAt(g.from, g.from.scale * (Math.hypot(a.x - b.x, a.y - b.y) / g.d), {
        x: g.cx - rect.left,
        y: g.cy - rect.top,
      });
      setPlace({ ...zoomed, x: zoomed.x + cx - g.cx, y: zoomed.y + cy - g.cy });
      return;
    }
    const dx = event.clientX - g.sx;
    const dy = event.clientY - g.sy;
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    g.moved = true;
    if (g.kind === "pan") setPlace({ ...g.from, x: g.from.x + dx, y: g.from.y + dy });
    else if (g.kind === "box") boxed(boxBetween(g, event), false);
    else if (g.kind === "resize") sized(g.id, g.w + dx / view.scale, false);
    else {
      const at = (m: Mover) => ({ x: m.x + dx / view.scale, y: m.y + dy / view.scale });
      setMoving(new Map(g.movers.map((m) => [m.id, at(m)])));
    }
  }

  /** The box from where a drag began to the pointer, in map units. */
  function boxBetween(g: { sx: number; sy: number }, event: PointerEvent): Box {
    const [a, b] = [toMap(g.sx, g.sy), toMap(event.clientX, event.clientY)];
    const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
    return { x, y, w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  }

  function up(event: PointerEvent) {
    pointers.current.delete(event.pointerId);
    const g = gesture.current;
    if (pointers.current.size > 0) {
      if (g?.kind === "pinch") gesture.current = null;
      return;
    }
    gesture.current = null;
    if (g?.kind === "resize")
      sized(g.id, g.moved ? g.w + (event.clientX - g.sx) / view.scale : null, true);
    if (!g || g.kind === "pinch" || g.kind === "resize" || !g.moved) {
      if (g?.kind === "pan" || g?.kind === "box") tap();
      return;
    }
    if (g.kind === "box") boxed(boxBetween(g, event), true);
    if (g.kind === "item") drop(g.movers);
  }

  const toMap = (clientX: number, clientY: number) => {
    const rect = room.current!.getBoundingClientRect();
    return {
      x: (clientX - rect.left - view.x) / view.scale,
      y: (clientY - rect.top - view.y) / view.scale,
    };
  };

  return {
    handlers: { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up },
    toMap,
  };
}

/** The note, frame (by its title) or link under a pointer, if any. */
export function itemAt(target: Element): number | undefined {
  const id = Number(
    target.closest<HTMLElement>("[data-note]")?.dataset.note ??
      target.closest<HTMLElement>("[data-frame-title]")?.dataset.frameTitle ??
      target.closest<SVGElement>("[data-link]")?.dataset.link ??
      NaN,
  );
  return Number.isNaN(id) ? undefined : id;
}
