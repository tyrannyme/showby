// What a file is and what it costs. A plugin's kinds are declared as data in
// its manifest, so a file is priced without running any plugin code.
import type { BlobRecord, FileInput, PluginManifest, Settings, TakeFile } from "@showby/protocol";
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
  switch (kind) {
    case "clip":
      return duration === undefined ? p.unknown : duration + p.clipExtra;
    case "sound":
      return duration === undefined ? p.unknown : duration + p.soundExtra;
    case "picture":
      return p.picture;
    case "page":
      return p.page;
    default:
      return kinds.find((k) => k.kind === kind)?.price ?? p.unknown;
  }
}

/** A take's file from what the asker sent and what the server stored. */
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
