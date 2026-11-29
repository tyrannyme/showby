// Queries over the client, and what keeps them fresh: every event from the
// feed refetches what it touches. Local state (a half-typed answer) lives in
// components, so a refetch never loses it.
import { QueryClient, useQuery } from "@tanstack/react-query";
import { DEFAULT_SETTINGS, ShowbyError, type Scope, type ShowbyEvent } from "@showby/protocol";
import { useEffect } from "react";
import { client, onEvent, onReturn } from "./client.ts";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, error) => !(error instanceof ShowbyError && error.status < 500) && count < 2,
      refetchOnWindowFocus: true,
      staleTime: 2_000,
    },
  },
});

export const keys = {
  me: ["me"] as const,
  queue: ["queue"] as const,
  held: ["held"] as const,
  ask: (id: number) => ["ask", id] as const,
  asks: ["asks"] as const,
  settings: ["settings"] as const,
  themes: ["themes"] as const,
  plugins: ["plugins"] as const,
  tokens: ["tokens"] as const,
};

/** What a feed event makes stale. */
export function staleFor(event: Pick<ShowbyEvent, "type" | "askId">): (readonly unknown[])[] {
  if (event.type === "settings.changed") return [keys.settings, keys.queue, keys.held];
  if (event.type === "theme.changed") return [keys.themes, keys.settings];
  if (event.type === "plugin.changed") return [keys.plugins];
  const touched: (readonly unknown[])[] = [keys.queue, keys.held, keys.asks];
  if (event.askId !== undefined) touched.push(keys.ask(event.askId));
  return touched;
}

/** Refetch on every event, and everything when the page comes back from being put away. */
export function useLive() {
  useEffect(() => {
    const stop = onEvent((event) => {
      for (const key of staleFor(event)) void queryClient.invalidateQueries({ queryKey: key });
    });
    const back = onReturn(() => void queryClient.invalidateQueries());
    return () => {
      stop();
      back();
    };
  }, []);
}

export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: () => client.me(),
    retry: false,
    staleTime: 60_000,
  });
}

export function can(scopes: readonly Scope[] | undefined, scope: Scope) {
  return !!scopes?.includes(scope);
}

export function useSettings(enabled = true) {
  return useQuery({
    queryKey: keys.settings,
    queryFn: () => client.getSettings(),
    enabled,
    placeholderData: DEFAULT_SETTINGS,
  });
}

export function useThemes(enabled = true) {
  return useQuery({
    queryKey: keys.themes,
    queryFn: async () => (await client.listThemes()).themes,
    enabled,
  });
}

/** Plain words for any error, with its hint when it has one. */
export function describe(error: unknown): { message: string; hint?: string } {
  if (error instanceof ShowbyError) return { message: error.message, hint: error.hint };
  if (error instanceof Error) return { message: error.message };
  return { message: String(error) };
}
