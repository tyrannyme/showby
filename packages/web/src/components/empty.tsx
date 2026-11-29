// The empty queue (T3): when nothing waits, the person's own page. Their
// backdrop fills the area where a take would be, edge to edge, with their
// words at the bottom left over a plain scrim; beside it, what was put back,
// what waits for a second look, and their last answers. The backdrop is drawn
// only here, so a take is always judged against the neutral room.
import {
  anchorPosition,
  type Backdrop,
  backdropFor,
  type BackdropScheme,
  chosenScrim,
  EMPTY_HEADLINE,
  EMPTY_LINE,
  type EmptyPage,
  parseColour,
  pixelsDefault,
  placeImage,
  type Rgba,
  safeScrim,
  scrimNeeded,
  type Size,
  wordsContrast,
} from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "wouter";
import { PluginPanels } from "@/plugins";
import { client } from "@/lib/client";
import { can, keys, useMe } from "@/lib/data";
import { answerRows, type AnswerRow } from "@/lib/empty";
import { relative } from "@/lib/format";
import { useSize } from "@/lib/use-layout";
import { Thumb } from "./deck";
import { ProjectIcon } from "./project-icon";
import { Waiting } from "./waiting";

// ---------------------------------------------------------------- data

/** The person's backdrop and words. */
export function useEmptyPage(enabled = true) {
  return useQuery({
    queryKey: keys.emptyPage,
    queryFn: () => client.emptyPage(),
    enabled,
    staleTime: 60_000,
  });
}

/** The last eight answered asks, newest first. */
export function useLastAnswers(enabled = true) {
  return useQuery({
    queryKey: keys.lastAnswers,
    queryFn: async () => answerRowsWithAsks((await client.lastAnswers({ limit: 8 })).asks),
    enabled,
  });
}

function answerRowsWithAsks(asks: Parameters<typeof answerRows>[0]) {
  const byId = new Map(asks.map((ask) => [ask.id, ask]));
  return answerRows(asks).map((row) => ({ row, ask: byId.get(row.id)! }));
}

// ---------------------------------------------------------------- the room's colours

function subscribeRoot(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-scheme", "data-theme", "style"],
  });
  return () => observer.disconnect();
}

/** The scheme the page is in now, and a key that changes with any theme change. */
function rootKey(): string {
  const root = document.documentElement;
  return `${root.dataset.scheme ?? "dark"}|${root.dataset.theme ?? ""}|${root.getAttribute("style") ?? ""}`;
}

export function useScheme(): BackdropScheme {
  const key = useSyncExternalStore(subscribeRoot, rootKey, () => "dark||");
  return key.startsWith("light") ? "light" : "dark";
}

const FALLBACK: Record<BackdropScheme, { text: string; stage: string }> = {
  dark: { text: "#e8e8e8", stage: "#0e0e0e" },
  light: { text: "#161616", stage: "#d6d6d6" },
};

/** The words' colour and the stage colour the scrim is made of, as the theme sets them now. */
export function useRoomColours(): { text: Rgba; stage: Rgba; scheme: BackdropScheme } {
  const key = useSyncExternalStore(subscribeRoot, rootKey, () => "dark||");
  const scheme: BackdropScheme = key.startsWith("light") ? "light" : "dark";
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string): Rgba => {
    const value = style.getPropertyValue(name).trim();
    return parseColour(value).rgba ?? (parseColour(fallback).rgba as Rgba);
  };
  return {
    text: read("--foreground", FALLBACK[scheme].text),
    stage: read("--stage", FALLBACK[scheme].stage),
    scheme,
  };
}

// ---------------------------------------------------------------- reading the picture

const loaded = new Map<string, Promise<HTMLImageElement>>();

function loadImage(url: string): Promise<HTMLImageElement> {
  let found = loaded.get(url);
  if (!found) {
    found = new Promise((resolve, reject) => {
      const image = new Image();
      image.decoding = "async";
      image.addEventListener("load", () => resolve(image), { once: true });
      image.addEventListener(
        "error",
        () => reject(new Error("The backdrop could not be loaded.")),
        {
          once: true,
        },
      );
      image.src = url;
    });
    loaded.set(url, found);
    found.catch(() => loaded.delete(url));
  }
  return found;
}

/** One sample per this many CSS pixels: about the size of a letter's stroke at headline size. */
const SAMPLE = 6;

/**
 * The colours under the words, as the picture lands in the area: the picture
 * drawn small, at its fit and anchor, over the stage colour, then read back
 * inside the words' box.
 */
function samplePixels(
  image: HTMLImageElement,
  area: Size,
  box: { x: number; y: number; width: number; height: number },
  backdrop: Backdrop,
  stage: Rgba,
): Rgba[] {
  const width = Math.max(1, Math.round(area.width / SAMPLE));
  const height = Math.max(1, Math.round(area.height / SAMPLE));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return [];
  context.fillStyle = `rgb(${stage[0]} ${stage[1]} ${stage[2]})`;
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  const placed = placeImage(
    { width: image.naturalWidth, height: image.naturalHeight },
    { width, height },
    backdrop.fit,
    backdrop.anchor,
  );
  context.drawImage(image, placed.x, placed.y, placed.width, placed.height);
  const x = Math.max(0, Math.floor(box.x / SAMPLE));
  const y = Math.max(0, Math.floor(box.y / SAMPLE));
  const w = Math.max(1, Math.min(width - x, Math.ceil(box.width / SAMPLE)));
  const h = Math.max(1, Math.min(height - y, Math.ceil(box.height / SAMPLE)));
  let data: Uint8ClampedArray;
  try {
    data = context.getImageData(x, y, w, h).data;
  } catch {
    return [];
  }
  const pixels: Rgba[] = [];
  for (let i = 0; i < data.length; i += 4) pixels.push([data[i]!, data[i + 1]!, data[i + 2]!, 1]);
  return pixels;
}

export interface BackdropLook {
  /** The picture's own size, once loaded. */
  natural: Size | null;
  rendering: "crisp" | "smooth";
  /** The scrim in use, from 0 to 1. */
  scrim: number;
  /** The least scrim that keeps the words at 4.5:1 over this picture. */
  needed: number;
  /** How the words read with the scrim in use, the worst spot under them; null until measured. */
  contrast: number | null;
}

/**
 * How a backdrop is drawn in an area: crisp or smooth pixels, and the scrim
 * that keeps the words readable. Until the picture is read, the scrim that
 * works over any picture at all, so the words are never unreadable.
 */
export function useBackdropLook(
  backdrop: Backdrop | undefined,
  area: Size,
  box: { x: number; y: number; width: number; height: number } | null,
): BackdropLook {
  const colours = useRoomColours();
  const [natural, setNatural] = useState<Size | null>(null);
  const [pixels, setPixels] = useState<Rgba[] | null>(null);
  const url = backdrop?.url;
  const boxKey = box
    ? `${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.width)},${Math.round(box.height)}`
    : "";
  const stageKey = colours.stage.join(",");

  useEffect(() => {
    setNatural(null);
    setPixels(null);
    if (!url) return;
    let live = true;
    void loadImage(url)
      .then((image) => {
        if (live) setNatural({ width: image.naturalWidth, height: image.naturalHeight });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [url]);

  useEffect(() => {
    if (!backdrop || !natural || !box || area.width < 1 || area.height < 1) return;
    let live = true;
    void loadImage(backdrop.url).then((image) => {
      if (live) setPixels(samplePixels(image, area, box, backdrop, colours.stage));
    });
    return () => {
      live = false;
    };
    // The box and colours are compared by value, so a re-render does not read the picture again.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [
    backdrop?.url,
    backdrop?.fit,
    backdrop?.anchor,
    natural,
    area.width,
    area.height,
    boxKey,
    stageKey,
  ]);

  const safe = safeScrim(colours.text, colours.stage);
  const needed =
    pixels && pixels.length > 0 ? scrimNeeded(colours.text, colours.stage, pixels) : safe;
  const scrim = chosenScrim(backdrop?.scrim ?? null, needed);
  const contrast =
    pixels && pixels.length > 0 ? wordsContrast(colours.text, colours.stage, pixels, scrim) : null;
  const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  const rendering =
    backdrop?.pixels === "crisp" || backdrop?.pixels === "smooth"
      ? backdrop.pixels
      : natural
        ? pixelsDefault(natural, area, backdrop?.fit ?? "cover", dpr)
        : "smooth";
  return { natural, rendering, scrim, needed, contrast };
}

// ---------------------------------------------------------------- the scene

export interface SceneWords {
  headline: string;
  line: React.ReactNode;
  /** A way out, as for a paused project: a button under the line. */
  action?: React.ReactNode;
}

/** The person's words, or the built-in ones. */
export function personWords(page: EmptyPage | undefined): { headline: string; line: string } {
  return { headline: page?.headline ?? EMPTY_HEADLINE, line: page?.line ?? EMPTY_LINE };
}

/**
 * The area where a take would be, when nothing waits: the backdrop edge to
 * edge, the scrim, and the words at the bottom left. Without a backdrop, the
 * same words on the neutral stage. `deck` is the phone's size of type.
 */
export function EmptyScene({
  backdrop,
  words,
  deck,
  below,
  className,
  footer = 0,
  after,
  onLook,
  rise,
}: {
  backdrop: Backdrop | undefined;
  words: SceneWords;
  deck?: boolean;
  /** The queue's empty room as it appears: the words rise into place (docs/architecture.md, "Motion"). */
  rise?: boolean;
  /** Under the words: the plugin slot. */
  below?: React.ReactNode;
  className?: string;
  /** Space kept clear at the bottom, as for the deck's list peeking up: a CSS length. */
  footer?: number | string;
  /**
   * What scrolls up over the picture after the words, as the phone's lists:
   * the picture stays put, and the words and the scrim move with the lists.
   */
  after?: React.ReactNode;
  onLook?: (look: BackdropLook) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const block = useRef<HTMLDivElement>(null);
  const area = useSize(root);
  const wordsSize = useSize(block);
  const box =
    block.current && root.current && wordsSize.height > 0
      ? {
          x: block.current.offsetLeft,
          y: block.current.offsetTop,
          width: wordsSize.width,
          height: wordsSize.height,
        }
      : null;
  const look = useBackdropLook(backdrop, area, box);
  // The backdrop fades in once it has loaded, rather than popping in late.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const lookKey = `${look.scrim}|${look.contrast}|${look.rendering}|${look.needed}`;
  useEffect(() => {
    onLook?.(look);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [lookKey]);

  // The scrim holds full strength from the bottom to just above the words, then fades out.
  const plateau = box
    ? after
      ? wordsSize.height + 24
      : Math.max(0, area.height - box.y + 24)
    : area.height * 0.4;
  const fade = Math.min(360, Math.max(160, area.height * 0.3));
  const strength = `color-mix(in srgb, var(--stage) ${(look.scrim * 100).toFixed(1)}%, transparent)`;
  const scrim = backdrop
    ? `linear-gradient(to top, ${strength} 0px, ${strength} ${plateau}px, transparent ${plateau + fade}px)`
    : undefined;
  const wordsBlock = (
    <div
      ref={block}
      className={cn(
        "flex max-w-full flex-col self-start",
        deck ? "px-6 pb-6" : "px-[clamp(2rem,4.5vw,4.5rem)] pb-[clamp(2rem,6vh,4.5rem)]",
      )}
      style={{ marginBottom: after ? 0 : footer }}
    >
      <h1
        className={cn(
          "font-semibold tracking-[-0.025em] text-balance text-foreground",
          rise && "rise",
          deck
            ? "max-w-[15ch] text-[34px] leading-[1.06]"
            : "max-w-[22ch] text-[clamp(2.25rem,4vw,4rem)] leading-[1.02]",
        )}
      >
        {words.headline}
      </h1>
      <p
        className={cn(
          "mt-3 max-w-[44ch] leading-[1.45] text-pretty",
          rise && "rise",
          deck ? "text-[16px]" : "text-[17px] md:mt-4",
          backdrop ? "text-foreground" : "text-dim",
        )}
      >
        {words.line}
      </p>
      {words.action && rise ? (
        <div className="rise flex flex-col">{words.action}</div>
      ) : (
        words.action
      )}
      {below}
    </div>
  );
  return (
    <div
      ref={root}
      data-empty-scene
      data-backdrop={backdrop ? backdrop.url : undefined}
      className={cn(
        "relative isolate flex min-h-0 flex-1 flex-col overflow-hidden bg-stage",
        className,
      )}
    >
      {backdrop && (
        <>
          <img
            src={backdrop.url}
            alt=""
            draggable={false}
            onLoad={() => setLoadedUrl(backdrop.url)}
            data-loaded={loadedUrl === backdrop.url ? "" : undefined}
            className="backdrop-in pointer-events-none absolute inset-0 -z-10 size-full select-none"
            style={{
              objectFit: backdrop.fit,
              objectPosition: anchorPosition(backdrop.anchor),
              imageRendering: look.rendering === "crisp" ? "pixelated" : "auto",
            }}
          />
          {!after && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 -z-10"
              style={{ background: scrim }}
            />
          )}
        </>
      )}
      {after ? (
        <div className="absolute inset-0 overflow-y-auto overscroll-contain">
          <div
            className="flex flex-col"
            style={{
              minHeight: `calc(100% - ${typeof footer === "number" ? `${footer}px` : footer})`,
              background: scrim,
            }}
          >
            <div className="flex-1" />
            {wordsBlock}
          </div>
          {after}
        </div>
      ) : (
        <>
          <div className="flex-1" />
          {wordsBlock}
        </>
      )}
    </div>
  );
}

/** The plugin panels for the empty queue (`queue.empty`), under the words. */
export function EmptyPanels() {
  return (
    <div className="mt-5 flex max-w-xl flex-col gap-3 empty:hidden">
      <PluginPanels slot="queue.empty" />
    </div>
  );
}

// ---------------------------------------------------------------- the lists

/** A heading over one of the column's lists. */
export function ListHead({
  children,
  right,
}: {
  children: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <h2 className="flex items-baseline gap-2 px-5 pt-5 pb-2 text-[13px] font-medium text-dim">
      <span className="flex-1">{children}</span>
      {right !== undefined && <span className="font-mono text-xs tabular">{right}</span>}
    </h2>
  );
}

const TONE: Record<AnswerRow["tone"], string> = {
  chosen: "text-ok",
  none: "text-danger",
  line: "text-foreground",
};

/** "Your last answers": the last eight answered asks, each opening its page in the record. */
export function LastAnswers({ deck }: { deck?: boolean }) {
  const me = useMe();
  const watch = can(me.data?.scopes, "watch");
  const answers = useLastAnswers(watch);
  if (!watch) return null;
  return (
    <section aria-label="Your last answers">
      <ListHead>Your last answers</ListHead>
      {answers.isPending && (
        <Waiting className="px-5 pb-3 text-sm text-dim">Reading your answers…</Waiting>
      )}
      {answers.data?.length === 0 && (
        <p className="px-5 pb-4 text-sm text-dim">
          Nothing answered yet. Your answers will show here.
        </p>
      )}
      <ul className="flex flex-col pb-2">
        {answers.data?.map(({ row, ask }) => (
          <li key={row.id}>
            <Link
              href={`/record/${row.id}`}
              className={cn(
                "flex items-center gap-3 px-5 transition-colors hover:bg-raised/60",
                deck ? "min-h-[60px] py-2" : "min-h-14 py-2",
              )}
            >
              <Thumb ask={ask} index={row.file} className="h-9 w-14 rounded-[3px]" />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span
                    className={cn(
                      "max-w-[55%] shrink-0 truncate text-sm font-medium",
                      TONE[row.tone],
                    )}
                  >
                    {row.tone === "line" ? `“${row.word}”` : row.word}
                  </span>
                  <span className="min-w-0 truncate text-sm text-foreground/90">
                    {row.question}
                  </span>
                </span>
                <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-dim">
                  <ProjectIcon project={row.project} size={14} />
                  <span className="min-w-0 truncate font-mono">{row.where}</span>
                  <span className="shrink-0 font-mono">· {relative(row.at)}</span>
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The backdrop for the page's scheme now, when the person set one. */
export function useBackdrop(enabled = true): {
  page: EmptyPage | undefined;
  backdrop: Backdrop | undefined;
} {
  const page = useEmptyPage(enabled);
  const scheme = useScheme();
  return { page: page.data, backdrop: backdropFor(page.data, scheme) };
}
