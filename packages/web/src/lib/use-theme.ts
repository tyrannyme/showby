import { useEffect, useState } from "react";
import { DEFAULT_SETTINGS } from "@showby/protocol";
import { useSettings, useThemes } from "./data.ts";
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

/** Keep the root element on the active theme (T1). */
export function useTheme(canWatch: boolean) {
  const settings = useSettings(canWatch);
  const themes = useThemes(canWatch);
  const systemDark = useSystemDark();
  const choice = settings.data?.theme ?? DEFAULT_SETTINGS.theme;
  const theme = activeTheme(choice, themes.data ?? [], systemDark);
  useEffect(() => {
    applyTheme(document.documentElement, theme);
  }, [theme]);
}
