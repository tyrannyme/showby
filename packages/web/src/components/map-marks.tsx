import type { MapChange, MapFrame, MapNote } from "@showby/protocol";
import { cn } from "cn";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { itemName, spread, type Box, type Place } from "@/lib/map-view";

export function Num({ n, out }: { n: number; out?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[3px] px-1 font-mono text-[11px] font-semibold",
        out ? "border border-foreground text-foreground" : "bg-foreground text-background",
      )}
    >
      {n}
    </span>
  );
}

export function ChangeWords({
  change,
  item,
}: {
  change: MapChange;
  item: MapNote | MapFrame | undefined;
}) {
  return (
    <>
      <span className="mr-1.5 font-mono text-[11px] text-foreground">{change.what}</span>
      <span
        className={cn(change.what === "removed" && "text-dim line-through decoration-[#6a6a6a]")}
      >
        {itemName(item)}
      </span>
    </>
  );
}

/**
 * On the phone, a mark at the screen's edge for each change out of view, level with it. Each is a
 * small tab of its own on the edge, so it reads over whatever the map has under it; a tap goes to
 * the change.
 */
export function EdgeMarks({
  changes,
  byId,
  box,
  view,
  size,
  onPick,
}: {
  changes: MapChange[];
  byId: Map<number, MapNote | MapFrame>;
  box: (item: MapNote | MapFrame) => Box;
  view: Place;
  size: { width: number; height: number };
  onPick: (change: MapChange) => void;
}) {
  const out = changes.flatMap((c, i) => {
    const item = byId.get(c.item);
    if (!item) return [];
    const b = box(item);
    const left = view.x + b.x * view.scale;
    const right = left + b.w * view.scale;
    if (right > 0 && left < size.width) return [];
    const wish = view.y + (b.y + b.h / 2) * view.scale - 10;
    return [{ c, n: i + 1, side: left < 0 ? ("left" as const) : ("right" as const), wish }];
  });
  // Marks on one side keep apart, so two changes in nearly the same direction read as two.
  const tops = new Map<MapChange, number>();
  for (const side of ["left", "right"]) {
    const marks = out.filter((m) => m.side === side);
    const spaced = spread(
      marks.map((m) => m.wish),
      22,
      4,
      size.height - 24,
    );
    marks.forEach((m, k) => tops.set(m.c, spaced[k]!));
  }
  return out.map(({ c, n, side }) => (
    <button
      key={c.item}
      type="button"
      aria-label={`Go to change ${n}`}
      onClick={() => onPick(c)}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        "absolute flex h-5 items-center gap-px border border-line bg-raised font-mono",
        side === "right"
          ? "right-0 rounded-l-[4px] border-r-0 pr-0.5 pl-px"
          : "left-0 rounded-r-[4px] border-l-0 pr-px pl-0.5",
      )}
      style={{ top: tops.get(c) }}
    >
      {side === "left" && <ChevronLeft className="size-3.5" />}
      <Num n={n} out={c.what === "removed"} />
      {side === "right" && <ChevronRight className="size-3.5" />}
    </button>
  ));
}
