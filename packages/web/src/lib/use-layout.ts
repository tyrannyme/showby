// The page's side of layout.ts: which layout applies now, the room an element
// has, and the visual viewport, which shrinks when the on-screen keyboard rises.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { layoutMode, type LayoutMode } from "./layout.ts";

function coarse(): boolean {
  return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
}

/** The layout for this window now. Safe to call outside React. */
export function currentLayout(): LayoutMode {
  if (typeof window === "undefined") return "desk";
  return layoutMode({ width: innerWidth, height: innerHeight, coarse: coarse() });
}

function subscribe(listener: () => void) {
  addEventListener("resize", listener);
  addEventListener("orientationchange", listener);
  const pointer = typeof matchMedia === "function" ? matchMedia("(pointer: coarse)") : null;
  pointer?.addEventListener("change", listener);
  return () => {
    removeEventListener("resize", listener);
    removeEventListener("orientationchange", listener);
    pointer?.removeEventListener("change", listener);
  };
}

export function useLayout(): LayoutMode {
  return useSyncExternalStore(subscribe, currentLayout, () => "desk");
}

/** True for either deck layout. */
export function useDeck(): boolean {
  return useLayout() !== "desk";
}

/**
 * The size of an element, kept current. It follows the element the ref holds
 * after each render, so a component that draws another element in its place
 * (the deck's frame instead of the desk's, after a resize) measures the new one.
 */
export function useSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const watched = useRef<{ element: HTMLElement; observer: ResizeObserver } | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (watched.current?.element === element) return;
    watched.current?.observer.disconnect();
    watched.current = null;
    if (!element) return;
    // Measured before the first paint too, so what is sized from it (a take)
    // is never drawn for a frame at nothing and then jumps to its size.
    const style = getComputedStyle(element);
    const width =
      element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height =
      element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (width > 0 || height > 0) setSize({ width, height });
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const box = entry.contentRect;
      setSize((old) =>
        old.width === box.width && old.height === box.height
          ? old
          : { width: box.width, height: box.height },
      );
    });
    observer.observe(element);
    watched.current = { element, observer };
  });
  // Unmounted, or hidden behind Activity: let go, and look again when shown.
  useLayoutEffect(
    () => () => {
      watched.current?.observer.disconnect();
      watched.current = null;
    },
    [],
  );
  return size;
}

/** The keyboard counts as up when it takes more than this from the visual viewport. */
const KEYBOARD_PX = 120;

/**
 * `--vv-height` and `--vv-top` size the deck to what is visible above the
 * keyboard; `data-keyboard` on <html> drops the home indicator's padding.
 */
export function useVisualViewport(enabled: boolean) {
  useEffect(() => {
    const root = document.documentElement;
    const view = window.visualViewport;
    if (!enabled || !view) return;
    // Some browsers shrink the layout viewport with the keyboard too, so the
    // keyboard is measured against the tallest view seen at this width.
    let width = 0;
    let tallest = 0;
    const update = () => {
      root.style.setProperty("--vv-height", `${Math.round(view.height)}px`);
      root.style.setProperty("--vv-top", `${Math.round(view.offsetTop)}px`);
      if (Math.round(view.width) !== width) {
        width = Math.round(view.width);
        tallest = 0;
      }
      tallest = Math.max(tallest, view.height, innerHeight);
      const keyboard = tallest - view.height > KEYBOARD_PX;
      if (keyboard) root.dataset.keyboard = "";
      else delete root.dataset.keyboard;
    };
    update();
    // A rotation changes the width and starts the measure again.
    addEventListener("orientationchange", update);
    view.addEventListener("resize", update);
    view.addEventListener("scroll", update);
    return () => {
      removeEventListener("orientationchange", update);
      view.removeEventListener("resize", update);
      view.removeEventListener("scroll", update);
      root.style.removeProperty("--vv-height");
      root.style.removeProperty("--vv-top");
      delete root.dataset.keyboard;
    };
  }, [enabled]);
}
