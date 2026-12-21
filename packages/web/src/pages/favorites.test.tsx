import { expect, test } from "bun:test";
import type { Ask } from "@showby/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { FavoriteStar } from "../components/favorite.tsx";
import { keys } from "../lib/data.ts";
import { RecordPage } from "./record.tsx";

const fyi = {
  id: 7,
  kind: "fyi",
  project: "game",
  lane: "art",
  question: "The new title screen.",
  choices: [],
  files: [],
  state: "seen",
  createdAt: "2026-12-19T10:00:00.000Z",
  queuedAt: "2026-12-19T10:00:00.000Z",
  favoriteAt: "2026-12-20T09:00:00.000Z",
} as Ask;

function render(node: React.ReactNode, path: string, setup: (client: QueryClient) => void) {
  const client = new QueryClient();
  setup(client);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Router ssrPath={path}>{node}</Router>
    </QueryClientProvider>,
  );
}

const person = (client: QueryClient) =>
  client.setQueryData(keys.me, { scopes: ["answer", "watch"], open: false });
const watcher = (client: QueryClient) =>
  client.setQueryData(keys.me, { scopes: ["watch"], open: false });

test("the star is pressed on a favorite, open on any other, and only the person sees it", () => {
  const on = render(<FavoriteStar ask={fyi} />, "/", person);
  expect(on).toContain('aria-pressed="true"');
  expect(on).toContain("Take out of Favorites");
  const off = render(<FavoriteStar ask={{ id: 8 }} />, "/", person);
  expect(off).toContain('aria-pressed="false"');
  expect(off).toContain("Add to Favorites");
  expect(render(<FavoriteStar ask={fyi} />, "/", watcher)).toBe("");
});

test("Favorites lists the favorites, each opening as a Record entry, and says how to make one", () => {
  const shown = { favorites: true };
  const list = render(<RecordPage />, "/record?favorites=1", (client) =>
    client.setQueryData([...keys.asks, "record", shown, 50], { asks: [fyi] }),
  );
  expect(list).toContain(">Favorites<");
  expect(list).toContain('href="/record/7"');
  const none = render(<RecordPage />, "/record?favorites=1", (client) =>
    client.setQueryData([...keys.asks, "record", shown, 50], { asks: [] }),
  );
  expect(none).toContain("No favorites yet. Tap the star on an ask or fyi to find it here again.");
});
