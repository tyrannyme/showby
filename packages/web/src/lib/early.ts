// Requests index.html sends before the script has loaded: who is signed in, the queue, the theme and the
// first file of the ask in front (a page; a picture goes in the browser's own cache).
// Whoever would ask for one takes it from here instead, once.

declare global {
  interface Window {
    showbyEarly?: Record<string, Promise<Response> | HTMLImageElement[] | undefined>;
  }
}

/** The answer to a request already sent, or nothing when there was none, it failed or was refused:
 * then it is asked for anew, so signing in never meets an old refusal. */
export async function early(path: string): Promise<Response | undefined> {
  const sent = typeof window === "undefined" ? undefined : window.showbyEarly;
  const answer = sent?.[path];
  if (!sent || !answer || Array.isArray(answer)) return undefined;
  delete sent[path];
  const response = await answer.catch(() => undefined);
  return response?.ok ? response : undefined;
}
