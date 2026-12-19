import type { Ask, MapNote, MapView } from "@showby/protocol";
import { client, servedFrom } from "./client";
import { sha256Hex } from "./sha256";

/** An ask with nothing in it, for a stage while no picture or clip is selected. */
export const mediaAskPlaceholder = {
  id: 0,
  kind: "ask",
  project: "",
  lane: "",
  question: "",
  choices: [],
  files: [],
  state: "answered",
  price: 0,
  createdAt: "",
  queuedAt: "",
} as unknown as Ask;

export function mediaAsk(map: MapView, note: MapNote): Ask {
  const f = note.file!;
  const ask = {
    ...mediaAskPlaceholder,
    // An ask's id that no ask has, so the stage starts fresh for each note.
    id: -(map.id * 1_000_000 + note.id),
    project: map.project,
    question: note.caption ?? f.name,
    files: [
      {
        index: 0,
        name: f.name,
        ...(note.caption ? { label: note.caption } : {}),
        blob: f.blob,
        size: f.size,
        mime: f.mime,
        kind: f.kind,
        price: 0,
        ...(f.duration ? { duration: f.duration } : {}),
        ...(f.poster ? { poster: f.poster } : {}),
      },
    ],
  } as Ask;
  return servedFrom(ask, () => client.mapFileUrl(map.id, note.id));
}

/** Sends a picture or clip, and a clip's poster, as blobs, and says what the map stores for it. */
export async function upload(file: File) {
  const sha = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
  if (!(await client.hasBlob(sha))) await client.putBlob(sha, file);
  const shape = await measure(file);
  let poster: string | undefined;
  if (shape.still) {
    poster = await sha256Hex(new Uint8Array(await shape.still.arrayBuffer()));
    if (!(await client.hasBlob(poster))) await client.putBlob(poster, shape.still);
  }
  return {
    name: file.name || (file.type.startsWith("video/") ? "clip" : "picture"),
    blob: sha,
    ...(poster ? { poster } : {}),
    ...(shape.width && shape.height ? { width: shape.width, height: shape.height } : {}),
  };
}

/** A picture's or clip's size, and a clip's still for its poster. */
async function measure(file: File): Promise<{ width?: number; height?: number; still?: Blob }> {
  const url = URL.createObjectURL(file);
  try {
    if (file.type.startsWith("image/")) {
      const img = new Image();
      img.src = url;
      await img.decode();
      return { width: img.naturalWidth, height: img.naturalHeight };
    }
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.src = url;
    const once = (event: string) =>
      new Promise((done, fail) => {
        video.addEventListener(event, done, { once: true });
        video.addEventListener("error", fail, { once: true });
      });
    await once("loadeddata");
    video.currentTime = Math.min(0.1, video.duration || 0);
    await once("seeked");
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    const still = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
    return { width: video.videoWidth, height: video.videoHeight, ...(still ? { still } : {}) };
  } catch {
    return {};
  } finally {
    URL.revokeObjectURL(url);
  }
}
