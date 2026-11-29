// First, before anything else runs: on /pair, take the sign-in secret out of
// the address (lib/pair-route.ts).
import "./lib/pair-capture.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { queryClient } from "./lib/data.ts";
import { watchInput } from "./lib/motion.ts";
import { startPwa } from "./lib/pwa.ts";
import "./styles.css";

startPwa();
// Before the page listens to anything: which input drives it, key or pointer.
watchInput();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
