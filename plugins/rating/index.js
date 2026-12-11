// Answer an ask with a score from 1 to 5. Shift+1 to Shift+5 or a click sends
// it at once as a custom verdict: { "score": 4, "of": 5 }.

const OF = 5;

const STYLE = `
.sby-rating { display: inline-flex; align-items: center; gap: 0.25rem; font: inherit; color: var(--foreground); }
.sby-rating > span { color: var(--muted-foreground); margin-right: 0.25rem; }
.sby-rating button { display: inline-flex; align-items: center; gap: 0.35rem; font: inherit; cursor: pointer;
  color: var(--foreground); background: transparent; border: 1px solid var(--border); border-radius: 4px; padding: 0.15rem 0.5rem; }
.sby-rating button:hover:not(:disabled) { background: var(--muted); }
.sby-rating button:focus-visible { outline: 2px solid var(--ring, var(--primary)); outline-offset: 1px; }
.sby-rating button:disabled { cursor: default; opacity: 0.5; }
.sby-rating button[aria-pressed="true"] { opacity: 1; border-color: var(--primary); }
.sby-rating kbd { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.8em; color: var(--primary); }
.sby-rating output { color: var(--muted-foreground); font-size: 0.85em; margin-left: 0.25rem; }
`;

/**
 * True when a key press belongs to something the person is typing into.
 * @param {KeyboardEvent} event
 */
function typing(event) {
  const target = /** @type {HTMLElement | null} */ (event.target);
  return !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

/**
 * The score a press of Shift and a digit key gives, or null. On layouts such
 * as AZERTY a digit itself needs Shift, so when the key already gives a digit
 * the person typed a number (the page shows that file) and it is no score.
 * @param {Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">} event
 * @returns {number | null}
 */
export function shiftScore(event) {
  if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return null;
  if (/^\d$/.test(event.key)) return null;
  const match = /^Digit([1-5])$/.exec(event.code);
  return match ? Number(match[1]) : null;
}

/** @type {import("@showby/plugin").PluginModule} */
export default {
  controls: {
    score(element, context) {
      const root = document.createElement("div");
      root.className = "sby-rating";
      root.setAttribute("role", "group");
      root.setAttribute("aria-label", "Score from 1 to 5");
      const style = document.createElement("style");
      style.textContent = STYLE;
      const label = document.createElement("span");
      label.textContent = "Score";
      const status = document.createElement("output");
      root.append(style, label);

      /** @type {HTMLButtonElement[]} */
      const buttons = [];
      let sending = false;

      /** @param {number} score */
      async function give(score) {
        if (sending) return;
        sending = true;
        for (const button of buttons) {
          button.disabled = true;
          button.setAttribute("aria-pressed", String(button.dataset.score === String(score)));
        }
        status.textContent = "Sending…";
        try {
          await context.answer({ score, of: OF }, `Scored ${score} of ${OF}`);
          status.textContent = "Sent";
        } catch (error) {
          sending = false;
          for (const button of buttons) {
            button.disabled = false;
            button.setAttribute("aria-pressed", "false");
          }
          status.textContent = error instanceof Error ? error.message : "Not sent. Try again.";
        }
      }

      for (let score = 1; score <= OF; score++) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.score = String(score);
        button.title = `Score ${score} of ${OF}`;
        const key = document.createElement("kbd");
        key.textContent = `⇧${score}`;
        button.append(String(score), key);
        button.addEventListener("click", () => void give(score));
        buttons.push(button);
        root.append(button);
      }
      root.append(status);
      element.append(root);

      /** @param {KeyboardEvent} event */
      function onKey(event) {
        if (event.defaultPrevented || typing(event)) return;
        const score = shiftScore(event);
        if (score === null) return;
        event.preventDefault();
        void give(score);
      }
      window.addEventListener("keydown", onKey);

      return () => {
        window.removeEventListener("keydown", onKey);
        root.remove();
      };
    },
  },
};
