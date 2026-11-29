// Which page a live-socket request comes from.
/**
 * A browser may only open the live socket from the page's own origin, so
 * another site cannot follow changes with the person's cookie.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}
