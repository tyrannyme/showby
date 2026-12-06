// The client every program uses: the CLI, the page, plugins and outside
// programs. Web-standard APIs only.
import type { PasskeyRequestOptions } from "./devices.ts";
import { ERROR_CODES, type ErrorCode, type Me, ShowbyError } from "./model.ts";
import {
  type BlobRecord,
  OPERATIONS,
  PATHS,
  type PutBlobOptions,
  type ShowbyClient,
} from "./operations.ts";

/**
 * Bytes per part of a large upload. Far under Cloudflare's 100 MB request
 * limit, and small enough that one part is cheap to hold and to hash.
 */
const PART_SIZE = 32 * 1024 * 1024;

type Sized = Blob | ArrayBuffer | Uint8Array;
type Body = Sized | ReadableStream<Uint8Array>;

export interface ClientOptions {
  /** Where Showby is, such as "http://127.0.0.1:4747". "" for the page's own server. */
  baseUrl: string;
  /** Sent as `Authorization: Bearer <token>`. The page leaves it out and uses its cookie. */
  token?: string;
  fetch?: typeof fetch;
}

export function createClient(options: ClientOptions): ShowbyClient {
  const base = options.baseUrl.replace(/\/+$/, "");
  const where = base || "this page's server";
  const send = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function request(path: string, init: RequestInit & { duplex?: "half" } = {}) {
    const headers = new Headers(init.headers);
    if (options.token) headers.set("Authorization", `Bearer ${options.token}`);
    try {
      return await send(`${base}${path}`, { ...init, headers, credentials: "same-origin" });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ShowbyError("unreachable", `Could not reach Showby at ${where}: ${reason}`, {
        hint: "Check that Showby is running and that the address is right.",
      });
    }
  }

  async function json<T>(response: Response): Promise<T> {
    const text = await response.text();
    let body: unknown;
    try {
      body = text === "" ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (!response.ok) throw errorFrom(response, body);
    if (body === undefined) {
      throw new ShowbyError(
        "unreachable",
        `Showby at ${where} answered with something that is not JSON (status ${response.status}).`,
        {
          hint: "Check that the address points at Showby and not at another site or a proxy page.",
        },
      );
    }
    return body as T;
  }

  function post(path: string, input: unknown) {
    return request(path, {
      method: "POST",
      headers: input === undefined ? {} : { "Content-Type": "application/json" },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
  }

  async function putOne(path: string, body: Body) {
    const response = await request(path, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: body as RequestInit["body"],
      ...(body instanceof ReadableStream ? { duplex: "half" as const } : {}),
    });
    return json<BlobRecord>(response);
  }

  /**
   * Each part is read and hashed as it is sliced, sent under its own SHA-256
   * unless the server already has it, and then all are joined. Only one part
   * is in memory at a time.
   */
  async function putInParts(sha256: string, body: Sized, partSize: number, upload: PutBlobOptions) {
    const total = sizeOf(body);
    const parts: string[] = [];
    let sent = 0;
    for (let start = 0; start < total; start += partSize) {
      const bytes = await slice(body, start, Math.min(total, start + partSize));
      const part = await hex(bytes);
      const path = `${PATHS.blob(part)}?part`;
      const head = await request(path, { method: "HEAD" });
      if (head.status === 404) await putOne(path, bytes);
      else if (!head.ok) throw errorFrom(head, undefined);
      parts.push(part);
      sent += bytes.byteLength;
      upload.onProgress?.({ sent, total });
    }
    return json<BlobRecord>(await post(PATHS.blobJoin(sha256), { parts }));
  }

  const operations = Object.fromEntries(
    Object.keys(OPERATIONS).map((name) => [
      name,
      async (input?: unknown) => json(await post(PATHS.operation(name as never), input)),
    ]),
  );

  return {
    ...operations,

    async hasBlob(sha256) {
      const response = await request(PATHS.blob(sha256), { method: "HEAD" });
      if (response.status === 404) return false;
      if (!response.ok) throw errorFrom(response, undefined);
      return true;
    },

    async putBlob(sha256, body, upload = {}) {
      const partSize = upload.partSize ?? PART_SIZE;
      if (!(partSize > 0)) throw new ShowbyError("invalid", "A part size must be above 0.");
      if (body instanceof ReadableStream || sizeOf(body) <= partSize) {
        const record = await putOne(PATHS.blob(sha256), body);
        upload.onProgress?.({ sent: record.size, total: record.size });
        return record;
      }
      try {
        return await putInParts(sha256, body, partSize, upload);
      } catch (error) {
        // Another upload of the same parts may have joined and removed them
        // just now. One more pass sends what is missing, or finds it done.
        if (!(error instanceof ShowbyError && error.code === "missing_blob")) throw error;
        return await putInParts(sha256, body, partSize, upload);
      }
    },

    fileUrl: (askId, index) => `${base}${PATHS.file(askId, index)}`,

    async readFile(askId, index) {
      const response = await request(PATHS.file(askId, index));
      if (!response.ok) {
        const text = await response.text();
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          body = undefined;
        }
        throw errorFrom(response, body);
      }
      return response;
    },

    pluginUrl: (pluginId, path) =>
      `${base}${PATHS.plugin(
        encodeURIComponent(pluginId),
        path.split("/").map(encodeURIComponent).join("/"),
      )}`,

    async signIn(token, label) {
      return json<Me>(await post(PATHS.session, { token, label }));
    },

    async pair(input) {
      return json<Me>(await post(PATHS.pair, input));
    },

    async passkeyOptions() {
      return json<PasskeyRequestOptions>(await post(PATHS.passkeyOptions, undefined));
    },

    async passkeySignIn(assertion) {
      return json<Me>(await post(PATHS.passkeyVerify, assertion));
    },

    async signOut() {
      const response = await request(PATHS.session, { method: "DELETE" });
      if (!response.ok) throw errorFrom(response, await response.json().catch(() => undefined));
    },
  } as ShowbyClient;
}

function sizeOf(body: Sized): number {
  return body instanceof Blob ? body.size : body.byteLength;
}

async function slice(body: Sized, start: number, end: number): Promise<Uint8Array<ArrayBuffer>> {
  if (body instanceof Blob) return new Uint8Array(await body.slice(start, end).arrayBuffer());
  const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : body;
  // A copy, so the part is a plain buffer that fetch and digest both accept.
  return bytes.slice(start, end) as Uint8Array<ArrayBuffer>;
}

async function hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let out = "";
  for (const byte of digest) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** Rebuild the server's ShowbyError from its answer. */
function errorFrom(response: Response, body: unknown): ShowbyError {
  const error = (body as { error?: Record<string, unknown> } | undefined)?.error;
  if (error && typeof error.code === "string" && typeof error.message === "string") {
    const code = error.code in ERROR_CODES ? (error.code as ErrorCode) : codeFor(response.status);
    return new ShowbyError(code, error.message, {
      hint: typeof error.hint === "string" ? error.hint : undefined,
      replacedBy: typeof error.replacedBy === "number" ? error.replacedBy : undefined,
    });
  }
  const code = codeFor(response.status);
  return new ShowbyError(code, `Showby refused the request (status ${response.status}, ${code}).`);
}

function codeFor(status: number): ErrorCode {
  if (status >= 500) return status === 503 ? "unreachable" : "internal";
  const match = Object.entries(ERROR_CODES).find(([, value]) => value === status);
  return match ? (match[0] as ErrorCode) : "invalid";
}
