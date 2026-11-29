import { useEffect, useState, useSyncExternalStore } from "react";
import { DEFAULT_SETTINGS, type Theme } from "@showby/protocol";
import { useSettings, useThemes } from "./data.ts";
import { syncThemeColor } from "./pwa.ts";
import { activeTheme, applyTheme } from "./themes.ts";

const query = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

function useSystemDark() {
  const [dark, setDark] = useState(query?.matches ?? true);
  useEffect(() => {
    if (!query) return;
    const listen = () => setDark(query.matches);
    query.addEventListener("change", listen);
    return () => query.removeEventListener("change", listen);
  }, []);
  return dark;
}

// A theme shown before it is saved, from Settings. Null shows the active one.
let preview: Theme | null = null;
const previewListeners = new Set<() => void>();

export function setPreviewTheme(theme: Theme | null) {
  preview = theme;
  for (const listener of previewListeners) listener();
}

function usePreviewTheme() {
  return useSyncExternalStore(
    (listener) => {
      previewListeners.add(listener);
      return () => previewListeners.delete(listener);
    },
    () => preview,
  );
}

/** Keep the root element on the active theme (T1), or on a preview of one. */
export function useTheme(canWatch: boolean) {
  const settings = useSettings(canWatch);
  const themes = useThemes(canWatch);
  const systemDark = useSystemDark();
  const choice = settings.data?.theme ?? DEFAULT_SETTINGS.theme;
  const previewing = usePreviewTheme();
  const theme = previewing ?? activeTheme(choice, themes.data ?? [], systemDark);
  useEffect(() => {
    applyTheme(document.documentElement, theme);
    syncThemeColor();
  }, [theme]);
}
