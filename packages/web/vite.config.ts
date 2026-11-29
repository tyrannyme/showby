import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// The page is a static single-page app served from "/" by every host. In dev,
// the API, the live socket and plugin files come from a running `showby serve`,
// on port 4747 unless SHOWBY_DEV_SERVER names another (a full URL).
const server = process.env.SHOWBY_DEV_SERVER ?? "http://127.0.0.1:4747";

export default defineConfig({
  base: "/",
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: [tailwindcss(), react()],
  server: {
    proxy: {
      "/api": { target: server, ws: true },
      "/plugins": { target: server },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
