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

/** @type {import("@showby/plugin").PluginModule} */
export default {
  panels: {
    history(element, context) {
      const { ask, client } = context;
      if (!ask) return;

      const root = document.createElement("div");
      root.className = "sby-history";
      const style = document.createElement("style");
      style.textContent = STYLE;
      const title = document.createElement("h2");
      title.textContent = `Earlier in ${ask.project}/${ask.lane}`;
      const list = document.createElement("ol");
      root.append(style, title, list);
      element.append(root);

      let alive = true;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;

      async function load() {
        try {
          const { asks } = await client.listAsks({
            project: ask?.project,
            lane: ask?.lane,
            limit: SHOW + 1,
          });
          if (!alive) return;
          const earlier = asks.filter((a) => a.id !== ask?.id).slice(0, SHOW);
          if (earlier.length === 0) {
            const empty = document.createElement("p");
            empty.className = "empty";
            empty.textContent = "Nothing else from this lane yet.";
            list.replaceChildren();
            root.replaceChildren(style, title, empty);
            return;
          }
          root.replaceChildren(style, title, list);
          list.replaceChildren(
            ...earlier.map((a) => {
              const item = document.createElement("li");
              const id = document.createElement("span");
              id.className = "id";
              id.textContent = `#${a.id}`;
              const body = document.createElement("span");
              body.style.minWidth = "0";
              const question = document.createElement("span");
              question.className = "question";
              question.style.display = "block";
              question.textContent = a.question;
              question.title = a.question;
              body.append(question);
              const said = outcome(a);
              if (said) {
                const answer = document.createElement("span");
                answer.className = "answer";
                answer.textContent = said;
                answer.title = said;
                body.append(answer);
              }
              const state = document.createElement("span");
              state.className = "state";
              state.textContent = a.state;
              item.append(id, body, state);
              return item;
            }),
          );
        } catch {
          if (!alive) return;
          const note = document.createElement("p");
          note.className = "empty";
          note.textContent = "The lane's history could not be loaded.";
          root.replaceChildren(style, title, note);
        }
      }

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
