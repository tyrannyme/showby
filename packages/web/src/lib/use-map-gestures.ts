import { useEffect, useRef, type PointerEvent, type RefObject } from "react";
import { zoomAt, type Box, type Place } from "./map-view";

type Point = { x: number; y: number };

type Gesture =
  | { kind: "pan"; sx: number; sy: number; from: Place; moved: boolean }
  | { kind: "item"; id: number; sx: number; sy: number; ox: number; oy: number; moved: boolean }
  | { kind: "pinch"; d: number; cx: number; cy: number; from: Place };

/**
 * Pointers on the map's room: a drag on the empty map pans it, two fingers pinch it, and the wheel
 * pans it or, with Ctrl or a touchpad's pinch, zooms where the pointer is. A press on an item asks
 * `grab`, which says where the item starts when it is to be dragged; the drag shows in `setMoving`
 * and ends in `drop`. A press and release on the empty map without moving is `tap`.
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
}: {
  room: RefObject<HTMLElement | null>;
  view: Place;
  ready: boolean;
  setPlace: (place: Place) => void;
  setMoving: (moving: Map<number, Point>) => void;
  grab: (id: number, shift: boolean) => Box | null;
  drop: (id: number, from: Point) => void;
  tap: () => void;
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
    const id = itemAt(target);
    if (id !== undefined) {
      const box = grab(id, event.shiftKey);
      if (box) {
        gesture.current = {
          kind: "item",
          id,
          sx: event.clientX,
          sy: event.clientY,
          ox: box.x,
          oy: box.y,
          moved: false,
        };
      }
      return;
    }
    gesture.current = {
      kind: "pan",
      sx: event.clientX,
      sy: event.clientY,
      from: view,
      moved: false,
    };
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
    else setMoving(new Map([[g.id, { x: g.ox + dx / view.scale, y: g.oy + dy / view.scale }]]));
  }

  function up(event: PointerEvent) {
    pointers.current.delete(event.pointerId);
    const g = gesture.current;
    if (pointers.current.size > 0) {
      if (g?.kind === "pinch") gesture.current = null;
      return;
    }
    gesture.current = null;
    if (!g || g.kind === "pinch" || !g.moved) {
      if (g?.kind === "pan") tap();
      return;
    }
    if (g.kind === "item") drop(g.id, { x: g.ox, y: g.oy });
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

/** The note or frame (by its title) under a pointer, if any. */
export function itemAt(target: HTMLElement): number | undefined {
  const id = Number(
    target.closest<HTMLElement>("[data-note]")?.dataset.note ??
      target.closest<HTMLElement>("[data-frame-title]")?.dataset.frameTitle ??
      NaN,
  );
  return Number.isNaN(id) ? undefined : id;
}
