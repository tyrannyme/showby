// The client every program uses: the CLI, the page, plugins and outside
// programs. Web-standard APIs only.
import { ERROR_CODES, type ErrorCode, type Me, ShowbyError } from "./model.ts";
import { type BlobRecord, OPERATIONS, PATHS, type ShowbyClient } from "./operations.ts";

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

    async putBlob(sha256, body) {
      const stream = body instanceof ReadableStream;
      const response = await request(PATHS.blob(sha256), {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: body as RequestInit["body"],
        ...(stream ? { duplex: "half" as const } : {}),
      });
      return json<BlobRecord>(response);
    },

    fileUrl: (askId, index) => `${base}${PATHS.file(askId, index)}`,

    pluginUrl: (pluginId, path) =>
      `${base}${PATHS.plugin(
        encodeURIComponent(pluginId),
        path.split("/").map(encodeURIComponent).join("/"),
      )}`,

    async signIn(token) {
      return json<Me>(await post(PATHS.session, { token }));
    },

    async signOut() {
      const response = await request(PATHS.session, { method: "DELETE" });
      if (!response.ok) throw errorFrom(response, await response.json().catch(() => undefined));
    },
  } as ShowbyClient;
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
