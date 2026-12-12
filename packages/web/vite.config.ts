import { OPERATIONS } from "@showby/protocol";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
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

export default defineConfig({
  base: "/",
  define: { SHOWBY_OPERATION_NAMES: JSON.stringify(Object.keys(OPERATIONS)) },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: [tailwindcss(), react(), serviceWorker()],
  server: {
    proxy: {
      "/api": { target: server, ws: true },
      "/plugins": { target: server },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
