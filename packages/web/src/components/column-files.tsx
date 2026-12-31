// An fyi's files in a reading column, one under another. A clip or a sound plays where it is,
// on a transport of its own, and one at a time; full size is one step away and carries the
// moment over, both ways.
import type { TakeFile } from "@showby/protocol";
import { cn } from "cn";
import { AudioLines, FileText, Maximize2, Pause, Play } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { knownShape, rememberShape } from "@/lib/ahead";
import { client } from "@/lib/client";
import { playhead } from "@/lib/format";
import { KEYS, type KeyAction } from "@/lib/keys";
import { oneAtATime, pauseWhenAway, stepRate, Transport, whenJoined } from "@/lib/playback";
import { hasFullView } from "@/lib/zoom";
import type { StageState } from "./stage";
import { Buffering, DownloadLink, FileView, Scrubber, useTransportState } from "./take";

const playsInPlace = (file: TakeFile) => file.kind === "clip" || file.kind === "sound";

export type ColumnPlay = ReturnType<typeof useColumnPlay>;

/** The column's players: one transport per clip or sound, only one playing at a time. */
export function useColumnPlay(stage: StageState) {
  const { ask, transport: full } = stage;
  const players = useMemo(
    () => ask.files.map((file) => (playsInPlace(file) ? new Transport() : null)),
    [ask],
  );
  // A file's player is mounted at its first play, so opening the page loads no clip.
  const [started, setStarted] = useState<ReadonlySet<number>>(() => new Set());
  useEffect(() => {
    const each = players.filter((player) => player !== null);
    const off = oneAtATime(each);
    const stay = pauseWhenAway(each);
    return () => {
      off();
      stay();
      for (const player of each) player.dispose();
    };
  }, [players]);

  const start = useCallback(
    (index: number, time: number, play: boolean) => {
      const player = players[index];
      if (!player) return;
      setStarted((current) => (current.has(index) ? current : new Set(current).add(index)));
      whenJoined(player, () => {
        if (time > 0) player.seek(time);
        if (play) player.play();
      });
    },
    [players],
  );

  const toggle = (index: number) => {
    stage.setFocus(index);
    const player = players[index];
    if (!player) return;
    if (!started.has(index)) start(index, 0, true);
    else if (player.joined) player.toggle();
  };

  // Full size plays on the page's own transport, from where the file was; the column waits.
  const openFull = (index: number) => {
    const player = players[index];
    const play = !!player?.playing;
    for (const each of players) each?.pause();
    if (player?.joined) {
      const time = player.time;
      full.pause();
      whenJoined(full, () => {
        full.seek(time);
        if (play) full.play();
      });
    }
    stage.openFull(index);
  };

  // Closing hands the moment back to the file last shown full size.
  const shownFull = useRef<number | null>(null);
  useEffect(() => {
    const was = shownFull.current;
    shownFull.current = stage.full;
    if (stage.full !== null || was === null) return;
    const time = full.time;
    const play = full.playing;
    full.pause();
    if (play || time > 0) start(was, time, play);
  }, [stage.full, full, start]);

  /** The play keys, for the file in focus. */
  const handle = (action: KeyAction): boolean => {
    const index = stage.focus;
    const player = players[index];
    if (!player) return false;
    const { type } = action;
    if (type === "playPause") toggle(index);
    else if (!player.joined) return false;
    else if (type === "seek") player.seek(player.time + action.by);
    else if (type === "step") {
      player.pause();
      player.seek(player.time + action.frames / 30);
    } else if (type === "rate") player.setRate(stepRate(player.rate, action.by));
    else if (type === "loop") player.setLoop(!player.loop);
    else return false;
    return true;
  };

  return { stage, players, started, toggle, openFull, handle };
}

/** A picture at its own size, a clip at the column's width, a sound as a strip, each playing in
 * place; any other file as a row. Every one can be saved as it was sent. */
export function ColumnFile({
  play,
  index,
  deck,
}: {
  play: ColumnPlay;
  index: number;
  deck: boolean;
}) {
  const { ask } = play.stage;
  const file = ask.files[index]!;
  const url = client.fileUrl(ask.id, index);
  const download = (
    <DownloadLink ask={ask} index={index} className="size-11 text-dim hover:text-foreground" />
  );
  const caption = (
    <span className="flex min-w-0 items-baseline gap-2 text-[13px]">
      {file.label && <span className="text-foreground">{file.label}</span>}
      <span className="min-w-0 truncate font-mono text-xs text-dim">{file.name}</span>
    </span>
  );
  // The file a press or Tab lands on is the one the keys play and open.
  const focusOn = {
    onFocus: () => play.stage.setFocus(index),
    onPointerDownCapture: () => play.stage.setFocus(index),
  };
  const player = play.players[index];
  if (player) {
    return (
      <figure className="flex flex-col" {...focusOn}>
        <PlayBox play={play} index={index} player={player} />
        <PlayRow play={play} index={index} player={player} deck={deck} />
        <figcaption>{caption}</figcaption>
      </figure>
    );
  }
  if (file.kind === "picture") {
    const size = knownShape(url);
    return (
      <figure className="flex flex-col" {...focusOn}>
        <button
          type="button"
          onClick={() => play.openFull(index)}
          aria-label={`Open ${file.name} full size`}
          className="group relative self-start overflow-hidden rounded-md bg-stage outline-offset-2"
        >
          <img
            src={url}
            alt={file.label ?? file.name}
            width={size?.width}
            height={size?.height}
            data-stage-picture={url}
            onLoad={({ currentTarget }) =>
              rememberShape(url, {
                width: currentTarget.naturalWidth,
                height: currentTarget.naturalHeight,
              })
            }
            draggable={false}
            className="block max-h-[70vh] max-w-full cursor-zoom-in"
          />
        </button>
        <figcaption className="flex min-h-11 items-center justify-between gap-2">
          {caption}
          {download}
        </figcaption>
      </figure>
    );
  }
  const row =
    "flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md border border-line bg-surface px-3 text-left hover:border-dim";
  const body = (
    <>
      <FileText className="size-[18px] shrink-0 text-dim" />
      {caption}
    </>
  );
  return (
    <div className="flex items-center gap-1" {...focusOn}>
      {hasFullView(file.kind) ? (
        <button type="button" onClick={() => play.openFull(index)} className={row}>
          {body}
        </button>
      ) : (
        <a href={url} target="_blank" rel="noreferrer" className={row}>
          {body}
        </a>
      )}
      {download}
    </div>
  );
}

/** The file's box keeps one size from its still to its playing, so nothing below it moves. */
function PlayBox({ play, index, player }: { play: ColumnPlay; index: number; player: Transport }) {
  useTransportState(player);
  const { ask } = play.stage;
  const file = ask.files[index]!;
  const clip = file.kind === "clip";
  const url = client.fileUrl(ask.id, index);
  const [ratio, setRatio] = useState<number>();
  const live = play.started.has(index);
  const mark = !player.playing && (
    <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <span className="flex size-14 items-center justify-center rounded-full bg-background/70 group-hover:bg-background/85">
        <Play className="ml-0.5 size-6 fill-current" />
      </span>
    </span>
  );
  // Enter goes full size, as on the page; Space and a click play and pause.
  const keys = (event: React.KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    play.openFull(index);
  };
  return (
    <div
      className={cn(
        "group relative w-full overflow-hidden rounded-md bg-stage",
        clip ? "max-h-[70vh]" : "h-24",
      )}
      style={clip ? { aspectRatio: ratio ?? 16 / 9 } : undefined}
    >
      {live ? (
        <div className="absolute inset-0" onKeyDown={keys}>
          <FileView ask={ask} index={index} transport={player} focused visible />
          {clip && mark}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => play.toggle(index)}
          onKeyDown={keys}
          aria-label={`Play ${file.name} here`}
          className="absolute inset-0 outline-offset-2"
        >
          {!clip ? (
            <AudioLines className="absolute inset-0 m-auto size-8 text-dim" />
          ) : file.poster ? (
            <img
              src={client.posterUrl(ask.id, index)}
              alt={file.label ?? file.name}
              decoding="async"
              draggable={false}
              onLoad={(event) =>
                setRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)
              }
              className="block size-full object-contain"
            />
          ) : (
            <video
              src={`${url}#t=0.1`}
              preload="metadata"
              muted
              playsInline
              onLoadedMetadata={(event) =>
                setRatio(event.currentTarget.videoWidth / event.currentTarget.videoHeight)
              }
              className="pointer-events-none block size-full"
            />
          )}
          {clip && mark}
        </button>
      )}
    </div>
  );
}

/** Play and pause, the time, the scrubber, full size and download: the least that plays in place. */
function PlayRow({
  play,
  index,
  player,
  deck,
}: {
  play: ColumnPlay;
  index: number;
  player: Transport;
  deck: boolean;
}) {
  useTransportState(player);
  const { ask } = play.stage;
  const file = ask.files[index]!;
  const { playing, time } = player;
  const duration = player.duration || file.duration || 0;
  const button = "flex size-11 shrink-0 items-center justify-center";
  return (
    <div className="flex h-11 items-center gap-1 text-xs">
      <button
        type="button"
        onClick={() => play.toggle(index)}
        aria-label={playing ? `Pause ${file.name}` : `Play ${file.name}`}
        title={`${playing ? "Pause" : "Play"} (${KEYS.playPause})`}
        className={cn(button, "-ml-3")}
      >
        {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
      </button>
      <span className="shrink-0 font-mono tabular">
        {playhead(time)}
        <span className="text-dim"> / {playhead(duration)}</span>
        <Buffering transport={player} />
      </span>
      <Scrubber
        transport={player}
        deck={deck}
        className="ml-2 h-11 min-w-16 flex-1 cursor-pointer outline-none"
      />
      <button
        type="button"
        onClick={() => play.openFull(index)}
        aria-label={`Open ${file.name} full size`}
        title={`Full size (${KEYS.full})`}
        className={cn(button, "text-dim hover:text-foreground")}
      >
        <Maximize2 className="size-4" />
      </button>
      <DownloadLink
        ask={ask}
        index={index}
        className={cn(button, "-mr-3 text-dim hover:text-foreground")}
      />
    </div>
  );
}
