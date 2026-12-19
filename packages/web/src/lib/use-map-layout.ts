import type { MapView } from "@showby/protocol";
import { useLayoutEffect, useState, type RefObject } from "react";
import { mapLayout } from "./map-view";

/** The map's layout, with each note as tall as it is drawn inside `world`. */
export function useMapLayout(
  map: MapView,
  world: RefObject<HTMLElement | null>,
  moving: Map<number, { x: number; y: number }>,
) {
  const [heights, setHeights] = useState<Map<number, number>>(new Map());
  useLayoutEffect(() => {
    const element = world.current;
    if (!element) return;
    const read = () => {
      const next = new Map<number, number>();
      for (const el of element.querySelectorAll<HTMLElement>("[data-note]"))
        next.set(Number(el.dataset.note), el.offsetHeight);
      setHeights((was) =>
        was.size === next.size && [...next].every(([k, v]) => was.get(k) === v) ? was : next,
      );
    };
    read();
    const observer = new ResizeObserver(read);
    for (const el of element.querySelectorAll("[data-note]")) observer.observe(el);
    return () => observer.disconnect();
  });
  return mapLayout(map, moving, heights);
}
