// The page's files: from the binary, from packages/web/dist, or a note that
// the page has not been built.
import { existsSync, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";

/** Finds a file by its URL path, such as "/index.html". */
export type AssetSource = (path: string) => Promise<Blob | null>;

/** A source over a map from URL path to file path, such as the embedded files. */
export function mapSource(files: Record<string, string>): AssetSource {
  return async (path) => {
    const file = files[path];
    return file === undefined ? null : Bun.file(file);
  };
}

/** A source over a directory on disk, read on each request so a rebuild shows up. */
export function dirSource(root: string): AssetSource {
  const base = normalize(root);
  return async (path) => {
    const full = normalize(join(base, path));
    if (full !== base && !full.startsWith(base.endsWith(sep) ? base : base + sep)) return null;
    try {
      return statSync(full).isFile() ? Bun.file(full) : null;
    } catch {
      return null;
    }
  };
}

const NOT_BUILT = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Showby</title>
<style>
  body { background: #161616; color: #d8d8d8; font: 16px/1.5 system-ui, sans-serif; margin: 0; padding: 4rem 1rem; }
  main { max-width: 36rem; margin: 0 auto; }
  code { font-family: ui-monospace, monospace; background: #262626; padding: 0.1em 0.4em; }
</style>
<main>
  <h1>The page has not been built</h1>
  <p>Showby is running, and agents can ask. To see the page, build it from the repository root with <code>bun run build</code>, then reload.</p>
</main>
</html>
`;

/** Paths the page owns: no extension, and not the API or a plugin. */
function isPageRoute(path: string): boolean {
  if (path === "/api" || path.startsWith("/api/")) return false;
  if (path === "/plugins" || path.startsWith("/plugins/")) return false;
  const last = path.slice(path.lastIndexOf("/") + 1);
  return !last.includes(".");
}

/**
 * The build's hashed files, such as /assets/index-B3xk9_aZ.js, never change.
 * Files from public/ keep their names across builds (icons, the manifest),
 * so they are only ever cached briefly.
 */
function isHashed(path: string): boolean {
  return path.startsWith("/assets/");
}

/**
 * Checked on every load: the page itself, the service worker (a stale one
 * keeps the installed app on an old build) and the app manifest.
 */
function isAlwaysChecked(path: string): boolean {
  return path === "/index.html" || path === "/sw.js" || path === "/manifest.webmanifest";
}

/** Serve the page from `source`, falling back to index.html for page routes. */
export function createAssets(source: AssetSource | null) {
  return async (request: Request): Promise<Response | null> => {
    if (request.method !== "GET" && request.method !== "HEAD") return null;
    let path: string;
    try {
      path = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      return null;
    }
    if (path.includes("\0")) return null;
    const head = request.method === "HEAD";

    if (!source) {
      if (path !== "/index.html" && !isPageRoute(path)) return null;
      return new Response(head ? null : NOT_BUILT, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
      });
    }

    let file = path === "/" ? null : await source(path);
    let name = path;
    if (!file && (path === "/" || isPageRoute(path))) {
      file = await source("/index.html");
      name = "/index.html";
    }
    if (!file) return null;

    return new Response(head ? null : file, {
      headers: {
        "content-type": file.type || "application/octet-stream",
        "content-length": String(file.size),
        "cache-control": isAlwaysChecked(name)
          ? "no-cache"
          : isHashed(name)
            ? "public, max-age=31536000, immutable"
            : "public, max-age=300",
      },
    });
  };
}

/** True inside a binary made by `bun build --compile`. */
export function isCompiled(): boolean {
  return import.meta.url.includes("$bunfs") || import.meta.url.includes("~BUN");
}

/**
 * Where the page comes from: the files embedded in the binary, else
 * packages/web/dist next to this source, else null (the "not built" note).
 */
export async function pageSource(): Promise<AssetSource | null> {
  if (isCompiled()) {
    try {
      const { files } = await import("./embedded.generated.ts");
      if (Object.keys(files).length > 0) return mapSource(files);
    } catch {
      // Built without the page.
    }
    return null;
  }
  const dist = join(import.meta.dir, "..", "..", "..", "..", "packages", "web", "dist");
  return existsSync(join(dist, "index.html")) ? dirSource(dist) : null;
}
