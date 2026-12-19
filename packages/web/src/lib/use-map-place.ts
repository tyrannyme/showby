import { useEffect, useRef, useState, type RefObject } from "react";
import { between, type Place } from "./map-view";
import { reducedMotion } from "./motion";

/** How long a zoom key, fitting the map or going to a note glides. */
const GLIDE_MS = 140;
/** How long after the last wheel event the page catches up with the map. */
const IDLE_MS = 150;

const ease = (t: number) => 1 - (1 - t) ** 3;

/**
 * Where the map sits. While it moves (a pinch, a drag, the wheel, a glide), only `world`'s
 * transform and the zoom's `reading` change, outside React, so the notes are not drawn again
 * each frame; the page catches up when the movement settles, and the text is sharp again.
 */
export function useMapPlace(
  world: RefObject<HTMLElement | null>,
  reading: RefObject<HTMLElement | null>,
) {
  const [place, setState] = useState<Place | null>(null);
  const live = useRef<Place | null>(null);
  const glide = useRef<{ frame: number; to: Place } | null>(null);
  const idle = useRef<ReturnType<typeof setTimeout>>(undefined);

  const stop = () => {
    if (glide.current) cancelAnimationFrame(glide.current.frame);
    glide.current = null;
  };
  useEffect(() => () => (stop(), clearTimeout(idle.current)), []);

  function paint(next: Place) {
    live.current = next;
    const element = world.current;
    if (element) {
      element.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.scale})`;
      // One layer the compositor moves; dropped when it settles, so the text is drawn sharp.
      element.style.willChange = "transform";
    }
    if (reading.current) reading.current.textContent = `${Math.round(next.scale * 100)}%`;
  }

  /** The page catches up with where the map is. */
  function settle() {
    clearTimeout(idle.current);
    if (world.current) world.current.style.willChange = "";
    if (live.current) setState(live.current);
  }

  /** Put the map at once. */
  function set(next: Place) {
    stop();
    live.current = next;
    settle();
  }

  /** Move the map during a gesture; `settle` ends it, or a pause in the wheel. */
  function show(next: Place, wheel = false) {
    stop();
    paint(next);
    clearTimeout(idle.current);
    if (wheel) idle.current = setTimeout(settle, IDLE_MS);
  }

  /** Glide the map to `to` about `mid`, or put it there when motion is reduced. */
  function glideTo(to: Place, mid: { x: number; y: number }) {
    const from = live.current;
    if (!from || reducedMotion()) return set(to);
    stop();
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / GLIDE_MS);
      paint(between(from, to, ease(t), mid));
      if (t < 1) glide.current = { frame: requestAnimationFrame(step), to };
      else set(to);
    };
    glide.current = { frame: requestAnimationFrame(step), to };
  }

  return {
    place,
    /** Where the map is now, also mid-movement. */
    now: () => live.current ?? place,
    /** Where it is going: the end of a glide, else where it is. */
    goal: () => glide.current?.to ?? live.current ?? place,
    set,
    show,
    settle,
    glideTo,
  };
}
