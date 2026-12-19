import type { MapNote } from "@showby/protocol";
import { cn } from "cn";
import { Play } from "lucide-react";
import { Key } from "@/components/key";
import { Note } from "@/components/note";
import type { StageState } from "@/components/stage";
import { FileView, useTransportState } from "@/components/take";
import { clock } from "@/lib/format";
import { MAP_KEYS } from "@/lib/keys";
import { byWord, FOUND, type Box } from "@/lib/map-view";

export function NoteCard({
  note,
  box,
  selected,
  changed,
  stage,
  keys: caps,
  url,
  found,
  sizes,
}: {
  note: MapNote;
  box: Box;
  selected: boolean;
  changed: boolean;
  stage: StageState | null;
  keys: boolean;
  url: string;
  found: boolean;
  /** Draws the corner that sizes a picture or clip. */
  sizes: boolean;
}) {
  const foot = (
    <div className="mt-[7px] flex justify-between gap-2 font-mono text-[11px] whitespace-nowrap text-dim">
      <span className={cn(note.added.by === "person" && "font-sans text-[11.5px]")}>
        {note.removed ? `removed · ${byWord(note.changed.by)}` : byWord(note.added.by)}
      </span>
      <span>#{note.id}</span>
    </div>
  );
  const frame = cn(
    "absolute rounded-(--radius) border text-[13px] leading-[1.42]",
    note.removed
      ? "border-dashed border-[#5a5a5a] bg-transparent"
      : selected
        ? note.file
          ? "border-key bg-surface outline outline-1 outline-key"
          : "border-key bg-surface shadow-[inset_0_0_0_1px_var(--accent)]"
        : changed
          ? "border-foreground bg-surface"
          : "border-line bg-surface",
    found && FOUND,
  );
  const style = { left: box.x, top: box.y, width: note.w };
  if (!note.file) {
    return (
      <div
        data-note={note.id}
        className={cn(frame, "cursor-grab px-[11px] pt-[9px] pb-2")}
        style={style}
      >
        <Note
          text={note.text ?? ""}
          className={cn(
            "gap-[5px] text-foreground [&_li]:marker:text-dim",
            note.removed && "text-dim line-through decoration-[#6a6a6a]",
          )}
        />
        {foot}
      </div>
    );
  }
  const f = note.file;
  const ratio = f.width && f.height ? Math.min(1.5, Math.max(0.3, f.height / f.width)) : 0.5625;
  const shot = Math.round(note.w * ratio);
  return (
    <div data-note={note.id} className={cn(frame, "cursor-grab p-0")} style={style}>
      <div
        className="relative overflow-hidden rounded-t-[inherit] border-b border-line bg-stage"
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
      {note.caption ? (
        <p className="px-[11px] pt-[7px] text-[11.5px] break-words">{note.caption}</p>
      ) : (
        <p className="truncate px-[11px] pt-[7px] text-[11.5px] whitespace-nowrap">{f.name}</p>
      )}
      <div className="flex justify-between gap-2 px-[11px] pb-[7px] font-mono text-[11px] whitespace-nowrap text-dim">
        <span>{note.removed ? `removed · ${byWord(note.changed.by)}` : byWord(note.added.by)}</span>
        <span>#{note.id}</span>
      </div>
      {sizes && (
        <span
          data-resize={note.id}
          data-w={note.w}
          aria-hidden
          className="absolute -right-[5px] -bottom-[5px] size-2.5 cursor-nwse-resize rounded-[2px] border border-key bg-background"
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
    <div className="flex h-[26px] items-center gap-[7px] border-b border-line px-[11px] text-[11px] text-dim">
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
