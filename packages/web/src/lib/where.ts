// Where a screen stopped working, in words the person can pass on with the report.

const SCREENS: [prefix: string, name: string][] = [
  ["/quick", "Quick"],
  ["/review", "Second look"],
  ["/fyi", "FYI"],
  ["/record", "Record"],
  ["/hall", "Hall of fame"],
  ["/maps", "Maps"],
  ["/settings", "Settings"],
  ["/p/", "a plugin's page"],
  ["/shared", "a shared ask"],
];

/** The screen at `path`, by the name its menu gives it. */
export function screenAt(path: string): string {
  if (path === "/" || path === "") return "Queue";
  return SCREENS.find(([prefix]) => path.startsWith(prefix))?.[1] ?? path;
}

/** "Screen: Queue. Ask on screen: #2248. Window: 1920 × 880." The Record names its ask by address. */
export function whereItStopped(at: {
  path: string;
  front: number | null;
  width: number;
  height: number;
}): string {
  const ask = at.path === "/" ? at.front : Number(/^\/record\/(\d+)/.exec(at.path)?.[1] ?? NaN);
  const front = ask && Number.isFinite(ask) ? ` Ask on screen: #${ask}.` : "";
  return `Screen: ${screenAt(at.path)}.${front} Window: ${at.width} × ${at.height}.`;
}
