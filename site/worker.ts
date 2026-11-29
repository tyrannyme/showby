// The site is static files, served by Workers static assets. This runs only for
// "/" (see wrangler.jsonc): a client that prefers Markdown to HTML, as some agents
// do, gets the setup guide itself instead of the page.

type Env = { ASSETS: { fetch: (request: Request | URL) => Promise<Response> } };

/** The q value the Accept header gives a type, or 0 when it does not name it. */
function quality(accept: string, type: string): number {
  for (const part of accept.split(",")) {
    const [name, ...params] = part.trim().split(";");
    if (name?.trim().toLowerCase() !== type) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    return q ? Number(q.slice(2)) || 0 : 1;
  }
  return 0;
}

export function prefersMarkdown(accept: string | null): boolean {
  if (!accept) return false;
  return quality(accept, "text/markdown") > quality(accept, "text/html");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const markdown = url.pathname === "/" && prefersMarkdown(request.headers.get("Accept"));
    const response = await env.ASSETS.fetch(markdown ? new URL("/setup.md", url) : request);
    const out = new Response(response.body, response);
    if (url.pathname === "/") out.headers.append("Vary", "Accept");
    if (markdown) {
      out.headers.set("Content-Type", "text/markdown; charset=utf-8");
      out.headers.set("Content-Location", "/setup.md");
    }
    return out;
  },
};
