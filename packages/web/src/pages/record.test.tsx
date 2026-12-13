import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { keys } from "../lib/data.ts";
import { RecordPage } from "./record.tsx";

test("the record searches what its address says, a plus or a percent included", () => {
  for (const q of ["a+b", "100%", "#1104"]) {
    const client = new QueryClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Router ssrPath={`/record?${new URLSearchParams({ q, project: "game" })}`}>
          <RecordPage />
        </Router>
      </QueryClientProvider>,
    );
    const shown = { q, project: "game", state: undefined };
    expect(client.getQueryState([...keys.asks, "record", shown, 50])).toBeDefined();
    expect(html).toContain(`value="${q}"`);
    expect(html).not.toContain(">Filter<");
  }
});
