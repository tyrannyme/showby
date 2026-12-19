import { MAPS, MapName, ProjectName, type MapSummary } from "@showby/protocol";
import {
  ChevronLeft,
  ChevronRight,
  Redo2,
  Scan,
  Search,
  SquareDashed,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Key } from "@/components/key";
import type { MapAction } from "@/lib/keys";
import { byWord } from "@/lib/map-view";

export type Editor =
  | { kind: "words"; id?: number; text: string; x: number; y: number; w: number; below?: number }
  | {
      kind: "title";
      id?: number;
      text: string;
      x: number;
      y: number;
      notes?: number[];
      /** A picture's or clip's caption rather than a frame's title. */
      caption?: true;
    };

/** The box the words or title are written in: Esc drops them, leaving it keeps them. */
export function EditorBox({
  editor,
  onKeep,
  onDrop,
}: {
  editor: Editor;
  onKeep: (e: Editor) => void;
  onDrop: () => void;
}) {
  const [text, setText] = useState(editor.text);
  const done = useRef(false);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    if (keep) onKeep({ ...editor, text });
    else onDrop();
  };
  const onKey = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === "Escape") finish(false);
    else if (event.key === "Enter" && (event.ctrlKey || event.metaKey || editor.kind === "title")) {
      event.preventDefault();
      finish(true);
    }
  };
  const common = {
    autoFocus: true,
    value: text,
    "data-own-keys": "",
    onKeyDown: onKey,
    onBlur: () => finish(true),
    onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
  };
  if (editor.kind === "title") {
    return (
      <input
        {...common}
        aria-label={
          editor.caption
            ? "The caption"
            : editor.id === undefined
              ? "The new frame's title"
              : "The new name"
        }
        placeholder={
          editor.caption
            ? "A caption, one line"
            : editor.id === undefined
              ? "Frame title"
              : undefined
        }
        maxLength={editor.caption ? MAPS.captionMax : MAPS.titleMax}
        onChange={(event) => setText(event.currentTarget.value)}
        className={
          editor.caption
            ? "absolute z-10 h-8 w-[240px] rounded-[8px] bg-raised px-[14px] text-[11.5px] outline-2 outline-offset-2 outline-key"
            : "absolute z-10 h-7 w-[240px] rounded-[6px] bg-raised px-2 text-[11px] font-semibold tracking-[0.08em] uppercase outline-2 outline-offset-2 outline-key placeholder:normal-case placeholder:tracking-normal"
        }
        style={{ left: editor.x, top: editor.y }}
      />
    );
  }
  return (
    <textarea
      {...common}
      aria-label={editor.id === undefined ? "The new note's words" : "The note's words"}
      placeholder={
        matchMedia("(pointer: coarse)").matches
          ? "Words, in Markdown. Tap outside to keep them."
          : "Words, in Markdown. Ctrl ↵ keeps them, Esc drops them."
      }
      onChange={(event) => {
        setText(event.currentTarget.value);
        event.currentTarget.style.height = "auto";
        event.currentTarget.style.height = `${event.currentTarget.scrollHeight + 2}px`;
      }}
      onFocus={(event) => {
        event.currentTarget.style.height = `${Math.max(80, event.currentTarget.scrollHeight + 2)}px`;
        event.currentTarget.setSelectionRange(text.length, text.length);
      }}
      className="absolute z-10 resize-none rounded-[8px] bg-raised px-[14px] py-[11px] text-[13px] leading-[1.42] shadow-[0_8px_20px_rgba(0,0,0,0.15)] outline-2 outline-offset-2 outline-key"
      style={{ left: editor.x, top: editor.y, width: editor.w }}
    />
  );
}

export function Picker({
  title,
  options,
  onClose,
  keys,
  foot,
  sheet,
}: {
  title: string;
  /** An option with a `heading` starts a group of its own under it. */
  options: {
    label: string;
    meta?: string;
    heading?: string;
    /** A colour shown before the label. */
    swatch?: string;
    act: () => void;
  }[];
  onClose: () => void;
  /** Letters that act in the picker besides the numbers. */
  keys?: Record<string, () => void>;
  foot?: React.ReactNode;
  /** On a phone: at the bottom, in reach of the thumb. */
  sheet?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  // A box inside that took focus first, such as a name to type, keeps it.
  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
  }, []);
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-label={title}
      data-own-keys=""
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
        if (event.target instanceof HTMLInputElement) return;
        if (keys?.[event.key]) {
          event.preventDefault();
          keys[event.key]!();
        }
        const index = Number(event.key) - 1;
        if (index >= 0 && index < Math.min(options.length, 9)) {
          event.preventDefault();
          options[index]!.act();
        }
      }}
      className={`absolute left-1/2 z-20 max-h-[calc(100%-24px)] w-[min(360px,calc(100%-24px))] -translate-x-1/2 overflow-y-auto rounded-md border border-line bg-raised p-1.5 text-[14px] shadow-[0_8px_24px_rgba(0,0,0,0.45)] outline-none ${sheet ? "bottom-3" : "top-3"}`}
    >
      <p className="truncate px-2.5 pt-1 pb-2 text-xs text-dim">{title}</p>
      {options.length === 0 && !foot && <p className="px-2.5 pb-2 text-dim">Nothing to choose.</p>}
      {options.map((o, i) => [
        o.heading && (
          <p
            key={o.heading}
            className="mt-1 border-t border-line px-2.5 pt-2.5 pb-1 text-xs text-dim"
          >
            {o.heading}
          </p>
        ),
        <button
          key={`${o.heading ?? ""}${o.label}`}
          type="button"
          onClick={o.act}
          className="flex min-h-10 w-full items-center gap-2.5 rounded-sm px-2.5 text-left hover:bg-line pointer-coarse:min-h-12"
        >
          {i < 9 && <Key>{i + 1}</Key>}
          {o.swatch && (
            <span className="size-3 shrink-0 rounded-full" style={{ background: o.swatch }} />
          )}
          <span className="min-w-0 flex-1 truncate">{o.label}</span>
          {o.meta && <span className="shrink-0 font-mono text-xs text-dim">{o.meta}</span>}
        </button>,
      ])}
      {foot && <div className={options.length ? "mt-1 border-t border-line pt-1" : ""}>{foot}</div>}
    </div>
  );
}

/**
 * Making a map: first the project, `first` leading the ones Showby knows, or a new one typed in;
 * then the map's name.
 */
export function MakeMap({
  first,
  projects,
  maps,
  deleted,
  sheet,
  onOpen,
  onBringBack,
  onClose,
}: {
  first?: string;
  projects: string[];
  maps: MapSummary[];
  deleted: MapSummary[];
  sheet?: boolean;
  onOpen: (project: string, name: string) => void;
  onBringBack: (map: MapSummary) => void;
  onClose: () => void;
}) {
  const [project, setProject] = useState<string | null>(null);
  const known = [
    ...new Set([
      ...(first ? [first] : []),
      ...[...projects, ...maps.map((m) => m.project), ...deleted.map((m) => m.project)].toSorted(),
    ]),
  ];
  if (project === null) {
    return (
      <Picker
        title="Make a map in which project?"
        sheet={sheet}
        options={(known.length ? known : ["default"]).map((p) => ({
          label: p,
          meta: p === first ? "this map's" : undefined,
          act: () => setProject(p),
        }))}
        onClose={onClose}
        foot={<NewProject known={known} onPick={setProject} />}
      />
    );
  }
  return (
    <Picker
      title={`Make a map in ${project}`}
      sheet={sheet}
      options={[]}
      onClose={onClose}
      foot={
        <NewMap
          project={project}
          maps={maps}
          deleted={deleted}
          onOpen={(name) => onOpen(project, name)}
          onBringBack={onBringBack}
        />
      }
    />
  );
}

/** A project Showby does not know yet, by name: the map's first note makes it. */
function NewProject({ known, onPick }: { known: string[]; onPick: (project: string) => void }) {
  const [text, setText] = useState("");
  const name = text.trim();
  const valid = ProjectName.safeParse(name);
  const say = !name
    ? "Or a new project: the map's first note makes it."
    : !valid.success
      ? name.length > 100
        ? "A project name is at most 100 characters."
        : (valid.error.issues[0]?.message ?? "That name cannot be a project's.")
      : known.includes(name)
        ? `${name} is already a project.`
        : "A new project.";
  return (
    <form
      className="px-1 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid.success) onPick(name);
      }}
    >
      <div className="flex min-h-10 items-center gap-1 rounded-sm border border-line bg-surface pr-1 pl-2.5 focus-within:border-key pointer-coarse:min-h-[52px]">
        <input
          aria-label="A new project's name"
          placeholder="new project"
          enterKeyHint="next"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
          className="min-w-0 flex-1 self-stretch bg-transparent font-mono outline-none placeholder:font-sans placeholder:text-dim"
        />
        {valid.success && (
          <button
            type="submit"
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-sm px-2 text-xs hover:bg-line pointer-coarse:h-11"
          >
            <Key>↵</Key>
            Next
          </button>
        )}
      </div>
      <p className="px-1.5 pt-1.5 pb-0.5 text-xs text-dim" aria-live="polite">
        {say}
      </p>
    </form>
  );
}

/**
 * A name for a new map in `project`, checked as it is typed. A new name opens the empty map,
 * which the first note makes; a map's name opens it, and a deleted map's offers it back.
 */
export function NewMap({
  project,
  from,
  maps,
  deleted,
  onOpen,
  onBringBack,
}: {
  project: string;
  /** Renaming this map, rather than making one: a name already taken is refused, not opened. */
  from?: string;
  maps: MapSummary[];
  deleted: MapSummary[];
  onOpen: (name: string) => void;
  onBringBack: (map: MapSummary) => void;
}) {
  const [text, setText] = useState(from ?? "");
  const name = text.trim();
  const named = `${project}/${name}`;
  const valid = MapName.safeParse(name);
  const same = (m: MapSummary) => m.project === project && m.name === name;
  const open = maps.find(same);
  const gone = deleted.find(same);
  const [say, verb, go] = !name
    ? ["The first note you add makes the map.", null, null]
    : !valid.success
      ? [
          name.length > 60
            ? "A map name is at most 60 characters."
            : (valid.error.issues[0]?.message ?? "That name cannot be a map's."),
          null,
          null,
        ]
      : from !== undefined
        ? name === from
          ? ["That is its name now. Its old name will still find it.", null, null]
          : open
            ? [`${named} is another map: choose another name.`, null, null]
            : gone
              ? [`${named} is a deleted map's name: choose another.`, null, null]
              : ["Its old name will still find it.", "Rename", () => onOpen(name)]
        : open
          ? [`${named} is already a map.`, "Open it", () => onOpen(name)]
          : gone
            ? [
                `${named} was deleted by ${byWord(gone.deleted!.by)}.`,
                "Bring it back",
                () => onBringBack(gone),
              ]
            : ["The first note you add makes the map.", "Make it", () => onOpen(name)];
  return (
    <form
      className="px-1 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        go?.();
      }}
    >
      <div className="flex min-h-10 items-center gap-1 rounded-sm border border-line bg-surface pr-1 pl-2.5 focus-within:border-key pointer-coarse:min-h-[52px]">
        <span className="shrink-0 font-mono text-dim">{project}/</span>
        <input
          autoFocus
          aria-label={
            from ? `A new name for ${project}/${from}` : `The new map's name in ${project}`
          }
          placeholder="name"
          enterKeyHint="go"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
          className="min-w-0 flex-1 self-stretch bg-transparent outline-none placeholder:text-dim"
        />
        {verb && (
          <button
            type="submit"
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-sm px-2 text-xs hover:bg-line pointer-coarse:h-11"
          >
            <Key>↵</Key>
            {verb}
          </button>
        )}
      </div>
      <p className="px-1.5 pt-1.5 pb-0.5 text-xs text-dim" aria-live="polite">
        {say}
      </p>
    </form>
  );
}

/** The search's field at the top of the map: what it found, counted, stepped through with ↵. */
export function MapSearch({
  q,
  at,
  count,
  onType,
  onStep,
  onClose,
}: {
  q: string;
  at: number;
  count: number;
  onType: (q: string) => void;
  onStep: (by: 1 | -1) => void;
  onClose: () => void;
}) {
  const arrow =
    "flex size-8 items-center justify-center rounded-sm text-dim hover:bg-line hover:text-foreground pointer-coarse:size-10 [&>svg]:size-4";
  return (
    <div
      role="search"
      data-own-keys=""
      onPointerDown={(event) => event.stopPropagation()}
      className="absolute top-3 left-1/2 z-20 flex w-[min(400px,calc(100%-24px))] -translate-x-1/2 items-center gap-1 rounded-md border border-line bg-raised p-1 pl-2.5 text-[14px] shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
    >
      <Search className="size-4 shrink-0 text-dim" />
      <input
        autoFocus
        aria-label="Search the map"
        placeholder="Words, captions, file names, frames"
        enterKeyHint="search"
        value={q}
        onChange={(event) => onType(event.currentTarget.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") onClose();
          else if (event.key === "Enter") {
            event.preventDefault();
            onStep(event.shiftKey ? -1 : 1);
          }
        }}
        className="h-8 min-w-0 flex-1 bg-transparent outline-none placeholder:text-dim"
      />
      {q.trim() && (
        <span className="shrink-0 px-1 font-mono text-xs text-dim">
          {count ? `${at + 1} of ${count}` : "none"}
        </span>
      )}
      <Key>↵</Key>
      <button
        type="button"
        aria-label="The find before"
        onClick={() => onStep(-1)}
        className={arrow}
      >
        <ChevronLeft />
      </button>
      <button type="button" aria-label="The next find" onClick={() => onStep(1)} className={arrow}>
        <ChevronRight />
      </button>
      <button type="button" aria-label="Close the search" onClick={onClose} className={arrow}>
        <X />
      </button>
    </div>
  );
}

/** The phone's More sheet's foot: what the desk does with keys that need no selection. */
export function PhoneTools({
  act,
  several,
}: {
  act: (action: MapAction) => void;
  several: () => void;
}) {
  const tools: [string, React.ReactNode, () => void][] = [
    ["Undo", <Undo2 key="u" />, () => act({ type: "undo" })],
    ["Redo", <Redo2 key="r" />, () => act({ type: "redo" })],
    ["Search", <Search key="s" />, () => act({ type: "search" })],
    ["Select", <SquareDashed key="b" />, several],
    ["Fit", <Scan key="f" />, () => act({ type: "fit" })],
  ];
  return (
    <div className="grid grid-cols-5 gap-1 p-1">
      {tools.map(([label, icon, run]) => (
        <button
          key={label}
          type="button"
          onClick={run}
          title={label === "Select" ? "Select several" : label}
          className="flex h-[52px] flex-col items-center justify-center gap-1 rounded-sm text-xs text-dim hover:bg-line active:bg-line [&>svg]:size-[18px] [&>svg]:text-foreground"
        >
          {icon}
          {label}
        </button>
      ))}
    </div>
  );
}
