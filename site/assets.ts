// Files the site takes from the app, so they have one source.
import { join } from "node:path";

export const root = join(import.meta.dir, "..");
const web = join(root, "packages", "web");

const font = (name: string) =>
  Bun.resolveSync(`@fontsource-variable/${name}/files/${name}-latin-wght-normal.woff2`, web);

/** Served path → source file. */
export const FROM_APP: Record<string, string> = {
  "fonts/inter.woff2": font("inter"),
  "fonts/jetbrains-mono.woff2": font("jetbrains-mono"),
  "icon.svg": join(web, "icon.svg"),
  "favicon.svg": join(web, "icon-small.svg"),
  "icons/favicon-32.png": join(web, "public", "icons", "favicon-32.png"),
  "icons/touch-180.png": join(web, "public", "icons", "touch-180.png"),
  "icons/icon-192.png": join(web, "public", "icons", "icon-192.png"),
  "icons/icon-512.png": join(web, "public", "icons", "icon-512.png"),
  "install.sh": join(root, "scripts", "install.sh"),
  "install.ps1": join(root, "scripts", "install.ps1"),
};
