// Files the person attaches to an answer: each is uploaded as soon as it is picked, pasted or
// dropped, the same way an agent uploads an ask's files, and goes with whichever answer is given.
import { ANSWER_MAX_FILES, type AnswerFile, type Verdict } from "@showby/protocol";
import { cn } from "cn";
import { FileText, Film, Image, LoaderCircle, Paperclip, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { client } from "@/lib/client";
import { describe } from "@/lib/data";
import { bytes } from "@/lib/format";
import { sha256Hex } from "@/lib/sha256";

export interface Attachment {
  id: number;
  name: string;
  size: number;
  mime: string;
  /** A picture's preview, while the screen is up. */
  preview?: string;
  sent: number;
  problem?: string;
  /** The file as the answer names it, once it is uploaded; null if it could not be. */
  done: Promise<AnswerFile | null>;
  ready: boolean;
}

let made = 0;

/** The files of answers held on the page, by ask, so Undo brings them back with the ask. */
const kept = new Map<number, Attachment[]>();

export function keepAttachments(ask: number, list: Attachment[]) {
  if (list.length > 0) kept.set(ask, list);
}

/** The answer was sent (or not taken back): its previews are let go. */
export function dropKept(ask: number) {
  for (const each of kept.get(ask) ?? []) if (each.preview) URL.revokeObjectURL(each.preview);
  kept.delete(ask);
}

/** The files of an answer taken back, already uploaded. */
function filesBack(verdict: Verdict | undefined): Attachment[] {
  if (!verdict || verdict.answer.kind === "not_now") return [];
  return (verdict.answer.files ?? []).map((file, index) => ({
    id: ++made,
    name: file.name,
    size: file.size ?? 0,
    mime: file.mime ?? "",
    preview: file.mime?.startsWith("image/") ? client.answerFileUrl(verdict.id, index) : undefined,
    sent: 1,
    ready: true,
    done: Promise.resolve({ name: file.name, blob: file.blob, mime: file.mime }),
  }));
}

/** The files attached to an answer to `ask`, starting with any its held answer kept, or those of
 * the answer the person took back. */
export function useAttachments(ask?: number, takenBack?: Verdict) {
  const [list, setList] = useState<Attachment[]>(() => {
    const back = ask === undefined ? undefined : kept.get(ask);
    if (ask !== undefined) kept.delete(ask);
    return back ?? filesBack(takenBack);
  });
  const latest = useRef(list);
  latest.current = list;
  const change = (id: number, patch: Partial<Attachment>) =>
    setList((all) => all.map((each) => (each.id === id ? { ...each, ...patch } : each)));
  useEffect(() => {
    // One brought back mid-upload reports here now.
    for (const each of latest.current) {
      if (each.ready || each.problem) continue;
      void each.done.then((file) => {
        if (file) change(each.id, { ready: true, sent: 1 });
      });
    }
    return () => {
      if (ask !== undefined && kept.has(ask)) return;
      for (const each of latest.current) if (each.preview) URL.revokeObjectURL(each.preview);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, for the files it started with
  }, []);

  const upload = async (id: number, file: File): Promise<AnswerFile | null> => {
    try {
      const sha256 = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
      if (!(await client.hasBlob(sha256))) {
        await client.putBlob(sha256, file, {
          onProgress: ({ sent, total }) => change(id, { sent: total ? sent / total : 1 }),
        });
      }
      change(id, { ready: true, sent: 1 });
      return { name: file.name || "file", blob: sha256, mime: file.type || undefined };
    } catch (error) {
      change(id, { problem: describe(error).message });
      return null;
    }
  };

  return {
    list,
    full: list.length >= ANSWER_MAX_FILES,
    /** Adds files up to the most one answer carries, and starts uploading them. */
    add(files: Iterable<File>) {
      const room = ANSWER_MAX_FILES - latest.current.length;
      const picked = [...files].slice(0, Math.max(0, room));
      if (picked.length === 0) return;
      const added = picked.map((file): Attachment => {
        const id = ++made;
        return {
          id,
          name: file.name || "file",
          size: file.size,
          mime: file.type,
          preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined,
          sent: 0,
          ready: false,
          done: upload(id, file),
        };
      });
      setList((all) => [...all, ...added]);
    },
    remove(id: number) {
      const gone = latest.current.find((each) => each.id === id);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      setList((all) => all.filter((each) => each.id !== id));
    },
    /** The files for the answer, once all are uploaded; null when one could not be. */
    async files(): Promise<AnswerFile[] | null> {
      const all = await Promise.all(latest.current.map((each) => each.done));
      return all.every((each) => each !== null) ? (all as AnswerFile[]) : null;
    },
  };
}
export type Attachments = ReturnType<typeof useAttachments>;

/** Files from a paste or a drop, if it carried any. */
export function filesOf(data: DataTransfer | null): File[] {
  return data ? [...data.files] : [];
}

/** The paperclip: the phone offers its camera, its pictures and its files. */
export function AttachButton({
  attach,
  disabled,
  className,
}: {
  attach: Attachments;
  disabled?: boolean;
  className?: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        aria-label="Attach files"
        title={attach.full ? `At most ${ANSWER_MAX_FILES} files` : "Attach files"}
        disabled={disabled || attach.full}
        // Keeps the line open on a phone: the picker comes up over it.
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => picker.current?.click()}
        className={cn(
          "flex shrink-0 items-center justify-center text-dim hover:text-foreground disabled:opacity-40",
          className,
        )}
      >
        <Paperclip className="size-[18px]" />
      </button>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          attach.add(event.target.files ?? []);
          event.target.value = "";
        }}
      />
    </>
  );
}

/** The files going with the answer, each with a way to take it off. */
export function AttachedList({ attach, className }: { attach: Attachments; className?: string }) {
  if (attach.list.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-1.5", className)} aria-label="Attached files">
      {attach.list.map((each) => (
        <li
          key={each.id}
          className={cn(
            "flex h-9 max-w-full min-w-0 items-center gap-2 rounded-md border bg-raised pl-1.5 text-xs",
            each.problem ? "border-danger/60" : "border-line",
          )}
          title={each.problem ? `Not uploaded: ${each.problem}` : each.name}
        >
          {each.preview ? (
            <img src={each.preview} alt="" className="size-6 shrink-0 rounded-[2px] object-cover" />
          ) : (
            <KindIcon mime={each.mime} />
          )}
          <span className="min-w-0 truncate">{each.name}</span>
          <span className="shrink-0 font-mono text-dim tabular">
            {each.problem
              ? "not uploaded"
              : each.ready
                ? bytes(each.size)
                : `${Math.round(each.sent * 100)}%`}
          </span>
          {!each.ready && !each.problem && (
            <LoaderCircle className="size-3.5 shrink-0 animate-spin text-dim" />
          )}
          <button
            type="button"
            aria-label={`Take off ${each.name}`}
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => attach.remove(each.id)}
            className="flex h-full w-8 shrink-0 items-center justify-center text-dim hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function KindIcon({ mime }: { mime: string }) {
  const Icon = mime.startsWith("image/") ? Image : mime.startsWith("video/") ? Film : FileText;
  return <Icon className="size-4 shrink-0 text-dim" />;
}
