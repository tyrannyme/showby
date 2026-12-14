// A plugin's kinds are data in its manifest, so a file is priced without running plugin code.
import type {
  AnswerFile,
  BlobRecord,
  FileInput,
  PluginManifest,
  Settings,
  TakeFile,
} from "@showby/protocol";
import { mimeFromName } from "./probe/index.ts";
import { extensionOf, mimeMatches } from "./util.ts";

export interface FullKind {
  /** "<plugin id>/<kind>" */
  kind: string;
  ext: string[];
  mime: string[];
  price: number;
}

export function pluginKinds(manifests: PluginManifest[]): FullKind[] {
  return manifests.flatMap((manifest) =>
    (manifest.kinds ?? []).map((k) => ({
      kind: `${manifest.id}/${k.kind}`,
      ext: (k.match.ext ?? []).map((e) => e.toLowerCase()),
      mime: k.match.mime ?? [],
      price: k.price,
    })),
  );
}

function kindFromMime(mime: string): string {
  const m = mime.toLowerCase();
  if (m.startsWith("video/")) return "clip";
  if (m.startsWith("image/")) return "picture";
  if (m.startsWith("audio/")) return "sound";
  if (m.split(";")[0]!.trim() === "text/html") return "page";
  return "file";
}

export function priceOf(
  kind: string,
  duration: number | undefined,
  settings: Settings,
  kinds: FullKind[],
): number {
  const p = settings.price;
  const extra = kind === "clip" ? p.clipExtra : kind === "sound" ? p.soundExtra : undefined;
  if (extra !== undefined) return duration === undefined ? p.unknown : duration + extra;
  if (kind === "picture" || kind === "page") return p[kind];
  return kinds.find((k) => k.kind === kind)?.price ?? p.unknown;
}

export function describeFile(
  input: FileInput,
  index: number,
  blob: BlobRecord,
  settings: Settings,
  kinds: FullKind[],
): TakeFile {
  const mime = input.mime ?? blob.mime ?? mimeFromName(input.name) ?? "application/octet-stream";
  const ext = extensionOf(input.name);
  const kind =
    input.kind ??
    kinds.find(
      (k) => (ext !== "" && k.ext.includes(ext)) || k.mime.some((m) => mimeMatches(m, mime)),
    )?.kind ??
    kindFromMime(mime);
  const duration = input.duration ?? blob.duration;
  const file: TakeFile = {
    index,
    name: input.name,
    blob: input.blob,
    size: blob.size,
    mime,
    kind,
    price: priceOf(kind, duration, settings, kinds),
  };
  if (input.label !== undefined) file.label = input.label;
  if (duration !== undefined) file.duration = duration;
  return file;
}

/** A file attached to an answer, as kept: its type and kind as an ask's file would get them. */
export function describeAttached(input: AnswerFile, blob: BlobRecord): AnswerFile {
  const mime = input.mime ?? blob.mime ?? mimeFromName(input.name) ?? "application/octet-stream";
  return { name: input.name, blob: input.blob, mime, size: blob.size, kind: kindFromMime(mime) };
}
