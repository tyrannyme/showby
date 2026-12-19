import type { MapChange, MapView } from "@showby/protocol";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Link2,
  Maximize2,
  Plus,
} from "lucide-react";
import { BarMenuButton, useOwnMenu } from "@/components/deck";
import { ChangeWords, Num } from "@/components/map-marks";
import { changeMeta } from "@/lib/map-view";

export function PhoneMap({
  map,
  canvas,
  changes,
  current,
  onStep,
  onNote,
  onLink,
  onOpen,
  onMore,
  onPick,
  full,
}: {
  map: MapView;
  canvas: React.ReactNode;
  changes: MapChange[];
  current: MapChange | undefined;
  onStep: (by: 1 | -1) => void;
  onNote: () => void;
  onLink: () => void;
  onOpen: () => void;
  /** The sheet with everything else the desk's keys do. */
  onMore: () => void;
  onPick: () => void;
  full: React.ReactNode;
}) {
  useOwnMenu(true);
  // While the keyboard is up, only the map shows: the rows below come back when it goes.
  const at = current ? changes.indexOf(current) : -1;
  const item = current && [...map.notes, ...map.frames].find((i) => i.id === current.item);
  const cell =
    "flex h-[52px] items-center justify-center gap-2 rounded-[calc(var(--radius)*1.4)] border border-line bg-raised text-[15px] active:bg-line [&>svg]:size-[18px] [&>svg]:text-dim";
  return (
    <>
      {canvas}
      <div className="flex h-11 shrink-0 items-center gap-1.5 typing:hidden border-t border-line bg-background pr-1 pl-4 whitespace-nowrap">
        <button
          type="button"
          onClick={onPick}
          aria-label={`${map.project}/${map.name}: open, make, rename or delete a map`}
          className="flex h-11 min-w-0 items-center gap-1.5 text-sm"
        >
          <span className="truncate font-mono text-dim">{map.project}</span>
          <span className="text-line">/</span>
          <span className="truncate font-medium">{map.name}</span>
          <ChevronDown className="size-3.5 shrink-0 text-dim" />
        </button>
        {changes.length > 0 && (
          <span className="ml-auto flex shrink-0 items-center text-[13px] text-dim">
            <span className="font-mono text-foreground">{at + 1}</span>&nbsp;of&nbsp;
            <span className="font-mono text-foreground">{changes.length}</span>&nbsp;changes
            <button
              type="button"
              aria-label="The change before"
              onClick={() => onStep(-1)}
              className="flex size-11 items-center justify-center text-foreground"
            >
              <ChevronLeft className="size-[22px]" />
            </button>
            <button
              type="button"
              aria-label="The next change"
              onClick={() => onStep(1)}
              className="-ml-2 flex size-11 items-center justify-center text-foreground"
            >
              <ChevronRight className="size-[22px]" />
            </button>
          </span>
        )}
      </div>
      {current && (
        <div className="grid grid-cols-[24px_1fr] gap-x-2.5 typing:hidden bg-background px-4 pt-0.5 pb-3.5">
          <span className="mt-px">
            <Num n={at + 1} out={current.what === "removed"} />
          </span>
          <div>
            <div className="text-[15px] leading-[1.38]">
              <ChangeWords change={current} item={item} />
            </div>
            <div className="mt-1 text-[12.5px] text-dim">
              {changeMeta(current, map).join(" · ")}
            </div>
          </div>
        </div>
      )}
      <div className="grid shrink-0 grid-cols-[1fr_1fr_1fr_1fr_64px] gap-1.5 typing:hidden border-t border-line bg-surface px-2.5 pt-2 pb-[calc(0.5rem+var(--deck-bottom))]">
        <button type="button" className={cell} onClick={onNote}>
          <Plus />
          Note
        </button>
        <button type="button" className={cell} onClick={onLink}>
          <Link2 />
          Link
        </button>
        <button type="button" className={cell} onClick={onOpen}>
          <Maximize2 />
          Open
        </button>
        <button type="button" className={cell} onClick={onMore}>
          <Ellipsis />
          More
        </button>
        <BarMenuButton className="h-[52px] w-auto border-key bg-key text-key-foreground" />
      </div>
      {full}
    </>
  );
}
