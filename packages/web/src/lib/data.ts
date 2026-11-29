// Queries over the client, and what keeps them fresh: every event from the
// feed refetches what it touches. Local state (a half-typed answer) lives in
// components, so a refetch never loses it.
import { QueryClient, useQuery } from "@tanstack/react-query";
import { DEFAULT_SETTINGS, ShowbyError, type Scope } from "@showby/protocol";
import { useEffect } from "react";
import { client, onEvent, onReturn } from "./client.ts";
import { keys, staleFor } from "./stale.ts";

export { keys, staleFor };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, error) => !(error instanceof ShowbyError && error.status < 500) && count < 2,
      refetchOnWindowFocus: true,
      staleTime: 2_000,
    },
  },
});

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

/** Every project with its counts (J4, J5). Needs `watch`. */
export function useProjects(enabled = true) {
  return useQuery({
    queryKey: keys.projects,
    queryFn: async () => (await client.listProjects()).projects,
    enabled,
  });
}

/** Pause or resume a project, or set or lift the focus, and refetch what they decide. */
export async function changeProjects(
  change: { pause: string } | { resume: string } | { focus: string | null },
) {
  if ("pause" in change) await client.setProject({ name: change.pause, paused: true });
  else if ("resume" in change) await client.setProject({ name: change.resume, paused: false });
  else await client.setFocus({ project: change.focus });
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: keys.queue }),
    queryClient.invalidateQueries({ queryKey: keys.projects }),
  ]);
  void queryClient.invalidateQueries({ queryKey: keys.asks });
}

/** Plain words for any error, with its hint when it has one. */
export function describe(error: unknown): { message: string; hint?: string } {
  if (error instanceof ShowbyError) return { message: error.message, hint: error.hint };
  if (error instanceof Error) return { message: error.message };
  return { message: String(error) };
}
