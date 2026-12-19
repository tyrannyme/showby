import { useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from "react";
import {
  wheelPixels,
  wheelRun,
  wheelZoom,
  zoomAt,
  type Box,
  type Place,
  type WheelRun,
} from "./map-view";

type Point = { x: number; y: number };
export type Mover = { id: number; x: number; y: number };

/** A long press: a finger or pen held this long without moving more than `slop` pixels. */
export const HOLD = { ms: 500, slop: 8 };

/**
 * Whether a press may still become a long press: made by a finger or pen (a mouse has its right
 * click), the only pointer down, and not moved past the slop.
 */
export function stillHeld(press: {
  pointerType: string;
  pointers: number;
  dx: number;
  dy: number;
}) {
  return (
    press.pointerType !== "mouse" &&
    press.pointers === 1 &&
    Math.hypot(press.dx, press.dy) <= HOLD.slop
  );
}

/** How far a press moves before it drags: a finger wobbles more than a mouse. */
export const dragSlop = (pointerType: string) => (pointerType === "mouse" ? 4 : HOLD.slop);

type Gesture =
  | { kind: "pan"; sx: number; sy: number; from: Place; moved: boolean }
  | { kind: "item"; movers: Mover[]; sx: number; sy: number; moved: boolean }
  | { kind: "box"; sx: number; sy: number; moved: boolean }
  | { kind: "resize"; id: number; w: number; sx: number; sy: number; moved: boolean }
  | { kind: "pinch"; d: number; cx: number; cy: number; from: Place };

/**
 * Pointers on the map's room: a drag on the empty map pans it, two fingers pinch it, a mouse's
 * wheel or a touchpad's pinch zooms where the pointer is, and a touchpad's scroll or Shift and the
 * wheel pans it (`wheelRun`). The map moves by
 * `place.show` while a gesture runs and `place.settle` ends it. A press on an item asks
 * `grab`, which says what moves with it and from where; the drag shows in `setMoving` and ends in
 * `drop`. With Shift, a drag on the empty map draws a box (`boxed`, in map units, `done` at the
 * end). A selected picture's corner (`data-resize`) sizes it (`sized`). A press and release on the
 * empty map without moving is `tap`. A finger held still on an item or the empty map is `held`,
 * with the item's id or nothing, and where on the map; a right click is the same, with a mouse.
 */
export function useMapGestures({
  room,
  place,
  ready,
  setMoving,
  grab,
  drop,
  tap,
  boxed,
  sized,
  held,
}: {
  room: RefObject<HTMLElement | null>;
  place: {
    now: () => Place | null;
    show: (place: Place, wheel?: boolean) => void;
    settle: () => void;
  };
  ready: boolean;
  setMoving: (moving: Map<number, Point>) => void;
  /** What moves with the item, or null when nothing does; false when the press did its work. */
  grab: (id: number, shift: boolean) => Mover[] | null | false;
  drop: (from: Mover[]) => void;
  tap: () => void;
  boxed: (box: Box | null, done: boolean) => void;
  sized: (id: number, w: number | null, done: boolean) => void;
  held: (id: number | undefined, at: Point) => void;
}) {
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, Point>());
  // The press that may become a long press, and its timer. The timer calls the latest `held`.
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; type: string } & Point>(null);
  const fired = useRef(false);
  const run = useRef<WheelRun | null>(null);
  const latest = useRef(held);
  latest.current = held;
  const view = () => place.now() ?? { x: 0, y: 0, scale: 1 };
  const letGo = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => letGo, []);

  useEffect(() => {
    const element = room.current;
    if (!element || !ready) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const at = view();
      run.current = wheelRun(event, run.current, event.timeStamp);
      if (run.current.zoom) {
        const scale = at.scale * wheelZoom(event);
        const zoomed = zoomAt(at, scale, {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        });
        place.show(zoomed, true);
      } else {
        const by = wheelPixels(event);
        // Shift turns the wheel sideways where the browser has not already.
        if (event.shiftKey && !by.x) [by.x, by.y] = [by.y, 0];
        place.show({ ...at, x: at.x - by.x, y: at.y - by.y }, true);
      }
    };
    // After a long press, lifting the finger must not click: that would blur what it opened.
    const lift = (event: TouchEvent) => {
      if (!fired.current) return;
      fired.current = false;
      event.preventDefault();
    };
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("touchend", lift, { passive: false });
    return () => {
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("touchend", lift);
    };
  });

  const two = () => [...pointers.current.values()] as [Point, Point];

  function down(event: PointerEvent) {
    if ((event.target as HTMLElement).closest("textarea, input, button, video")) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    room.current?.setPointerCapture(event.pointerId);
    letGo();
    fired.current = false;
    if (pointers.current.size === 2) {
      const [a, b] = two();
      setMoving(new Map());
      gesture.current = {
        kind: "pinch",
        d: Math.hypot(a.x - b.x, a.y - b.y),
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
        from: view(),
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
    const hold = () => {
      if (event.pointerType === "mouse" || event.shiftKey) return;
      const at = toMap(sx, sy);
      const timer = setTimeout(() => {
        press.current = null;
        fired.current = true;
        gesture.current = null;
        setMoving(new Map());
        navigator.vibrate?.(12);
        latest.current(id, at);
      }, HOLD.ms);
      press.current = { timer, type: event.pointerType, x: sx, y: sy };
    };
    if (id !== undefined) {
      const movers = grab(id, event.shiftKey);
      if (movers) gesture.current = { kind: "item", movers, sx, sy, moved: false };
      if (movers !== false) hold();
      return;
    }
    gesture.current = event.shiftKey
      ? { kind: "box", sx, sy, moved: false }
      : { kind: "pan", sx, sy, from: view(), moved: false };
    hold();
  }

  function move(event: PointerEvent) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const p = press.current;
    if (
      p &&
      !stillHeld({
        pointerType: p.type,
        pointers: pointers.current.size,
        dx: event.clientX - p.x,
        dy: event.clientY - p.y,
      })
    )
      letGo();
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
      place.show({ ...zoomed, x: zoomed.x + cx - g.cx, y: zoomed.y + cy - g.cy });
      return;
    }
    const dx = event.clientX - g.sx;
    const dy = event.clientY - g.sy;
    if (!g.moved && Math.hypot(dx, dy) < dragSlop(event.pointerType)) return;
    g.moved = true;
    if (g.kind === "pan") place.show({ ...g.from, x: g.from.x + dx, y: g.from.y + dy });
    else if (g.kind === "box") boxed(boxBetween(g, event), false);
    else if (g.kind === "resize") sized(g.id, g.w + dx / view().scale, false);
    else {
      const { scale } = view();
      const at = (m: Mover) => ({ x: m.x + dx / scale, y: m.y + dy / scale });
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
    letGo();
    const g = gesture.current;
    if (g?.kind === "pinch" || g?.kind === "pan") place.settle();
    if (pointers.current.size > 0) {
      if (g?.kind === "pinch") gesture.current = null;
      return;
    }
    gesture.current = null;
    if (g?.kind === "resize")
      sized(g.id, g.moved ? g.w + (event.clientX - g.sx) / view().scale : null, true);
    if (!g || g.kind === "pinch" || g.kind === "resize" || !g.moved) {
      if (g?.kind === "pan" || g?.kind === "box") tap();
      return;
    }
    if (g.kind === "box") boxed(boxBetween(g, event), true);
    if (g.kind === "item") drop(g.movers);
  }

  const toMap = (clientX: number, clientY: number) => {
    const rect = room.current!.getBoundingClientRect();
    const at = view();
    return {
      x: (clientX - rect.left - at.x) / at.scale,
      y: (clientY - rect.top - at.y) / at.scale,
    };
  };

  /** The browser's own menu never opens on the map; a right click does what a long press does. */
  function menu(event: MouseEvent) {
    event.preventDefault();
    // The pointer is captured by the room, so the event's target is the room: look under it.
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (!target || target.closest("textarea, input, button, video, [data-own-keys]")) return;
    // A long press on a touch screen sends this too; the timer has it already.
    const type = (event.nativeEvent as globalThis.PointerEvent).pointerType;
    if (type ? type !== "mouse" : event.button !== 2) return;
    letGo();
    gesture.current = null;
    held(itemAt(target), toMap(event.clientX, event.clientY));
  }

  return {
    handlers: {
      onPointerDown: down,
      onPointerMove: move,
      onPointerUp: up,
      onPointerCancel: up,
      onContextMenu: menu,
    },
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
