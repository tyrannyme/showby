// Shows Markdown files as formatted text. Raw HTML in a file stays text and
// pictures become links, so a file can neither run code nor reach elsewhere.
import { parse } from "./parse.js";

/** Files larger than this show their start, with a note. */
const LIMIT = 2 * 1024 * 1024;

const STYLE = `
.sby-md { box-sizing: border-box; height: 100%; overflow: auto; padding: 1.5rem 2rem;
  color: var(--foreground); background: var(--background); font: inherit; line-height: 1.6; }
.sby-md > article { max-width: 72ch; margin: 0 auto; }
.sby-md h1, .sby-md h2, .sby-md h3, .sby-md h4, .sby-md h5, .sby-md h6 { line-height: 1.25; margin: 1.5em 0 0.5em; font-weight: 600; }
.sby-md h1 { font-size: 1.75em; } .sby-md h2 { font-size: 1.4em; } .sby-md h3 { font-size: 1.15em; }
.sby-md h4, .sby-md h5, .sby-md h6 { font-size: 1em; }
.sby-md article > :first-child { margin-top: 0; }
.sby-md p, .sby-md ul, .sby-md ol, .sby-md blockquote, .sby-md pre, .sby-md table { margin: 0 0 1em; }
.sby-md ul, .sby-md ol { padding-left: 1.5em; }
.sby-md ul { list-style: disc; }
.sby-md ol { list-style: decimal; }
.sby-md li > p { margin: 0; }
.sby-md a { color: var(--primary); text-underline-offset: 2px; }
.sby-md code, .sby-md pre { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.9em; }
.sby-md code { background: var(--muted); padding: 0.1em 0.3em; border-radius: 3px; }
.sby-md pre { background: var(--muted); padding: 0.75em 1em; overflow: auto; border-radius: 4px; }
.sby-md pre code { background: none; padding: 0; }
.sby-md blockquote { border-left: 3px solid var(--border); padding-left: 1em; color: var(--muted-foreground); }
.sby-md hr { border: 0; border-top: 1px solid var(--border); margin: 1.5em 0; }
.sby-md table { border-collapse: collapse; }
.sby-md th, .sby-md td { border: 1px solid var(--border); padding: 0.3em 0.6em; }
.sby-md .sby-md-note { color: var(--muted-foreground); font-size: 0.85em; }
`;

/**
 * @typedef {import("./parse.js").Block} Block
 * @typedef {import("./parse.js").Inline} Inline
 */

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {(Node | string)[]} [children]
 * @returns {HTMLElementTagNameMap[K]}
 */
function h(tag, children = []) {
  const node = document.createElement(tag);
  for (const child of children) {
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

/** @param {string} text */
const note = (text) => Object.assign(h("p", [text]), { className: "sby-md-note" });

/**
 * @param {Inline[]} nodes
 * @returns {Node[]}
 */
function inlines(nodes) {
  return nodes.map((node) => {
    switch (node.type) {
      case "text":
        return document.createTextNode(node.text);
      case "code":
        return h("code", [node.text]);
      case "br":
        return h("br");
      case "strong":
      case "em":
      case "del":
        return h(node.type, inlines(node.children));
      case "link": {
        if (!node.href) return h("span", inlines(node.children));
        const a = h("a", inlines(node.children));
        a.href = node.href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        return a;
      }
    }
    return document.createTextNode("");
  });
}

/**
 * @param {Block[]} list
 * @returns {Node[]}
 */
function render(list) {
  return list.map((block) => {
    switch (block.type) {
      case "heading":
        return h(/** @type {"h1"} */ (`h${block.level}`), inlines(block.children));
      case "paragraph":
        return h("p", inlines(block.children));
      case "code": {
        const code = h("code", [block.text]);
        if (block.lang) code.dataset.lang = block.lang;
        return h("pre", [code]);
      }
      case "quote":
        return h("blockquote", render(block.children));
      case "rule":
        return h("hr");
      case "list": {
        const items = block.items.map((item) => h("li", render(item)));
        const node = block.ordered ? h("ol", items) : h("ul", items);
        if (node instanceof HTMLOListElement && block.start !== 1) node.start = block.start;
        return node;
      }
      case "table": {
        /** @param {Inline[][]} cells @param {"th" | "td"} tag */
        const row = (cells, tag) =>
          h(
            "tr",
            cells.map((content, i) => {
              const node = h(tag, inlines(content));
              const align = block.align[i];
              if (align) node.style.textAlign = align;
              return node;
            }),
          );
        const head = h("thead", [row(block.head, "th")]);
        const body = h(
          "tbody",
          block.rows.map((cells) => row(cells, "td")),
        );
        return h("table", [head, body]);
      }
    }
    return document.createTextNode("");
  });
}

/**
 * Reads at most `limit` bytes of a file asked for with a Range header, as text
 * cut after the last whole character, and says whether the file goes on. A
 * server may answer 206 with the range, 200 with the whole file (read only up
 * to the limit), or 416 when the file is empty.
 * @param {Response} response
 * @param {number} limit
 * @returns {Promise<{ text: string, cut: boolean }>}
 */
export async function readStart(response, limit) {
  if (response.status === 416) return { text: "", cut: false };
  if (!response.ok) throw new Error(`The file did not load (status ${response.status}).`);
  const bytes = new Uint8Array(limit);
  let length = 0;
  let cut = false;
  const reader = response.body?.getReader();
  for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
    const room = limit - length;
    bytes.set(read.value.subarray(0, room), length);
    length += Math.min(room, read.value.length);
    if (read.value.length > room) {
      cut = true;
      void reader?.cancel();
      break;
    }
  }
  const total = /\/(\d+)$/.exec(response.headers.get("Content-Range") ?? "")?.[1];
  if (total !== undefined && Number(total) > length) cut = true;
  // Streaming leaves out a character whose bytes run past the cut.
  return { text: new TextDecoder().decode(bytes.subarray(0, length), { stream: cut }), cut };
}

/** @type {import("@showby/plugin").PluginModule} */
export default {
  viewers: {
    doc(element, context) {
      const root = Object.assign(h("div"), { className: "sby-md" });
      const style = h("style", [STYLE]);
      const article = h("article", [note("Loading…")]);
      root.append(style, article);
      element.append(root);

      const stop = new AbortController();
      fetch(context.url, { signal: stop.signal, headers: { Range: `bytes=0-${LIMIT - 1}` } })
        .then(async (response) => {
          const { text, cut } = await readStart(response, LIMIT);
          article.replaceChildren(...render(parse(text)));
          if (cut) article.append(note("This file is long, so only its first 2 MB is shown."));
        })
        .catch((error) => {
          if (stop.signal.aborted) return;
          article.replaceChildren(note(error instanceof Error ? error.message : String(error)));
        });

      return () => {
        stop.abort();
        root.remove();
      };
    },
  },
};
