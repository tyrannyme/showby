// The page's side of layout.ts: which layout applies now, the room an element
// has, and the visual viewport, which shrinks when the on-screen keyboard rises.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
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

/** The size of an element, kept current. */
export function useSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Measured once before the first paint too, so what is sized from it (a take)
  // is never drawn for a frame at nothing and then jumps to its size.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const style = getComputedStyle(element);
    const width =
      element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height =
      element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (width > 0 || height > 0) setSize({ width, height });
  }, [ref]);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** The keyboard counts as up when it takes more than this from the visual viewport. */
const KEYBOARD_PX = 120;

/**
 * Follows the visual viewport into CSS: `--vv-height` and `--vv-top` size the
 * deck to what is visible, so a field above the keyboard never hides behind
 * it, and `data-keyboard` on <html> drops the home indicator's padding while
 * the keyboard covers it.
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
