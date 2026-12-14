import { expect, test } from "bun:test";
import { park, unpark } from "./media-park.ts";

/** Enough of a media element for parking: a source, a place, and whether it plays. */
function element(src: string | null) {
  const attributes = new Map<string, string>(src ? [["src", src]] : []);
  const listeners: (() => void)[] = [];
  const e = {
    paused: false,
    currentTime: 7.5,
    loads: 0,
    plays: 0,
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    removeAttribute: (name: string) => void attributes.delete(name),
    pause: () => void (e.paused = true),
    play: async () => {
      e.plays++;
      e.paused = false;
    },
    load: () => void e.loads++,
    addEventListener: (_: string, listener: () => void) => void listeners.push(listener),
    metadata: () => listeners.splice(0).forEach((listener) => listener()),
  };
  return e;
}

test("off screen, a playing clip lets go of its source; back, it plays on from where it was", () => {
  const clip = element("blob:clip");
  park(clip as unknown as HTMLMediaElement);
  expect(clip.paused).toBe(true);
  expect(clip.getAttribute("src")).toBeNull();
  expect(clip.loads).toBe(1);
  clip.currentTime = 0;
  unpark(clip as unknown as HTMLMediaElement);
  expect(clip.getAttribute("src")).toBe("blob:clip");
  clip.metadata();
  expect(clip.currentTime).toBe(7.5);
  expect(clip.plays).toBe(1);
});

test("a paused clip stays paused when it comes back, and a source set meanwhile wins", () => {
  const clip = element("/api/files/1/0");
  clip.paused = true;
  park(clip as unknown as HTMLMediaElement);
  clip.setAttribute("src", "blob:whole");
  unpark(clip as unknown as HTMLMediaElement);
  expect(clip.getAttribute("src")).toBe("blob:whole");
  expect(clip.plays).toBe(0);
  // Parked twice, or with no source, nothing more happens.
  const empty = element(null);
  park(empty as unknown as HTMLMediaElement);
  unpark(empty as unknown as HTMLMediaElement);
  expect(empty.loads).toBe(0);
});
