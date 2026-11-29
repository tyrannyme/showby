// The ask that follows (R1). While the person looks at one ask, the page
// fetches the files of the one that comes up when it is answered, so that take
// is whole the moment it is on screen instead of arriving piece by piece. Each
// file's shape is kept too, so the next take is laid out right in its first frame.
import type { Ask } from "@showby/protocol";

export interface Shape {
  width: number;
  height: number;
}

/**
 * The ask that comes up when the one on screen is answered or put back, as
 * `shapeQueue` picks it: the next in the window, or the one before when it is
 * the last. Answering an ask shown from outside the window brings up the first.
 */
export function followingAsk(window: Ask[], index: number): Ask | null {
  if (index < 0) return window[0] ?? null;
  return window[index + 1] ?? window[index - 1] ?? null;
}

export type Warming = "picture" | "clip" | "sound";

/**
 * How each file of an ask is fetched ahead: the way its viewer will ask for it,
 * so the browser's cache answers the viewer (files are served immutable, and
 * vary by what asked for them). Pages and plain files are left until shown.
 */
export function warmPlan(
  ask: Pick<Ask, "id" | "files">,
  fileUrl: (askId: number, index: number) => string,
): { url: string; how: Warming }[] {
  return ask.files.flatMap((file, index) =>
    file.kind === "picture" || file.kind === "clip" || file.kind === "sound"
      ? [{ url: fileUrl(ask.id, index), how: file.kind }]
      : [],
  );
}

/** The shapes learned ahead, by file address; only the latest few are kept. */
const SHAPES_KEPT = 64;
const shapes = new Map<string, Shape>();

export function rememberShape(url: string, shape: Shape) {
  if (!(shape.width > 0 && shape.height > 0)) return;
  shapes.delete(url);
  shapes.set(url, shape);
  if (shapes.size > SHAPES_KEPT) shapes.delete(shapes.keys().next().value!);
}

/** The shapes already known for an ask's files, by index, to lay out its first frame. */
export function knownShapes(
  ask: Pick<Ask, "id" | "files">,
  fileUrl: (askId: number, index: number) => string,
): Record<number, Shape> {
  const known: Record<number, Shape> = {};
  ask.files.forEach((_, index) => {
    const shape = shapes.get(fileUrl(ask.id, index));
    if (shape) known[index] = shape;
  });
  return known;
}

/** What is being fetched ahead, by address, with how to let it go. */
const warming = new Map<string, () => void>();

/**
 * Fetch the files of `next` ahead, and let go of anything else fetched ahead,
 * except the files of the ask on screen: its viewers may still be reading
 * them from what was fetched. Nothing is fetched ahead when the browser asks
 * to save data.
 */
export function warmAhead(
  next: Ask | null,
  onScreen: Ask | null,
  fileUrl: (askId: number, index: number) => string,
) {
  const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
  const plan = next && !saveData ? warmPlan(next, fileUrl) : [];
  const keep = new Set(plan.map((item) => item.url));
  if (onScreen) for (const item of warmPlan(onScreen, fileUrl)) keep.add(item.url);
  for (const [url, release] of warming) {
    if (keep.has(url)) continue;
    release();
    warming.delete(url);
  }
  for (const item of plan) if (!warming.has(item.url)) warming.set(item.url, warm(item));
}

function warm({ url, how }: { url: string; how: Warming }): () => void {
  switch (how) {
    case "picture": {
      // Held, and decoded, until it is let go: the stage's <img> finds it ready.
      let picture: HTMLImageElement | null = new Image();
      picture.src = url;
      picture
        .decode()
        .then(() => {
          if (picture)
            rememberShape(url, { width: picture.naturalWidth, height: picture.naturalHeight });
        })
        .catch(() => {});
      return () => {
        picture = null;
      };
    }
    case "clip": {
      const clip = document.createElement("video");
      clip.muted = true;
      clip.preload = "auto";
      const shaped = () => rememberShape(url, { width: clip.videoWidth, height: clip.videoHeight });
      clip.addEventListener("loadedmetadata", shaped, { once: true });
      clip.src = url;
      return () => {
        clip.removeEventListener("loadedmetadata", shaped);
        clip.removeAttribute("src");
        clip.load();
      };
    }
    case "sound": {
      // The waveform is drawn from the whole file, fetched as the viewer fetches it.
      const stop = new AbortController();
      void fetch(url, { signal: stop.signal })
        .then((response) => response.arrayBuffer())
        .catch(() => {});
      return () => stop.abort();
    }
  }
}
