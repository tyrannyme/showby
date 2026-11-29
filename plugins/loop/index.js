// Plays one stretch of a clip or sound over and over. Alt+I marks where it
// starts, Alt+O where it ends, Alt+L clears both. It only inspects: it never
// answers the ask.

const STYLE = `
.sby-loop { display: inline-flex; align-items: center; gap: 0.25rem; font: inherit; color: var(--foreground); }
.sby-loop button { display: inline-flex; align-items: center; gap: 0.35rem; font: inherit; cursor: pointer;
  color: var(--foreground); background: transparent; border: 1px solid var(--border); border-radius: 4px; padding: 0.15rem 0.5rem; }
.sby-loop button:hover { background: var(--muted); }
.sby-loop button:focus-visible { outline: 2px solid var(--ring, var(--primary)); outline-offset: 1px; }
.sby-loop kbd { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.8em; color: var(--primary); }
.sby-loop output { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.85em; color: var(--muted-foreground); margin-left: 0.25rem; }
`;

/**
 * "1:02.50" from seconds.
 * @param {number} seconds
 */
export function clock(seconds) {
  const whole = Math.max(0, seconds);
  const minutes = Math.floor(whole / 60);
  const rest = (whole - minutes * 60).toFixed(2).padStart(5, "0");
  return `${minutes}:${rest}`;
}

/**
 * Where the transport should jump to keep inside the loop, or null to leave it.
 * @param {{ start: number | null, end: number | null }} loop
 * @param {number} time
 * @param {boolean} playing
 * @returns {number | null}
 */
export function loopSeek(loop, time, playing) {
  if (!playing || loop.start === null || loop.end === null || loop.end <= loop.start) return null;
  return time >= loop.end || time < loop.start - 0.25 ? loop.start : null;
}

/** @param {KeyboardEvent} event */
function typing(event) {
  const target = /** @type {HTMLElement | null} */ (event.target);
  return !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

/**
 * A button that shows its key.
 * @param {string} text
 * @param {string} key
 * @param {() => void} action
 */
function button(text, key, action) {
  const node = document.createElement("button");
  node.type = "button";
  const kbd = document.createElement("kbd");
  kbd.textContent = key;
  node.append(text, kbd);
  node.addEventListener("click", action);
  return node;
}

/** @type {import("@showby/plugin").PluginModule} */
export default {
  controls: {
    loop(element, context) {
      const { playback } = context;
      /** @type {{ start: number | null, end: number | null }} */
      const loop = { start: null, end: null };

      const root = document.createElement("div");
      root.className = "sby-loop";
      root.setAttribute("role", "group");
      root.setAttribute("aria-label", "A/B loop");
      const style = document.createElement("style");
      style.textContent = STYLE;
      const shown = document.createElement("output");

      function show() {
        shown.textContent =
          loop.start === null && loop.end === null
            ? "No loop"
            : `${loop.start === null ? "–" : clock(loop.start)} → ${loop.end === null ? "–" : clock(loop.end)}`;
      }

      function markStart() {
        loop.start = playback.time;
        if (loop.end !== null && loop.end <= loop.start) loop.end = null;
        show();
      }
      function markEnd() {
        const time = playback.time;
        if (loop.start !== null && time <= loop.start) return;
        loop.end = time;
        if (loop.start === null) loop.start = 0;
        show();
        playback.seek(loop.start);
      }
      function clear() {
        loop.start = null;
        loop.end = null;
        show();
      }

      root.append(
        style,
        button("In", "Alt I", markStart),
        button("Out", "Alt O", markEnd),
        button("Clear", "Alt L", clear),
        shown,
      );
      show();
      element.append(root);

      const unsubscribe = playback.subscribe(() => {
        const to = loopSeek(loop, playback.time, playback.playing);
        if (to !== null) playback.seek(to);
      });

      /** @param {KeyboardEvent} event */
      function onKey(event) {
        if (
          !event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.defaultPrevented ||
          typing(event)
        ) {
          return;
        }
        const action = { KeyI: markStart, KeyO: markEnd, KeyL: clear }[event.code];
        if (!action) return;
        event.preventDefault();
        action();
      }
      window.addEventListener("keydown", onKey);

      return () => {
        unsubscribe();
        window.removeEventListener("keydown", onKey);
        root.remove();
      };
    },
  },
};
