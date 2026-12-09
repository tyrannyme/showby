// The browser tab shows what waits: a dot on the icon and a count in the
// title, "(3) Showby", from the same count as the app badge (badgeCount).
// A dot, not a digit: a tab icon is drawn at 16 CSS pixels whatever sizes are
// offered, where a digit is unreadable; the title says how many.

export const TITLE = "Showby";

/** The tab's title: "(3) Showby", or plain "Showby" at zero or when the count is not known. */
export function tabTitle(count: number | null): string {
  return count && count > 0 ? `(${count > 99 ? "99+" : count}) ${TITLE}` : TITLE;
}

/** What the icon shows; the icon is drawn again only when this changes. */
export type TabIcon = "plain" | "dot";

export function tabIcon(count: number | null): TabIcon {
  return count && count > 0 ? "dot" : "plain";
}

// The favicon, pixel-aligned on a 16 pixel grid (32 units to a pixel at 16 px).
const ICON = `<rect width="512" height="512" fill="#181818"/><rect x="64" y="64" width="384" height="384" rx="64" fill="#f0b429"/><g fill="#181818"><rect x="160" y="128" width="64" height="64"/><rect x="224" y="128" width="64" height="224"/><rect x="160" y="320" width="192" height="64"/></g>`;

/**
 * The dot: red, unlike the amber key or any tab strip, in a one pixel dark
 * ring, centred on a pixel corner so at 16 px it covers whole pixels.
 */
export const DOT_COLOUR = "#ef4444";
const DOT = `<circle cx="384" cy="128" r="128" fill="#181818"/><circle cx="384" cy="128" r="96" fill="${DOT_COLOUR}"/>`;

/** The icon as SVG: the app's favicon, with the dot when something waits. */
export function tabIconSvg(icon: TabIcon): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${ICON}${icon === "dot" ? DOT : ""}</svg>`;
}

let shown: TabIcon = "plain";
let plainHrefs: Map<HTMLLinkElement, string> | undefined;

/** Show the count on the tab; null when it is not known shows the plain icon and title. */
export function showTabBadge(count: number | null) {
  if (typeof document === "undefined") return;
  const title = tabTitle(count);
  if (document.title !== title) document.title = title;
  const icon = tabIcon(count);
  if (icon === shown) return;
  shown = icon;
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')];
  plainHrefs ??= new Map(links.map((link) => [link, link.href]));
  if (icon === "plain") {
    for (const [link, href] of plainHrefs) link.href = href;
    return;
  }
  const url = `data:image/svg+xml,${encodeURIComponent(tabIconSvg(icon))}`;
  for (const link of links) {
    if (link.type === "image/svg+xml") link.href = url;
  }
  // The PNG link, for browsers that do not take SVG icons: drawn from the same SVG.
  void pngFrom(url, 32).then((png) => {
    if (shown !== icon || !png) return;
    for (const link of links) if (link.type === "image/png") link.href = png;
  });
}

async function pngFrom(url: string, size: number): Promise<string | null> {
  try {
    const image = new Image(size, size);
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(image, 0, 0, size, size);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}
