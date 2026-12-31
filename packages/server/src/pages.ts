// Opening a page file. A page's frame has an origin of its own, so it sends no cookie, not even for
// the page's own pictures. So whoever may read the file asks for the page (`/page`) and gets an
// address with a ticket in it: signed, good for that one page alone, and only while the session,
// token or friend's link it was made for still works. Everything the page is made of is under it.
import type { Blobs, Core, StoredParts } from "@showby/core";
import { type PageFile, type PageView, PATHS, ShowbyError } from "@showby/protocol";
import { serveFile, type StoredFile } from "./files.ts";
import { LAY_VERSION, type LaidPage, layPage, TAKEN } from "./lay-page.ts";
import { zipOf } from "./zip.ts";

const TICKET_KEY = "page_ticket_key";
/** A ticket lasts between one and two of these, and is the same within one, so a page opened again
 * is still in the browser's cache. */
const TICKET_MS = 12 * 60 * 60 * 1000;
/** A larger page file opens as it is: taking it apart holds all of it in memory. */
export const MAX_LAID_BYTES = 32 * 1024 ** 2;
/** Scripts beside a page are read, to tell whether it runs by itself, up to this many bytes. */
const MAX_SCRIPT_BYTES = 512 * 1024;

/** Which file: of an ask, or attached to an answer. */
export interface PageOf {
  of: "ask" | "answer";
  id: number;
  index: number;
}

export interface PagesDeps {
  core: Core;
  blobs: Blobs;
  now: () => Date;
  /** Keeps bytes made here, as an upload would be kept. */
  store: (sha256: string, bytes: Uint8Array) => Promise<void>;
  sha256: (bytes: Uint8Array) => Promise<string>;
  /** The file, for a caller already checked. */
  find: (page: PageOf) => StoredFile | null;
  /** Whether the access a ticket was made for still works. */
  valid: (access: string, page: PageOf) => boolean;
}

interface Laid {
  version: number;
  runs: boolean;
  entry: PageFile;
  parts: PageFile[];
}

export function createPages(deps: PagesDeps) {
  const { core, blobs } = deps;

  async function read(blob: string): Promise<Uint8Array> {
    const stored = await blobs.get(blob);
    if (!stored) throw new ShowbyError("not_found", "This page's bytes are missing from storage.");
    return new Uint8Array(await new Response(stored.body).arrayBuffer());
  }

  // One at a time: a heavy page takes a few times its size in memory.
  let last: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = last.then(work, work);
    last = turn.catch(() => {});
    return turn;
  }

  const partsOf = (page: PageOf): StoredParts | null =>
    page.of === "ask" ? core.pageParts(page.id, page.index) : null;

  /** The page made ready, once for its content, whatever asks show it. */
  async function laid(file: StoredFile, parts: StoredParts | null): Promise<Laid> {
    const key = parts
      ? await deps.sha256(new TextEncoder().encode(file.blob + JSON.stringify(parts)))
      : file.blob;
    const known = () => {
      const kept = core.laidPage(key);
      const found = kept === null ? null : (JSON.parse(kept) as Laid);
      return found?.version === LAY_VERSION ? found : null;
    };
    return (
      known() ??
      inTurn(async () => {
        const made = known() ?? (await lay(file, parts));
        core.saveLaidPage(key, JSON.stringify(made));
        return made;
      })
    );
  }

  async function lay(file: StoredFile, parts: StoredParts | null): Promise<Laid> {
    const asItIs = { version: LAY_VERSION, runs: true, entry: { ...file }, parts: [] };
    if (file.size > MAX_LAID_BYTES || /utf-?16/i.test(file.mime)) return asItIs;
    const bytes = await read(file.blob);
    // UTF-16 by its first bytes: none of it reads as text a byte at a time.
    if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
      return asItIs;
    let scripts = "";
    for (const part of parts?.files ?? []) {
      if (!part.mime.includes("javascript") || scripts.length + part.size > MAX_SCRIPT_BYTES)
        continue;
      scripts += new TextDecoder().decode(await read(part.blob));
    }
    const page: LaidPage = layPage(bytes, scripts);
    const keep = async (name: string, mime: string, body: Uint8Array): Promise<PageFile> => {
      const blob = await deps.sha256(body);
      if (!core.getBlob(blob)) await deps.store(blob, body);
      return { blob, mime, name, size: body.length };
    };
    const entry = await keep(file.name, "text/html", page.entry);
    const taken: PageFile[] = [];
    for (const part of page.parts) taken.push(await keep(part.name, part.mime, part.bytes));
    return { version: LAY_VERSION, runs: page.runs, entry, parts: taken };
  }

  let signingKey: Promise<CryptoKey> | undefined;
  function ticketKey(): Promise<CryptoKey> {
    return (signingKey ??= (async () => {
      let secret = core.getPrivate(TICKET_KEY);
      if (secret === null) {
        secret = hex(crypto.getRandomValues(new Uint8Array(32)));
        core.setPrivate(TICKET_KEY, secret);
      }
      return crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign", "verify"],
      );
    })());
  }

  async function ticketFor(page: PageOf, access: string): Promise<string> {
    const ends = (Math.floor(deps.now().getTime() / TICKET_MS) + 2) * TICKET_MS;
    const claim = base64url(
      // A revised frame needs a fresh URL even while the old ticket is cached.
      new TextEncoder().encode(
        JSON.stringify([page.of, page.id, page.index, ends, access, LAY_VERSION]),
      ),
    );
    const mac = await crypto.subtle.sign(
      "HMAC",
      await ticketKey(),
      new TextEncoder().encode(claim),
    );
    return `${claim}.${base64url(new Uint8Array(mac))}`;
  }

  async function readTicket(ticket: string): Promise<{ page: PageOf; access: string }> {
    const ended = new ShowbyError("unauthorized", "This page's address has ended.", {
      hint: "Open the page again from Showby.",
    });
    const [claim = "", mac = "", ...rest] = ticket.split(".");
    const signed = unbase64url(mac);
    const words = unbase64url(claim);
    if (rest.length > 0 || !signed || !words) throw ended;
    const text = new TextEncoder().encode(claim);
    if (!(await crypto.subtle.verify("HMAC", await ticketKey(), signed, text))) throw ended;
    const [of, id, index, ends, access] = JSON.parse(new TextDecoder().decode(words)) as [
      PageOf["of"],
      number,
      number,
      number,
      string,
    ];
    const page = { of, id, index };
    if (deps.now().getTime() >= ends || !deps.valid(access, page)) throw ended;
    return { page, access };
  }

  async function view(page: PageOf, ticket: string): Promise<PageView> {
    const file = deps.find(page);
    if (!file) throw new ShowbyError("not_found", "There is no such file.");
    if (!/^text\/html\b/i.test(file.mime))
      throw new ShowbyError("invalid", `${file.name} is not a page.`);
    const parts = partsOf(page);
    const made = await laid(file, parts);
    const entry = parts?.entry ?? "index.html";
    const folder = entry.slice(0, entry.lastIndexOf("/") + 1);
    const files: PageView["files"] = { [entry]: { ...made.entry, name: file.name } };
    for (const part of parts?.files ?? []) {
      const { path, ...stored } = part;
      files[path] = { ...stored, name: path.slice(path.lastIndexOf("/") + 1) };
    }
    for (const part of made.parts) files[`${folder}${TAKEN}/${part.name}`] = part;
    const path = entry.split("/").map(encodeURIComponent).join("/");
    return { url: `${PATHS.pages(ticket)}/${path}`, runs: made.runs, entry, files };
  }

  return {
    /** Makes an ask's pages ready while it is being sent, so nobody waits for that later. */
    async ready(askId: number, indexes: number[]): Promise<void> {
      for (const index of indexes) {
        const page: PageOf = { of: "ask", id: askId, index };
        const file = deps.find(page);
        if (file) await laid(file, partsOf(page));
      }
    },

    async open(page: PageOf, access: string): Promise<PageView> {
      return view(page, await ticketFor(page, access));
    },

    async byTicket(ticket: string): Promise<PageView> {
      return view((await readTicket(ticket)).page, ticket);
    },

    /** Every file of a page as it was sent, in one zip. */
    zip(page: PageOf, file: StoredFile): Response {
      const parts = partsOf(page);
      if (!parts)
        throw new ShowbyError("invalid", `${file.name} is one file; download it as it is.`);
      const all = [{ path: parts.entry, blob: file.blob, size: file.size }, ...parts.files];
      const body = zipOf(
        all.map(({ path, blob, size }) => ({
          path,
          size,
          open: async () => {
            const stored = await blobs.get(blob);
            if (!stored) throw new Error(`The bytes of ${path} are missing from storage.`);
            return stored.body;
          },
        })),
      );
      const name = `${file.name.replace(/\.html?$/i, "")}.zip`;
      return new Response(body, {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-store",
        },
      });
    },
  };
}

/** One file of an open page, at a path under its ticket. Also called from the Cloudflare Worker. */
export async function servePageFile(
  request: Request,
  view: Pick<PageView, "files">,
  path: string,
  blobs: Pick<Blobs, "get">,
): Promise<Response> {
  let name = path;
  try {
    name = path.split("/").map(decodeURIComponent).join("/");
  } catch {
    // A bare % in it: looked up as it stands.
  }
  if (name === "" || name.endsWith("/")) name += "index.html";
  const file = Object.hasOwn(view.files, name) ? view.files[name] : undefined;
  if (!file) {
    return Response.json(new ShowbyError("not_found", `This page came without ${name}.`).toBody(), {
      status: 404,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  }
  return serveFile(request, file, blobs, true);
}

/** The ticket and the path in a page file's address, or null for any other. */
export function pageAddress(pathname: string): { ticket: string; path: string | null } | null {
  const found = /^\/api\/pages\/([^/]+)(?:\/(.*))?$/s.exec(pathname);
  return found ? { ticket: found[1]!, path: found[2] ?? null } : null;
}

const hex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function unbase64url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[\w-]+$/.test(text)) return null;
  try {
    const plain = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(plain, (letter) => letter.charCodeAt(0));
  } catch {
    return null;
  }
}
