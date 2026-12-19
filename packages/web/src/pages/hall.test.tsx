import { expect, test } from "bun:test";
import type { HallEntry } from "@showby/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { keys } from "../lib/data.ts";
import { HallPage } from "./hall.tsx";

const entry = {
  since: "2026-12-19T12:00:00.000Z",
  how: "One decision.",
  ask: {
    id: 12,
    kind: "ask",
    project: "game",
    lane: "art",
    question: "Which take?",
    choices: [{ label: "A" }],
    files: [],
    state: "answered",
    price: 1,
    createdAt: "2026-12-19T10:00:00.000Z",
    queuedAt: "2026-12-19T10:00:00.000Z",
    verdict: {
      id: 1,
      askId: 12,
      at: "2026-12-19T11:00:00.000Z",
      answer: { kind: "custom", control: "rate/stars", value: 4 },
    },
  },
} as HallEntry;

function render(scopes: string[]): string {
  const client = new QueryClient();
  client.setQueryData(keys.me, { scopes, open: false });
  client.setQueryData(keys.hall, [entry]);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Router ssrPath="/hall">
        <HallPage />
      </Router>
    </QueryClientProvider>,
  );
}

test("a hall card opens the ask only on a device that may watch the Record", () => {
  expect(render(["watch"])).toContain('href="/record/12"');
  expect(render(["review"])).not.toContain("/record");
});

test("a plugin answer is said in plain words, and how as the maker lane's own", () => {
  const page = render(["watch"]);
  expect(page).not.toContain("rate/stars");
  expect(page).toContain(">4<");
  expect(page).toContain("not checked");
});
