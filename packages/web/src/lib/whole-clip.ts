// A clip small enough is fetched whole, in one request, and played from memory. A video element
// streams by itself in many ranged requests, and each one pays the trip to the server before its
// first byte, so a phone stalls on a clip the connection could carry many times over.
import { useEffect, useSyncExternalStore } from "react";
import { early } from "./early.ts";

/** Clips up to this size are fetched whole; larger ones stream as before. */
export const WHOLE_CLIP_BYTES = 40 * 1024 ** 2;
/** A clip no viewer holds stays in memory this long, for a viewer that comes back (full size). */
const LINGER_MS = 30_000;

interface View {
  /** 0 to 1 while it loads. */
  progress: number;
  /** The blob: address once it is whole; null if the fetch failed, so the viewer streams. */
  src: string | null | undefined;
}

interface Entry {
  view: View;
  holders: number;
  stop: AbortController;
  linger?: ReturnType<typeof setTimeout>;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

function update(entry: Entry, view: View) {
  entry.view = view;
  for (const listener of listeners) listener();
}

async function load(url: string, size: number, mime: string, entry: Entry) {
  try {
    const response = (await early(url)) ?? (await fetch(url, { signal: entry.stop.signal }));
    if (!response.ok || !response.body) throw new Error(`status ${response.status}`);
    const total = Number(response.headers.get("content-length")) || size;
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let got = 0;
    let shown = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.byteLength;
      const progress = Math.min(1, got / total);
      // A redraw for every hundredth, not for every chunk.
      if (progress - shown >= 0.01) {
        shown = progress;
        update(entry, { progress, src: undefined });
      }
    }
    const src = URL.createObjectURL(new Blob(parts as BlobPart[], { type: mime }));
    if (entry.stop.signal.aborted) return URL.revokeObjectURL(src);
    update(entry, { progress: 1, src });
  } catch {
    if (!entry.stop.signal.aborted) update(entry, { progress: 1, src: null });
  }
}

/** Holds the whole clip at `url`, fetching it if nothing holds it yet. Returns the release. */
export function holdClip(url: string, size: number, mime: string): () => void {
  let entry = entries.get(url);
  if (!entry) {
    entry = { view: { progress: 0, src: undefined }, holders: 0, stop: new AbortController() };
    entries.set(url, entry);
    void load(url, size, mime, entry);
  }
  const held = entry;
  held.holders++;
  clearTimeout(held.linger);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held.holders--;
    if (held.holders > 0) return;
    held.linger = setTimeout(() => {
      if (held.holders > 0) return;
      held.stop.abort();
      if (held.view.src) URL.revokeObjectURL(held.view.src);
      entries.delete(url);
    }, LINGER_MS);
  };
}

export function fetchesWhole(file: { size: number; kind: string }): boolean {
  return file.kind === "clip" && file.size > 0 && file.size <= WHOLE_CLIP_BYTES;
}

const NOTHING: View = { src: undefined, progress: 0 };

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/**
 * The address a clip's video plays from: its blob: address once it is whole, or the file's own
 * address for a clip too big, or one whose fetch failed. Undefined while it loads, with progress.
 */
export function useWholeClip(
  url: string,
  file: { size: number; kind: string; mime: string },
): { src: string | undefined; progress: number } {
  const whole = fetchesWhole(file);
  useEffect(
    () => (whole ? holdClip(url, file.size, file.mime) : undefined),
    [url, whole, file.size, file.mime],
  );
  const view = useSyncExternalStore(subscribe, () => entries.get(url)?.view ?? NOTHING);
  if (!whole || view.src === null) return { src: url, progress: 1 };
  return { src: view.src, progress: view.progress };
}
