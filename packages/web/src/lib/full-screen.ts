// A page file over the whole screen. Its box goes full screen where it stands, so the page is
// never loaded again: a game carries on where it was.

/** False on an iPhone, where only a video can take the whole screen. */
export function canFullScreen(): boolean {
  return typeof document !== "undefined" && document.fullscreenEnabled === true;
}

/** Full screen for the page shown from this address (components/page-viewer.tsx); false when it
 * cannot be. The full-size view draws last, so its copy wins over the stage's. */
export function enterFullScreen(url: string): boolean {
  const box = [
    ...document.querySelectorAll<HTMLElement>(`[data-stage-page="${CSS.escape(url)}"]`),
  ].at(-1);
  if (!box || !canFullScreen()) return false;
  void box.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
  return true;
}
