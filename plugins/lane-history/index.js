// Beside the ask, the same lane's recent asks and how each one ended, so the
// person can see what this agent asked before and what they told it. A lane is
// a lane within its project, so both are matched.

const SHOW = 8;

const STYLE = `
.sby-history { font: inherit; font-size: 0.875rem; color: var(--foreground); }
.sby-history h2 { font-size: 0.75rem; font-weight: 500; text-transform: uppercase; letter-spacing: 0.04em;
  color: var(--muted-foreground); margin: 0 0 0.5rem; }
.sby-history ol { list-style: none; margin: 0; padding: 0; }
.sby-history li { display: grid; grid-template-columns: auto 1fr auto; gap: 0.75rem; align-items: baseline;
  padding: 0.3rem 0; border-top: 1px solid var(--border); }
.sby-history .id, .sby-history .state { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.8em;
  color: var(--muted-foreground); }
.sby-history .question { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sby-history .answer { display: block; color: var(--muted-foreground); font-size: 0.9em; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.sby-history .empty { color: var(--muted-foreground); margin: 0; }
`;

/**
 * How an ask ended, in a few words.
 * @param {import("@showby/plugin").Ask} ask
 * @returns {string}
 */
export function outcome(ask) {
  if (ask.state === "returned") return `Returned: ${ask.returnReason ?? "no reason given"}`;
  if (ask.state === "superseded") return `Replaced by #${ask.replacedBy ?? "?"}`;
  if (ask.state !== "answered" || !ask.verdict) return "";
  const answer = ask.verdict.answer;
  const text = "text" in answer && answer.text ? answer.text : "";
  switch (answer.kind) {
    case "choice": {
      const label = ask.choices[answer.choice]?.label ?? `choice ${answer.choice + 1}`;
      return text ? `${label}: ${text}` : label;
    }
    case "picks": {
      const labels = answer.picks.map((pick) => ask.choices[pick]?.label ?? `choice ${pick + 1}`);
      return text ? `${labels.join(", ")}: ${text}` : labels.join(", ");
    }
    case "none":
      return text ? `None of these: ${text}` : "None of these";
    case "text":
      return text;
    case "custom":
      return text || `${answer.control}: ${JSON.stringify(answer.value)}`;
    default:
      return "";
  }
}

/**
 * True when an event is about the same lane, within the same project, as the ask.
 * @param {{ project?: string, lane?: string }} event
 * @param {{ project: string, lane: string }} ask
 */
export function sameLane(event, ask) {
  return event.project === ask.project && event.lane === ask.lane;
}

/**
 * The asks (not fyis) the same lane sent before this one, newest first.
 * @param {Pick<import("@showby/plugin").PanelContext["client"], "listAsks">} client
 * @param {import("@showby/plugin").Ask} ask
 */
export async function earlierAsks(client, ask) {
  const { asks } = await client.listAsks({
    project: ask.project,
    lane: ask.lane,
    kind: "ask",
    before: ask.id,
    limit: SHOW,
  });
  return asks;
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** @type {import("@showby/plugin").PluginModule} */
export default {
  panels: {
    history(element, context) {
      const { ask, client } = context;
      if (!ask) return;

      const root = el("div", "sby-history");
      const style = el("style", "", STYLE);
      const title = el("h2", "", `Earlier in ${ask.project}/${ask.lane}`);
      const list = el("ol");
      root.append(style, title, list);
      element.append(root);

      const say = (/** @type {string} */ text) =>
        root.replaceChildren(style, title, el("p", "empty", text));
      let alive = true;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;

      const load = async () => {
        try {
          const earlier = await earlierAsks(client, ask);
          if (!alive) return;
          if (earlier.length === 0) return say("No earlier asks in this lane.");
          root.replaceChildren(style, title, list);
          list.replaceChildren(
            ...earlier.map((a) => {
              const item = el("li");
              const body = el("span");
              body.style.minWidth = "0";
              const question = el("span", "question", a.question);
              question.style.display = "block";
              question.title = a.question;
              body.append(question);
              const said = outcome(a);
              if (said) {
                const answer = el("span", "answer", said);
                answer.title = said;
                body.append(answer);
              }
              item.append(el("span", "id", `#${a.id}`), body, el("span", "state", a.state));
              return item;
            }),
          );
        } catch {
          if (alive) say("The lane's history could not be loaded.");
        }
      };

      void load();
      const stop = context.onEvent((event) => {
        if (!sameLane(event, ask)) return;
        clearTimeout(timer);
        timer = setTimeout(() => void load(), 250);
      });

      return () => {
        alive = false;
        clearTimeout(timer);
        stop();
        root.remove();
      };
    },
  },
};
