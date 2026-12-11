// Which files of the app shell a new service worker may copy from the last
// build's cache instead of downloading again (sw/sw.ts).

/**
 * Vite names what it emits `assets/<name>-<hash>.<ext>`, the hash eight
 * characters of the file's content, so the same address is the same bytes in
 * every build. Anything else (index.html, the manifest, the icons) keeps its
 * address when it changes, and is always fetched fresh.
 */
export function hashedAsset(path: string): boolean {
  return /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/.test(path);
}
