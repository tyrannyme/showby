// Queries over the client, and what keeps them fresh: every event from the
// feed refetches what it touches. Local state (a half-typed answer) lives in
// components, so a refetch never loses it.
import { QueryClient, useQuery } from "@tanstack/react-query";
import { DEFAULT_SETTINGS, type Me, ShowbyError, type Scope } from "@showby/protocol";
import { useEffect, useSyncExternalStore } from "react";
import {
  access,
  client,
  onEvent,
  onReturn,
  onSignedOut,
  signedInAgain,
  wasSignedOut,
} from "./client.ts";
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

// Signed out from elsewhere: what the page held belonged to that session.
onSignedOut(() => {
  if (wasSignedOut()) queryClient.clear();
});

/** True while the page shows the sign-in screen because this device was signed out. */
export function useSignedOut(): boolean {
  return useSyncExternalStore(onSignedOut, wasSignedOut);
}

const NEW_DEVICE = "showby.newDevice";

/** Signed in just now, by any way: the page carries on as this person, and offers what helps next time. */
export function signedIn(me: Me) {
  queryClient.setQueryData(keys.me, me);
  signedInAgain();
  try {
    localStorage.setItem(NEW_DEVICE, "1");
  } catch {
    // Not offered; no harm.
  }
}

/** True once after this device signed in, until the offer is used or dismissed. */
export function isNewDevice(): boolean {
  try {
    return localStorage.getItem(NEW_DEVICE) === "1";
  } catch {
    return false;
  }
}

export function doneWithNewDevice() {
  try {
    localStorage.removeItem(NEW_DEVICE);
  } catch {
    // It shows again next time.
  }
}

export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => {
      const me = await client.me();
      if (!me.open) access.signedIn();
      return me;
    },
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
