// Sending a take's bytes. The server sends them from its storage, and the Cloudflare Worker from the
// data center nearest the reader (apps/cloudflare/src/edge.ts): one function, so a file has the same
// type, sandbox and name whichever sends it.
import type { Blobs } from "@showby/core";
import { PAGE_SANDBOX, ShowbyError } from "@showby/protocol";
import { disposition, isDocumentRequest } from "./pictures.ts";

export interface StoredFile {
  blob: string;
  mime: string;
  name: string;
  size: number;
}

/** What lets a page's frame, whose origin is its own, use the page's files: a font, a module, a
 * fetch. The address holds a ticket to that page alone, so whoever has it may read them; and the
 * page never tells another site its address. */
const PAGE_HEADERS = { "Access-Control-Allow-Origin": "*", "Referrer-Policy": "no-referrer" };

/** A take is someone else's bytes: only inert types go as themselves, every response is sandboxed,
 * only HTML may run script (in its opaque origin), and never as a whole page here. `inPage`: a file
 * of an open page, which keeps its type, as the page loads it as a script, a style or data. */
export async function serveFile(
  request: Request,
  file: StoredFile,
  blobs: Pick<Blobs, "get">,
  inPage = false,
): Promise<Response> {
  const served = inPage ? partType(file.mime) : fileType(file.mime);
  const headers = new Headers({
    "Content-Type": served.type,
    "Content-Disposition": disposition(
      isDocumentRequest(request) ? "attachment" : "inline",
      file.name,
    ),
    "Content-Security-Policy": served.scripts ? `sandbox ${PAGE_SANDBOX}` : "sandbox",
    "X-Content-Type-Options": "nosniff",
    // Keep proxy-injected analytics scripts out of sandboxed HTML.
    "Cache-Control":
      "private, max-age=31536000, immutable" + (served.scripts ? ", no-transform" : ""),
    "Accept-Ranges": "bytes",
    Vary: "Sec-Fetch-Dest, Accept",
    ...(inPage ? PAGE_HEADERS : {}),
  });
  const range = parseRange(request.headers.get("range") ?? undefined, file.size);
  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${file.size}`);
    return new Response(null, { status: 416, headers });
  }
  const { offset, length } = range ?? { offset: 0, length: file.size };
  // A download, a range and the stored bytes stay exactly as they were sent.
  const framed =
    !inPage && !range && served.type === "text/html" && isFrameRequest(request, file.mime);
  headers.set("Content-Length", String(framed ? length + FRAME_STYLE.length : length));
  if (range) headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${file.size}`);
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });
  const stored = await blobs.get(file.blob, range ? { offset, length } : undefined);
  if (!stored) throw new ShowbyError("not_found", "This file's bytes are missing from storage.");
  const body = framed ? stored.body.pipeThrough(appending(FRAME_STYLE)) : stored.body;
  return new Response(body, { status, headers });
}

/** A clip's still. Its type was sniffed when it came. */
export function posterFile(poster: { blob: string; mime: string; size: number }): StoredFile {
  const type = poster.mime.slice("image/".length).replace("jpeg", "jpg");
  return { ...poster, name: `poster.${type}` };
}

const TYPE_TOKEN = /^[a-z0-9!#$&^_.+-]+$/;

/** One type, lower-cased, keeping only a charset. Null for anything else, a list included. */
export function parseType(stored: string): { essence: string; charset?: string } | null {
  const value = stored.trim().toLowerCase();
  if (value.includes(",")) return null;
  const [essence = "", ...params] = value.split(";").map((part) => part.trim());
  const [top = "", sub = "", ...rest] = essence.split("/");
  if (rest.length > 0 || !TYPE_TOKEN.test(top) || !TYPE_TOKEN.test(sub)) return null;
  let charset: string | undefined;
  for (const param of params) {
    const match = /^charset=("?)([a-z0-9_.:-]+)\1$/.exec(param);
    if (match) charset = match[2];
  }
  return { essence, charset };
}

/** HTML and SVG go as themselves only because every file response is sandboxed and never a top-level page. */
export function fileType(stored: string): { type: string; scripts: boolean } {
  const parsed = parseType(stored);
  if (!parsed) return { type: "application/octet-stream", scripts: false };
  const { essence, charset } = parsed;
  if (essence === "text/html") return { type: essence, scripts: true };
  if (essence === "image/svg+xml") return { type: essence, scripts: false };
  if (essence === "text/plain") {
    return { type: charset ? `text/plain; charset=${charset}` : essence, scripts: false };
  }
  const [top, sub = ""] = essence.split("/");
  const media = top === "image" || top === "video" || top === "audio";
  if (media && !/xml|svg|html/.test(sub)) return { type: essence, scripts: false };
  return { type: "application/octet-stream", scripts: false };
}

/** A page's file keeps its own type. Only HTML may run as a document; the sandbox stops the rest. */
function partType(stored: string): { type: string; scripts: boolean } {
  const { essence, charset } = parseType(stored) ?? { essence: "application/octet-stream" };
  return {
    type: charset ? `${essence}; charset=${charset}` : essence,
    scripts: essence === "text/html",
  };
}

/** Thin scrollbars at zero specificity, so a page's own styles win; appended, so never before a doctype. */
export const FRAME_STYLE = new TextEncoder().encode(
  "\n<style data-showby-frame>:where(*){scrollbar-width:thin}" +
    ":where(:root){scrollbar-color:rgb(128 128 128 / 0.5) transparent}</style>\n",
);

/** A page's frame asking for a take whose text an ASCII style can follow (not UTF-16). */
function isFrameRequest(request: Request, mime: string): boolean {
  if (request.headers.get("sec-fetch-dest")?.toLowerCase() !== "iframe") return false;
  return !/utf-?16/i.test(parseType(mime)?.charset ?? "");
}

function appending(tail: Uint8Array): TransformStream<Uint8Array, Uint8Array> {
  return new TransformStream({
    flush(controller) {
      controller.enqueue(tail);
    },
  });
}

function parseRange(
  header: string | undefined,
  size: number,
): { offset: number; length: number } | null | "unsatisfiable" {
  const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!match) return null;
  const [, from = "", to = ""] = match;
  if (from === "" && to === "") return null;
  let start: number;
  let end: number;
  if (from === "") {
    start = Math.max(0, size - Number(to));
    end = size - 1;
  } else {
    start = Number(from);
    end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  }
  if (start >= size || end < start) return "unsatisfiable";
  return { offset: start, length: end - start + 1 };
}
