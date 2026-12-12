import { hashedAsset } from "../../../packages/web/src/lib/shell.ts";

/** The assets binding can return the SPA's HTML even at a missing chunk's
 * address. Never pin that fallback, a redirect, or a session cookie. */
export function cacheAsset(path: string, response: Response): Response {
  if (response.status !== 200 || response.headers.has("set-cookie")) return response;
  const type = response.headers.get("content-type")?.split(";")[0]?.toLowerCase();
  const check = type === "text/html" || path === "/sw.js" || path === "/manifest.webmanifest";
  if (!check && !hashedAsset(path)) return response;

  const result = new Response(response.body, response);
  result.headers.set("cache-control", check ? "no-cache" : "public, max-age=31536000, immutable");
  return result;
}
