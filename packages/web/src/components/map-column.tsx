import type { MapChange, MapFrame, MapNote, MapView } from "@showby/protocol";
import { cn } from "cn";
import { useColumnWidth } from "@/components/desk";
import { Key, KeyPair } from "@/components/key";
import { ChangeWords, Num } from "@/components/map-marks";
import { Note } from "@/components/note";
import type { StageState } from "@/components/stage";
import { client } from "@/lib/client";
import { bytes, clock, relative } from "@/lib/format";
import { MAP_KEYS, type MapAction } from "@/lib/keys";
import { byWord, changeMeta, itemName, linkedTo } from "@/lib/map-view";

export function Column({
  map,
  byId,
  chosen,
  next,
  selectChange,
  act,
  stage,
}: {
  map: MapView;
  byId: Map<number, MapNote | MapFrame>;
  chosen: MapNote | MapFrame | undefined;
  next: MapChange | undefined;
  selectChange: (c: MapChange) => void;
  act: (action: MapAction) => boolean;
  stage: StageState | null;
}) {
  const width = useColumnWidth();
  const who = [...new Set(map.changes.map((c) => c.by))].toSorted();
  const seenAt = map.seenAt ? new Date(map.seenAt) : null;
  return (
    <aside
      aria-label="Since you looked"
      className="flex shrink-0 flex-col overflow-y-auto border-l border-line bg-surface"
      style={{ width }}
    >
      <div className="flex h-12 shrink-0 items-center pr-4 pl-5">
        <h2 className="text-[15px] font-medium">Since you looked</h2>
        {seenAt && (
          <span className="ml-auto text-xs text-dim">
            since{" "}
            <span className="font-mono">
              {seenAt.toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
                hourCycle: "h23",
              })}
            </span>
            , {relative(map.seenAt!)}
          </span>
        )}
      </div>
      <p className="px-5 text-[13px] leading-[1.45] text-dim">
        {map.changes.length === 0 ? (
          "Nothing changed since you looked. What agents change shows here, marked on the map."
        ) : (
          <>
            <b className="font-medium text-foreground">
              {map.changes.length} {map.changes.length === 1 ? "change" : "changes"}
            </b>{" "}
            by{" "}
            {who.map((w, i) => (
              <span key={w}>
                {i === 0 ? "" : i === who.length - 1 ? " and " : ", "}
                <span className="font-mono text-foreground">{w}</span>
              </span>
            ))}
            . Each stays marked on the map until you have looked at it.
          </>
        )}
      </p>
      {map.changes.length > 0 && (
        <>
          <div className="mx-3 mt-3 flex flex-col gap-0.5">
            {map.changes.map((c, i) => {
              const item = byId.get(c.item);
              const file = item?.kind === "note" ? item.file : undefined;
              return (
                <button
                  key={c.item}
                  type="button"
                  onClick={() => selectChange(c)}
                  className={cn(
                    "grid grid-cols-[22px_1fr_auto] gap-x-2.5 rounded-(--radius) px-2 py-[9px] text-left",
                    next?.item === c.item && "bg-raised",
                  )}
                >
                  <span className="mt-px">
                    <Num n={i + 1} out={c.what === "removed"} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13.5px] leading-[1.38]">
                      <ChangeWords change={c} item={item} />
                    </span>
                    <span className="mt-[3px] flex items-center gap-1 truncate text-[11.5px] text-dim">
                      {changeMeta(c, map).join(" · ")}
                      {c.what === "removed" && (
                        <>
                          {" · "}
                          <Key>{MAP_KEYS.restore}</Key> Bring back
                        </>
                      )}
                    </span>
                  </span>
                  {file && item && (
                    <img
                      alt=""
                      src={
                        file.kind === "picture"
                          ? client.mapFileUrl(map.id, item.id)
                          : file.poster
                            ? client.mapFileUrl(map.id, item.id, true)
                            : undefined
                      }
                      className="h-9 w-16 self-center rounded-[2px] border border-line bg-stage object-cover"
                    />
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex gap-[18px] px-5 pt-2.5 text-xs text-dim">
            <KeyPair keys={[MAP_KEYS.nextChange]} next onClick={() => act({ type: "nextChange" })}>
              <span>Next change</span>
            </KeyPair>
            <KeyPair keys={[...MAP_KEYS.seenAll]} onClick={() => act({ type: "seenAll" })}>
              Mark all as seen
            </KeyPair>
          </div>
        </>
      )}
      <hr className="mt-4 border-line" />
      {chosen ? (
        <Selected map={map} item={chosen} act={act} stage={stage} />
      ) : (
        <p className="px-5 pt-3.5 text-[13px] text-dim">
          Select a note to see it here: click it, or press Tab.
        </p>
      )}
      <div className="mt-auto flex h-9 shrink-0 items-center justify-center gap-1.5 text-xs text-dim pointer-coarse:hidden">
        <Key>{MAP_KEYS.tab}</Key>next note
        <span className="w-3.5" />
        <Key>{MAP_KEYS.selectNone}</Key>select none
      </div>
    </aside>
  );
}

function Selected({
  map,
  item,
  act,
  stage,
}: {
  map: MapView;
  item: MapNote | MapFrame;
  act: (a: MapAction) => boolean;
  stage: StageState | null;
}) {
  const frameTitle =
    item.kind === "note" && item.frame !== undefined
      ? map.frames.find((f) => f.id === item.frame)?.title
      : undefined;
  const linked = item.kind === "note" ? linkedTo(item.id, map) : [];
  const file = item.kind === "note" ? item.file : undefined;
  const row = (k: string[], label: string, action: MapAction) => (
    <button
      key={label}
      type="button"
      onClick={() => act(action)}
      className="flex min-h-10 items-center gap-2.5 rounded-[calc(var(--radius)*1.4)] border border-line bg-raised px-2.5 text-[14px] whitespace-nowrap hover:border-dim"
    >
      {k.map((each) => (
        <Key key={each} className="h-[22px] min-w-[22px]">
          {each}
        </Key>
      ))}
      {label}
    </button>
  );
  const rows = item.removed
    ? [row([MAP_KEYS.restore], "Bring back", { type: "restore" })]
    : item.kind === "frame"
      ? [
          row([MAP_KEYS.edit], "Rename", { type: "edit" }),
          row([MAP_KEYS.remove], "Remove", { type: "remove" }),
        ]
      : [
          ...(file?.kind === "clip"
            ? [
                row([MAP_KEYS.play], stage?.transport.playing ? "Pause" : "Play here", {
                  type: "play",
                }),
              ]
            : []),
          ...(file
            ? [
                row([MAP_KEYS.open], "Open full size", { type: "open" }),
                row([MAP_KEYS.replace], "Replace the file", { type: "replace" }),
              ]
            : []),
          row([MAP_KEYS.edit], file ? "Rename" : "Change the words", { type: "edit" }),
          row([MAP_KEYS.link], "Link to a note", { type: "link" }),
          row([MAP_KEYS.toFrame], "Move to a frame", { type: "toFrame" }),
          ...(file ? [row([MAP_KEYS.download], "Download", { type: "download" })] : []),
          row([MAP_KEYS.remove], "Remove", { type: "remove" }),
        ];
  return (
    <>
      <div className="px-5 pt-3.5">
        <div className="flex items-center gap-2.5 text-xs whitespace-nowrap text-dim">
          <span className="font-mono text-key">#{item.id}</span>
          <span className="font-mono">{byWord(item.changed.by)}</span>
          <span>{relative(item.changed.at)}</span>
          {frameTitle && <span className="truncate">in {frameTitle}</span>}
        </div>
        {item.kind === "note" && !file ? (
          <Note
            text={item.text ?? ""}
            className="mt-1.5 text-[15px] leading-[1.42] text-foreground"
          />
        ) : (
          <h1 className="mt-1.5 text-[19px] leading-[1.32] font-medium break-words">
            {itemName(item)}
          </h1>
        )}
        {file && (
          <p className="mt-1 font-mono text-[11.5px] text-dim">
            {[
              file.kind,
              file.duration ? clock(file.duration) : undefined,
              file.width && file.height ? `${file.width}×${file.height}` : undefined,
              bytes(file.size),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
        {linked.length > 0 && (
          <div className="mt-3 flex flex-col gap-[5px] text-[12.5px] text-dim">
            {linked.map((id) => (
              <div key={id} className="flex gap-2.5 overflow-hidden whitespace-nowrap">
                <span className="w-[30px] shrink-0 font-mono text-[11px]">#{id}</span>
                <span className="truncate">{itemName(map.notes.find((n) => n.id === id))}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="mt-3.5 grid grid-cols-2 gap-1.5 px-5">{rows}</div>
    </>
  );
}
