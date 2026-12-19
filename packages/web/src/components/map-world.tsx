import type { MapChange, MapView } from "@showby/protocol";
import { cn } from "cn";
import type { ReactNode, Ref } from "react";
import { Key } from "@/components/key";
import { Num } from "@/components/map-marks";
import { NoteCard } from "@/components/map-note";
import type { StageState } from "@/components/stage";
import { client } from "@/lib/client";
import { MAP_KEYS } from "@/lib/keys";
import { between, FOUND, type MapLayout, type Place } from "@/lib/map-view";

/**
 * The map itself, at `view`: frames, links, where moved notes were, the notes, and each change's
 * mark above its item. `children` are drawn on the map with them.
 */
export function MapWorld({
  ref,
  map,
  layout,
  view,
  selected,
  next,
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
  next: MapChange | undefined;
  /** The selected picture or clip, which plays on `stage`. */
  media: number | undefined;
  stage: StageState | null;
  deck: boolean;
  /** What a search found, marked on the map. */
  found: Set<number>;
  children: ReactNode;
}) {
  const { notes, frames, byId, noteBox, frameBox, boxOf } = layout;
  const changes = map.changes;
  const changeOf = new Map(changes.map((c, i) => [c.item, { ...c, n: i + 1 }]));
  return (
    <div
      ref={ref}
      className="absolute top-0 left-0 origin-top-left"
      style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
    >
      {frames.map((f) => {
        const box = frameBox(f);
        const count = notes.filter((n) => n.frame === f.id).length;
        return (
          <div
            key={f.id}
            className={cn(
              "absolute rounded-(--radius) border bg-background",
              selected.includes(f.id)
                ? "border-key"
                : changeOf.has(f.id)
                  ? "border-foreground"
                  : "border-line",
              found.has(f.id) && FOUND,
            )}
            style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
          >
            <div
              data-frame-title={f.id}
              className="absolute top-0 left-0 flex h-8 cursor-grab items-baseline gap-2 pt-[9px] pl-3 text-[13px] font-medium whitespace-nowrap"
            >
              {f.title}
              <span className="font-mono text-[11px] font-normal text-dim">{count}</span>
            </div>
          </div>
        );
      })}
      <svg
        className="pointer-events-none absolute top-0 left-0 overflow-visible"
        width="1"
        height="1"
      >
        {map.links
          .filter((l) => !l.removed)
          .map((l) => {
            const a = byId.get(l.from);
            const b = byId.get(l.to);
            if (a?.kind !== "note" || b?.kind !== "note" || a.removed || b.removed) return null;
            const line = between(noteBox(a), noteBox(b));
            const chosen = selected.includes(l.id);
            const on = chosen || selected.includes(l.from) || selected.includes(l.to);
            return (
              <g key={l.id}>
                <line
                  {...line}
                  strokeWidth={chosen ? 2.5 : on ? 1.25 : 1}
                  className={
                    on ? "stroke-key" : changeOf.has(l.id) ? "stroke-foreground" : "stroke-dim/55"
                  }
                />
                {/* A wider line nobody sees, so a click or a thumb finds the link. */}
                <line
                  {...line}
                  data-link={l.id}
                  stroke="transparent"
                  strokeWidth={(deck ? 24 : 12) / view.scale}
                  style={{ pointerEvents: "stroke" }}
                  className="cursor-pointer"
                />
              </g>
            );
          })}
        {changes.map((c) => {
          const note = byId.get(c.item);
          if (c.what !== "moved" || !c.from || note?.kind !== "note" || note.removed) return null;
          const ghost = { x: c.from.x, y: c.from.y, w: note.w, h: 62 };
          const line = between(ghost, noteBox(note));
          const angle = Math.atan2(line.y2 - line.y1, line.x2 - line.x1);
          const head = (turn: number) =>
            `${line.x2 - 6 * Math.cos(angle + turn)},${line.y2 - 6 * Math.sin(angle + turn)}`;
          return (
            <g key={`was-${c.item}`} className="stroke-foreground" fill="none">
              <line {...line} strokeDasharray="3 3" />
              <path d={`M${head(-0.5)} L${line.x2},${line.y2} L${head(0.5)}`} />
            </g>
          );
        })}
      </svg>
      {changes.map((c) => {
        const note = byId.get(c.item);
        if (c.what !== "moved" || !c.from || note?.kind !== "note" || note.removed) return null;
        return (
          <div
            key={`was-${c.item}`}
            className="absolute flex items-center justify-center rounded-(--radius) border border-dashed border-[#5a5a5a] font-mono text-[11px] text-dim"
            style={{ left: c.from.x, top: c.from.y, width: note.w, height: 62 }}
          >
            #{note.id} was here
          </div>
        );
      })}
      {map.notes
        .filter((n) => !n.removed || changeOf.has(n.id) || selected.includes(n.id))
        .map((n) => (
          <NoteCard
            key={n.id}
            note={n}
            box={noteBox(n)}
            selected={selected.includes(n.id)}
            changed={changeOf.has(n.id)}
            stage={media === n.id ? stage : null}
            keys={!deck}
            url={client.mapFileUrl(map.id, n.id)}
            found={found.has(n.id)}
            // Only one selected picture shows the corner that sizes it.
            sizes={!deck && media === n.id && selected.length === 1}
          />
        ))}
      {[...changeOf.values()].map((c) => {
        const item = byId.get(c.item);
        if (!item) return null;
        const box = boxOf(item);
        return (
          <div
            key={`mark-${c.item}`}
            className="pointer-events-none absolute flex h-[18px] items-center gap-1.5 font-mono text-[11px] whitespace-nowrap"
            style={{ left: box.x, top: box.y - 23 }}
          >
            <Num n={c.n} out={c.what === "removed"} />
            {c.what}
            {!deck && next?.item === c.item && (
              <Key next className="h-[18px] min-w-[18px] text-[11px]">
                {MAP_KEYS.nextChange}
              </Key>
            )}
          </div>
        );
      })}
      {children}
    </div>
  );
}
