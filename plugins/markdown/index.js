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
        /** @param {Inline[]} content @param {number} i @param {"th" | "td"} tag */
        const cell = (content, i, tag) => {
          const node = h(tag, inlines(content));
          const align = block.align[i];
          if (align) node.style.textAlign = align;
          return node;
        };
        const head = h("thead", [
          h(
            "tr",
            block.head.map((c, i) => cell(c, i, "th")),
          ),
        ]);
        const body = h(
          "tbody",
          block.rows.map((row) =>
            h(
              "tr",
              row.map((c, i) => cell(c, i, "td")),
            ),
          ),
        );
        return h("table", [head, body]);
      }
    }
    return document.createTextNode("");
  });
}

/** @type {import("@showby/plugin").PluginModule} */
export default {
  viewers: {
    doc(element, context) {
      const root = h("div");
      root.className = "sby-md";
      const style = h("style", [STYLE]);
      const article = h("article", [h("p", ["Loading…"])]);
      article.firstElementChild?.classList.add("sby-md-note");
      root.append(style, article);
      element.append(root);

      const stop = new AbortController();
      fetch(context.url, { signal: stop.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error(`The file did not load (status ${response.status}).`);
          let text = await response.text();
          const cut = text.length > LIMIT;
          if (cut) text = text.slice(0, LIMIT);
          article.replaceChildren(...render(parse(text)));
          if (cut) {
            const note = h("p", ["This file is long, so only its first 2 MB is shown."]);
            note.className = "sby-md-note";
            article.append(note);
          }
        })
        .catch((error) => {
          if (stop.signal.aborted) return;
          const note = h("p", [error instanceof Error ? error.message : String(error)]);
          note.className = "sby-md-note";
          article.replaceChildren(note);
        });

      return () => {
        stop.abort();
        root.remove();
      };
    },
  },
};
