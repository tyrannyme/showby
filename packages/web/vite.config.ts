import { OPERATIONS } from "@showby/protocol";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, defineConfig, type Plugin } from "vite";
import { precacheList } from "./src/lib/device.ts";

// The page is a static single-page app served from "/" by every host. In dev,
// the API, the live socket and plugin files come from a running `showby serve`,
// on port 4747 unless SHOWBY_DEV_SERVER names another (a full URL).
const server = process.env.SHOWBY_DEV_SERVER ?? "http://127.0.0.1:4747";
const here = fileURLToPath(new URL(".", import.meta.url));

/**
 * Builds src/sw/sw.ts to /sw.js once the page is written, with the list of
 * files to keep for offline use and a build id taken from their contents, so
 * any change to the shell installs a new worker. Dev serves no worker.
 */
function serviceWorker(): Plugin {
  let outDir = "";
  let emitted: string[] = [];
  return {
    name: "showby-service-worker",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    generateBundle(_, bundle) {
      // The offline screen needs the entry and its static dependencies. Fetch
      // secondary screens only when opened, just as on the first visit.
      const files = new Set<string>();
      function include(name: string) {
        const file = bundle[name];
        if (!file || files.has(name)) return;
        files.add(name);
        if (file.type === "chunk") file.imports.forEach(include);
      }
      for (const [name, file] of Object.entries(bundle)) {
        if (file.type === "asset" || file.isEntry) include(name);
      }
      emitted = [...files];
    },
    async closeBundle() {
      const icons = readdirSync(join(here, "public", "icons")).map((file) => `icons/${file}`);
      const shell = precacheList([...emitted, "manifest.webmanifest", "favicon.svg", ...icons]);
      const hash = createHash("sha256");
      const index = createHash("sha256");
      for (const path of shell) {
        const bytes = readFileSync(join(outDir, path));
        hash.update(path).update(bytes);
        if (path === "/index.html") index.update(bytes);
      }
      await build({
        configFile: false,
        logLevel: "warn",
        define: {
          SHOWBY_PRECACHE: JSON.stringify(shell),
          SHOWBY_INDEX_SHA256: JSON.stringify(index.digest("hex")),
          SHOWBY_BUILD: JSON.stringify(hash.digest("hex").slice(0, 16)),
        },
        build: {
          outDir,
          emptyOutDir: false,
          copyPublicDir: false,
          lib: {
            entry: join(here, "src", "sw", "sw.ts"),
            formats: ["iife"],
            name: "showbyServiceWorker",
            fileName: () => "sw.js",
          },
        },
      });
    },
  };
}

/** The card a chat app shows for a shared link. It fetches /shared without the fragment, so it
 * reads only this: words for the friend, never anything about the ask. */
const SHARED_CARD = {
  title: "Someone wants your view",
  description:
    "Someone is showing you something on Showby and asks what you think. Open the link to see it and give your view.",
};

/**
 * Writes /shared.html, the page with the card's title and tags, for a shared link. Both hosts
 * serve it at /shared (Cloudflare's assets find a page's .html; the local host looks for one), so
 * every other page keeps index.html's plain title. Some chat apps take a card's picture only by
 * its full address, so a build with SHOWBY_ORIGIN set names it there; without, by its path.
 */
function sharedPage(): Plugin {
  let outDir = "";
  return {
    name: "showby-shared-page",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      const { title, description } = SHARED_CARD;
      const image = `${(process.env.SHOWBY_ORIGIN ?? "").replace(/\/+$/, "")}/icons/icon-512.png`;
      const tags = [
        `<title>${title}</title>`,
        `<meta name="description" content="${description}" />`,
        `<meta property="og:type" content="website" />`,
        `<meta property="og:site_name" content="Showby" />`,
        `<meta property="og:title" content="${title}" />`,
        `<meta property="og:description" content="${description}" />`,
        `<meta property="og:image" content="${image}" />`,
        `<meta property="og:image:width" content="512" />`,
        `<meta property="og:image:height" content="512" />`,
        `<meta property="og:image:alt" content="Showby" />`,
        `<meta name="twitter:card" content="summary" />`,
        `<meta name="twitter:title" content="${title}" />`,
        `<meta name="twitter:description" content="${description}" />`,
        `<meta name="twitter:image" content="${image}" />`,
      ].join("\n    ");
      const index = readFileSync(join(outDir, "index.html"), "utf8");
      if (!index.includes("<title>Showby</title>"))
        throw new Error("index.html has no title to replace.");
      writeFileSync(join(outDir, "shared.html"), index.replace("<title>Showby</title>", tags));
    },
  };
}

/** The two faces every screen uses, fetched with the script rather than once it has drawn. */
function fontsFirst(): Plugin {
  return {
    name: "showby-fonts-first",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (_, { bundle }) =>
        Object.keys(bundle ?? {})
          .filter((file) => /\/(inter|jetbrains-mono)-latin-wght-normal-/.test(file))
          .map((file) => ({
            tag: "link",
            attrs: {
              rel: "preload",
              as: "font",
              type: "font/woff2",
              href: `/${file}`,
              crossorigin: "",
            },
            injectTo: "head" as const,
          })),
    },
  };
}

export default defineConfig({
  base: "/",
  define: { SHOWBY_OPERATION_NAMES: JSON.stringify(Object.keys(OPERATIONS)) },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: [tailwindcss(), react(), fontsFirst(), serviceWorker(), sharedPage()],
  server: {
    proxy: {
      "/api": { target: server, ws: true },
      "/plugins": { target: server },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
