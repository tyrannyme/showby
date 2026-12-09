/**
 * A browser may only open the live socket from the page's own origin, so
 * another site cannot follow changes with the person's cookie.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return !origin || URL.parse(origin)?.host === new URL(request.url).host;
}
