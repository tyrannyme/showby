import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { keys } from "../lib/data.ts";
import { FyiPage } from "./fyi.tsx";

test("the FYI filter keeps a literal %2F distinct from a slash in a lane", () => {
  for (const lane of ["feature%2Fui", "feature/ui"]) {
    const client = new QueryClient();
    const search = new URLSearchParams({ project: "game", lane });
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Router ssrPath={`/fyi?${search}`}>
          <FyiPage />
        </Router>
      </QueryClientProvider>,
    );
    expect(client.getQueryState([...keys.asks, "fyi", "game", lane, 50])).toBeDefined();
  }
});
