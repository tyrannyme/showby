import type { MapNote } from "@showby/protocol";
import { cn } from "cn";
import { Play } from "lucide-react";
import { Key } from "@/components/key";
import { Note } from "@/components/note";
import type { StageState } from "@/components/stage";
import { FileView, useTransportState } from "@/components/take";
import { clock } from "@/lib/format";
import { MAP_KEYS } from "@/lib/keys";
import type { CSSProperties, ReactNode } from "react";
import { FOUND, type Box } from "@/lib/map-view";

export function NoteCard({
  note,
  box,
  style,
  selected,
  lifted,
  mark,
  stage,
  keys: caps,
  url,
  found,
  sizes,
}: {
  note: MapNote;
  box: Box;
  /** Its frame's hue, which tints it. */
  style: CSSProperties | undefined;
  selected: boolean;
  /** Being dragged. */
  lifted: boolean;
  /** What an agent changed, on its corner. */
  mark: ReactNode;
  stage: StageState | null;
  keys: boolean;
  url: string;
  found: boolean;
  /** Draws the corner that sizes a picture or clip. */
  sizes: boolean;
}) {
  const card = cn(
    style && "map-hue",
    "absolute rounded-[8px] text-[13px] leading-[1.42] text-foreground cursor-grab",
    note.removed
      ? "border border-dashed border-dim/60 bg-transparent"
      : "bg-(--tint) shadow-[0_1px_2px_var(--shade)]",
    lifted && "z-10 shadow-[0_8px_20px_rgba(0,0,0,0.18)]",
    // The selected one sits over its neighbours, so a picture being sized shows whole.
    selected ? "z-[5] outline-2 outline-offset-2 outline-key" : found && FOUND,
  );
  const at = { ...style, left: box.x, top: box.y, width: note.w };
  if (!note.file) {
    return (
      <div data-note={note.id} className={cn(card, "px-[14px] py-[11px]")} style={at}>
        <Note
          text={note.text ?? ""}
          className={cn(
            "gap-[5px] text-foreground [&_li]:marker:text-dim [&_strong]:font-[550]",
            note.removed && "text-dim line-through decoration-dim",
          )}
        />
        {mark && <span className="absolute top-[6px] right-[6px]">{mark}</span>}
      </div>
    );
  }
  const f = note.file;
  const ratio = f.width && f.height ? Math.min(1.5, Math.max(0.3, f.height / f.width)) : 0.5625;
  const shot = Math.round(note.w * ratio);
  return (
    <div data-note={note.id} className={card} style={at}>
      <div
        className="relative overflow-hidden rounded-t-[8px] border-b border-(--edge) bg-stage"
        style={{ height: shot }}
      >
        {stage && f.kind === "clip" ? (
          <FileView ask={stage.ask} index={0} transport={stage.transport} focused visible />
        ) : f.kind === "picture" ? (
          <img src={url} alt={f.name} draggable={false} className="size-full object-cover" />
        ) : f.poster ? (
          <img
            src={`${url}/poster`}
            alt={f.name}
            draggable={false}
            className="size-full object-cover"
          />
        ) : null}
      </div>
      {f.kind === "clip" &&
        (stage ? (
          <LivePlayRow stage={stage} caps={caps} />
        ) : (
          <PlayLine time={0} length={f.duration ?? 0} playing={false} />
        ))}
      <p
        className={cn(
          "px-[14px] pt-2 pb-[11px] text-[11.5px] leading-[1.4]",
          note.caption ? "break-words" : "truncate whitespace-nowrap",
          mark && "pr-[28px]",
          note.removed && "text-dim line-through decoration-dim",
        )}
      >
        {note.caption ?? f.name}
      </p>
      {mark && <span className="absolute right-[12px] bottom-[14px]">{mark}</span>}
      {sizes && (
        <span
          data-resize={note.id}
          data-w={note.w}
          aria-hidden
          className="absolute -right-[6px] -bottom-[6px] size-3 cursor-nwse-resize rounded-full border-2 border-key bg-raised"
        />
      )}
    </div>
  );
}

function LivePlayRow({ stage, caps }: { stage: StageState; caps: boolean }) {
  useTransportState(stage.transport);
  const t = stage.transport;
  return (
    <PlayLine
      time={t.time}
      length={t.duration || stage.ask.files[0]?.duration || 0}
      playing={t.playing}
      caps={caps}
      onToggle={() => t.toggle()}
    />
  );
}

function PlayLine({
  time,
  length,
  playing,
  caps,
  onToggle,
}: {
  time: number;
  length: number;
  playing: boolean;
  caps?: boolean;
  onToggle?: () => void;
}) {
  return (
    <div className="flex h-[26px] items-center gap-[7px] border-b border-(--edge) px-[14px] text-[11px] text-dim">
      {caps && <Key className="h-[18px] text-[11px]">{MAP_KEYS.play}</Key>}
      <button
        type="button"
        aria-label={playing ? "Pause" : "Play"}
        onClick={onToggle}
        className="text-foreground"
      >
        {playing ? (
          <span className="block h-2.5 w-2.5 border-x-[3px] border-foreground" />
        ) : (
          <Play className="size-[13px] fill-current stroke-none" />
        )}
      </button>
      <span className="font-mono">
        <span className="text-foreground">{clock(time)}</span> / {clock(length)}
      </span>
      <span className="relative h-0.5 flex-1 rounded-[1px] bg-line">
        <span
          className="absolute inset-y-0 left-0 rounded-[1px] bg-foreground"
          style={{ width: `${length ? Math.min(100, (time / length) * 100) : 0}%` }}
        />
      </span>
    </div>
  );
}
