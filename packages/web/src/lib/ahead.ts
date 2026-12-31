// Fetches the next ask's files while the person looks at one, so its take is
// whole, and laid out right, in its first frame.
import type { Ask } from "@showby/protocol";
import { openPage } from "./page-open.ts";
import { drawsWaveform } from "./waveform.ts";

export interface Shape {
  width: number;
  height: number;
}

/** The ask `shapeQueue` brings up when the one on screen is answered or put back. */
export function followingAsk(window: Ask[], index: number): Ask | null {
  if (index < 0) return window[0] ?? null;
  return window[index + 1] ?? window[index - 1] ?? null;
}

export type Warming = "picture" | "clip" | "sound" | "page";

/** Fetched the way its viewer asks for it, so the cache answers the viewer (responses vary by what asked). */
export function warmPlan(
  ask: Pick<Ask, "id" | "files">,
  fileUrl: (askId: number, index: number) => string,
): { url: string; how: Warming }[] {
  return ask.files.flatMap((file, index) =>
    file.kind === "picture" ||
    file.kind === "clip" ||
    file.kind === "page" ||
    (file.kind === "sound" && drawsWaveform(file))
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

export function knownShape(url: string) {
  const shape = shapes.get(url);
  if (shape || typeof window === "undefined") return shape;
  // index.html can have the dimensions before the very first stage mounts.
  const early = window.showbyEarly?.pictures;
  if (!Array.isArray(early)) return;
  const image = early.find((picture) => picture.getAttribute("src") === url);
  if (image?.naturalWidth) return { width: image.naturalWidth, height: image.naturalHeight };
}

export function knownShapes(
  ask: Pick<Ask, "id" | "files">,
  fileUrl: (askId: number, index: number) => string,
): Record<number, Shape> {
  const known: Record<number, Shape> = {};
  ask.files.forEach((_, index) => {
    const shape = knownShape(fileUrl(ask.id, index));
    if (shape) known[index] = shape;
  });
  return known;
}

const warming = new Map<string, () => void>();

/** Lets go of anything else fetched ahead but the files on screen, which its viewers may still read. */
export function warmAhead(
  next: Ask | null,
  onScreen: Ask | null,
  fileUrl: (askId: number, index: number) => string,
) {
  const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
  const plan = next && !document.hidden && !saveData ? warmPlan(next, fileUrl) : [];
  const keep = new Set(plan.map((item) => item.url));
  if (onScreen) for (const item of warmPlan(onScreen, fileUrl)) keep.add(item.url);
  for (const [url, release] of warming) {
    if (keep.has(url)) continue;
    release();
    warming.delete(url);
  }
  for (const item of plan) if (!warming.has(item.url)) warming.set(item.url, warm(item));
}

/** The pictures of an ask that came while the tab was hidden, held until the page is back. */
let arrived: { id: number; pictures: HTMLImageElement[] } | null = null;

export function warmArrival(
  ask: Pick<Ask, "id" | "files"> | null,
  fileUrl: (askId: number, index: number) => string,
) {
  if (arrived?.id === ask?.id) return;
  const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
  arrived = ask && {
    id: ask.id,
    pictures: (saveData ? [] : warmPlan(ask, fileUrl))
      .filter(({ how }) => how === "picture")
      .map(({ url }) => Object.assign(new Image(), { src: url })),
  };
}

function warm({ url, how }: { url: string; how: Warming }): () => void {
  switch (how) {
    case "picture": {
      // Held, and decoded, until it is let go: the stage's <img> finds it ready.
      let picture: HTMLImageElement | null = new Image();
      picture.fetchPriority = "low";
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
    case "page":
      // Where it opens, and whether it waits to be started, is known before it is on screen.
      void openPage(url).catch(() => {});
      return () => {};
    case "clip": {
      const clip = document.createElement("video");
      clip.muted = true;
      clip.preload = "metadata";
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

/** Decode the first picture before revealing an ask. The file viewer handles
 * a broken image. Other files still stream directly into their viewers. */
export async function preparePicture(
  ask: Ask | undefined,
  fileUrl: (id: number, index: number) => string,
  index = 0,
) {
  if (!ask || ask.files[index]?.kind !== "picture") return;
  const url = fileUrl(ask.id, index);
  if (knownShape(url)) return;
  const image = new Image();
  image.src = url;
  if (!image.complete) await image.decode().catch(() => {});
  rememberShape(url, { width: image.naturalWidth, height: image.naturalHeight });
}
