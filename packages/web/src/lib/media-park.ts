// A clip or sound that has played keeps the phone's media controls (a "Showby" player in the
// notification shade) for as long as its element holds a source. So an element that leaves the
// screen (its page hidden or gone) or the app (the tab in the background) is parked: paused, its
// place kept, and its source let go. It takes them back when it is on screen again.
import { useEffect } from "react";

interface Parked {
  src: string;
  time: number;
  playing: boolean;
}

const parked = new WeakMap<HTMLMediaElement, Parked>();

export function park(element: HTMLMediaElement) {
  if (parked.has(element)) return;
  const src = element.getAttribute("src");
  const playing = !element.paused;
  element.pause();
  if (!src) return;
  parked.set(element, { src, time: element.currentTime, playing });
  element.removeAttribute("src");
  element.load();
}

export function unpark(element: HTMLMediaElement) {
  const was = parked.get(element);
  if (!was) return;
  parked.delete(element);
  // A new source set while it was parked (a clip fetched whole by then) wins over the old one.
  if (!element.getAttribute("src")) element.setAttribute("src", was.src);
  if (was.time > 0) {
    element.addEventListener(
      "loadedmetadata",
      () => {
        element.currentTime = was.time;
      },
      { once: true },
    );
  }
  if (was.playing) void element.play().catch(() => {});
}

/** Parks the element while it is off screen or the app is in the background. */
export function useParkedMedia(ref: React.RefObject<HTMLMediaElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!(element instanceof HTMLMediaElement)) return;
    unpark(element);
    const follow = () => (document.visibilityState === "hidden" ? park(element) : unpark(element));
    document.addEventListener("visibilitychange", follow);
    return () => {
      document.removeEventListener("visibilitychange", follow);
      park(element);
    };
  }, [ref]);
}
