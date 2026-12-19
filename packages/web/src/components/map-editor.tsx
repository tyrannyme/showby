import { useEffect, useRef, useState } from "react";
import { Key } from "@/components/key";

export type Editor =
  | { kind: "words"; id?: number; text: string; x: number; y: number; w: number; below?: number }
  | { kind: "title"; id?: number; text: string; x: number; y: number; notes?: number[] };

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
        aria-label={editor.id === undefined ? "The new frame's title" : "The new name"}
        placeholder={editor.id === undefined ? "Frame title" : undefined}
        onChange={(event) => setText(event.currentTarget.value)}
        className="absolute h-8 w-[240px] rounded-(--radius) border border-key bg-raised px-2 text-[13px] font-medium outline-none"
        style={{ left: editor.x, top: editor.y }}
      />
    );
  }
  return (
    <textarea
      {...common}
      aria-label={editor.id === undefined ? "The new note's words" : "The note's words"}
      placeholder="Words, in Markdown. Ctrl ↵ keeps them, Esc drops them."
      onChange={(event) => {
        setText(event.currentTarget.value);
        event.currentTarget.style.height = "auto";
        event.currentTarget.style.height = `${event.currentTarget.scrollHeight + 2}px`;
      }}
      onFocus={(event) => {
        event.currentTarget.style.height = `${Math.max(80, event.currentTarget.scrollHeight + 2)}px`;
        event.currentTarget.setSelectionRange(text.length, text.length);
      }}
      className="absolute z-10 resize-none rounded-(--radius) border border-key bg-surface px-[11px] pt-[9px] pb-2 text-[13px] leading-[1.42] outline-none"
      style={{ left: editor.x, top: editor.y, width: editor.w }}
    />
  );
}

export function Picker({
  title,
  options,
  onClose,
}: {
  title: string;
  options: { label: string; meta?: string; act: () => void }[];
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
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
        const index = Number(event.key) - 1;
        if (index >= 0 && index < Math.min(options.length, 9)) {
          event.preventDefault();
          options[index]!.act();
        }
      }}
      className="absolute top-3 left-1/2 z-20 w-[min(360px,calc(100%-24px))] -translate-x-1/2 rounded-md border border-line bg-raised p-1.5 text-[14px] shadow-[0_8px_24px_rgba(0,0,0,0.45)] outline-none"
    >
      <p className="px-2.5 pt-1 pb-2 text-xs text-dim">{title}</p>
      {options.length === 0 && <p className="px-2.5 pb-2 text-dim">Nothing to choose.</p>}
      {options.map((o, i) => (
        <button
          key={o.label}
          type="button"
          onClick={o.act}
          className="flex min-h-10 w-full items-center gap-2.5 rounded-sm px-2.5 text-left hover:bg-line pointer-coarse:min-h-[52px]"
        >
          {i < 9 && <Key>{i + 1}</Key>}
          <span className="min-w-0 flex-1 truncate">{o.label}</span>
          {o.meta && <span className="font-mono text-xs text-dim">{o.meta}</span>}
        </button>
      ))}
    </div>
  );
}
