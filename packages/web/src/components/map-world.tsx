import type { MapChange, MapView } from "@showby/protocol";
import { cn } from "cn";
import { useMemo, type CSSProperties, type ReactNode, type Ref } from "react";
import { NoteCard } from "@/components/map-note";
import type { StageState } from "@/components/stage";
import { client } from "@/lib/client";
import { routeArrows } from "@/lib/map-arrows";
import { byWord, FOUND, hue, PAD, TOP, type Box, type MapLayout, type Place } from "@/lib/map-view";

/** A change's number, shown on its card while the person steps through the changes. */
export function ChangeChip({ n, current }: { n: number; current?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px] leading-none font-semibold",
        current ? "bg-key text-key-foreground" : "bg-foreground text-background",
      )}
    >
      {n}
    </span>
  );
}

/** What an agent changed: a small dot, ringed in the card's own colour so it reads on any tint. */
export const DOT =
  "block size-[7px] rounded-full bg-foreground shadow-[0_0_0_2px_var(--tint,var(--raised))]";

/**
 * The map itself, at `view`: each frame's caption, the arrows, where moved notes were, the notes,
 * and what agents changed. `children` are drawn on the map with them.
 */
export function MapWorld({
  ref,
  map,
  layout,
  view,
  selected,
  moving,
  stepping,
  media,
  stage,
  deck,
  found,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  map: MapView;
  layout: MapLayout;
  view: Place;
  selected: number[];
  /** What a drag or the arrows are moving. */
  moving: Map<number, unknown>;
  /** The change the person stepped to; while there is one, every change shows its number. */
  stepping: MapChange | undefined;
  /** The selected picture or clip, which plays on `stage`. */
  media: number | undefined;
  stage: StageState | null;
  deck: boolean;
  /** What a search found, marked on the map. */
  found: Set<number>;
  children: ReactNode;
}) {
  const { frames, byId, noteBox, frameBox } = layout;
  const changeOf = new Map(map.changes.map((c, i) => [c.item, { ...c, n: i + 1 }]));
  const mark = (id: number, dot: string) => {
    const c = changeOf.get(id);
    if (!c) return null;
    if (stepping) return <ChangeChip n={c.n} current={stepping.item === id} />;
    return <span aria-label={`${c.what} since you looked`} className={dot} />;
  };
  const shown = map.notes.filter(
    (n) => !n.removed || changeOf.has(n.id) || selected.includes(n.id),
  );
  const colorOf = new Map(map.frames.map((f) => [f.id, f.color]));
  const tint = (frame: number | undefined): CSSProperties | undefined => {
    const color = frame === undefined ? undefined : colorOf.get(frame);
    return color ? ({ "--hue": hue(color) } as CSSProperties) : undefined;
  };
  const captions = frames.map((f) => {
    const box = frameBox(f);
    return { f, box, at: { x: box.x + PAD, y: box.y + TOP - 26 } };
  });

  const live = map.links.filter((l) => {
    const [a, b] = [byId.get(l.from), byId.get(l.to)];
    return !l.removed && a?.kind === "note" && b?.kind === "note" && !a.removed && !b.removed;
  });
  const boxes = new Map(layout.notes.map((n) => [n.id, noteBox(n)]));
  const arrows = useMemo(
    () =>
      routeArrows(
        live,
        boxes,
        (id) => (byId.get(id) as { frame?: number } | undefined)?.frame,
        captions.map(({ f, at }) => ({ ...at, w: Math.min(f.title.length * 8 + 12, 400), h: 16 })),
      ),
    // Redone whenever a box, a link or a caption changes.
    [JSON.stringify([...boxes]), JSON.stringify(live.map((l) => [l.id, l.from, l.to])), frames],
  );
  const moved = map.changes.flatMap((c) => {
    const note = byId.get(c.item);
    if (c.what !== "moved" || !c.from || note?.kind !== "note" || note.removed) return [];
    const box = noteBox(note);
    const was: Box = { x: c.from.x, y: c.from.y, w: box.w, h: box.h };
    const [arrow] = routeArrows(
      [{ id: note.id, from: -1, to: note.id }],
      new Map([
        [-1, was],
        [note.id, box],
      ]),
      () => undefined,
    );
    return [{ note, was, arrow }];
  });

  const one = selected.length === 1 ? byId.get(selected[0]!) : undefined;
  const aside = one && !one.removed && (one.kind === "note" ? noteBox(one) : undefined);

  return (
    <div
      ref={ref}
      className="absolute top-0 left-0 origin-top-left"
      style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
    >
      {captions.map(({ f, box, at }) => {
        const chosen = selected.includes(f.id);
        const empty = !layout.notes.some((n) => n.frame === f.id);
        return (
          <div key={f.id} className="map-hue" style={tint(f.id)}>
            {chosen && (
              // The selected frame: a line around its caption and notes.
              <div
                className="pointer-events-none absolute rounded-[12px] border-[1.5px] border-key"
                style={{
                  left: at.x - 9,
                  top: at.y - 9,
                  width: box.w - PAD * 2 + 18,
                  height: box.y + box.h - PAD - at.y + 18,
                }}
              />
            )}
            {empty && (
              <div
                className="pointer-events-none absolute rounded-[8px] border border-dashed border-(--ink)/40"
                style={{
                  left: at.x,
                  top: box.y + TOP,
                  width: box.w - PAD * 2,
                  height: box.h - TOP - PAD,
                }}
              />
            )}
            <div
              data-frame-title={f.id}
              className={cn(
                "absolute flex h-4 cursor-grab items-center gap-[7px] rounded-[3px] text-[11px] leading-none font-semibold tracking-[0.08em] whitespace-nowrap text-(--ink) uppercase",
                found.has(f.id) && !chosen && FOUND,
              )}
              style={{ left: at.x, top: at.y, maxWidth: box.w - PAD * 2 }}
            >
              <span className="truncate">{f.title}</span>
              {mark(f.id, DOT)}
            </div>
          </div>
        );
      })}
      <svg
        className="pointer-events-none absolute top-0 left-0 overflow-visible"
        width="1"
        height="1"
      >
        {arrows.map((a) => {
          const l = live.find((each) => each.id === a.id)!;
          const chosen = selected.includes(l.id);
          const near = selected.includes(l.from) || selected.includes(l.to);
          return (
            <g
              key={a.id}
              className={chosen ? "text-key" : near ? "text-foreground" : "text-(--arrow)"}
            >
              <path
                d={a.d}
                fill="none"
                stroke="currentColor"
                strokeWidth={chosen ? 2.25 : 1.5}
                strokeLinecap="round"
              />
              <path
                d={a.head}
                fill="currentColor"
                stroke="currentColor"
                strokeWidth={chosen ? 1 : 0}
                strokeLinejoin="round"
              />
              {/* A wider line nobody sees, so a click or a thumb finds the link. */}
              <path
                d={a.d}
                data-link={l.id}
                fill="none"
                stroke="transparent"
                strokeWidth={(deck ? 24 : 12) / view.scale}
                style={{ pointerEvents: "stroke" }}
                className="cursor-pointer"
              />
            </g>
          );
        })}
        {moved.map(({ note, arrow }) =>
          arrow ? (
            <g key={`was-${note.id}`} className="text-dim">
              <path
                d={arrow.d}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.25}
                strokeDasharray="3 4"
                strokeLinecap="round"
              />
              <path d={arrow.head} fill="currentColor" />
            </g>
          ) : null,
        )}
      </svg>
      {moved.map(({ note, was }) => (
        <div
          key={`was-${note.id}`}
          className="absolute flex items-center justify-center rounded-[8px] border border-dashed border-dim/50 text-[11px] text-dim"
          style={{ left: was.x, top: was.y, width: was.w, height: was.h }}
        >
          was here
        </div>
      ))}
      {shown.map((n) => (
        <NoteCard
          key={n.id}
          note={n}
          box={noteBox(n)}
          style={tint(n.frame)}
          selected={selected.includes(n.id)}
          lifted={moving.has(n.id)}
          mark={mark(n.id, DOT)}
          stage={media === n.id ? stage : null}
          keys={!deck}
          url={client.mapFileUrl(map.id, n.id)}
          found={found.has(n.id)}
          // Only one selected picture shows the corner that sizes it.
          sizes={!deck && media === n.id && selected.length === 1}
        />
      ))}
      {aside && one && (
        // Who wrote the selected note, quietly under it; the panel says the rest.
        <div
          className="pointer-events-none absolute z-[5] font-mono text-[10.5px] whitespace-nowrap text-dim"
          style={{ left: aside.x + 2, top: aside.y + aside.h + 5 }}
        >
          #{one.id} · {byWord(one.added.by)}
        </div>
      )}
      {children}
    </div>
  );
}
