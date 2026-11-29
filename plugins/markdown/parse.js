// A small Markdown reader that produces a tree of plain data. It never makes
// HTML: raw HTML in the source stays text, and the viewer builds DOM nodes
// from this tree with textContent, so nothing in a file can run.

/**
 * @typedef {{ type: "text", text: string }
 *   | { type: "code", text: string }
 *   | { type: "br" }
 *   | { type: "strong" | "em" | "del", children: Inline[] }
 *   | { type: "link", href: string | null, children: Inline[] }} Inline
 *
 * @typedef {{ type: "heading", level: number, children: Inline[] }
 *   | { type: "paragraph", children: Inline[] }
 *   | { type: "code", lang: string, text: string }
 *   | { type: "quote", children: Block[] }
 *   | { type: "list", ordered: boolean, start: number, items: Block[][] }
 *   | { type: "table", align: ("left" | "center" | "right" | null)[], head: Inline[][], rows: Inline[][][] }
 *   | { type: "rule" }} Block
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+|$)/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/**
 * @param {string} source
 * @returns {Block[]}
 */
export function parse(source) {
  return blocks(source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"));
}

/**
 * @param {string[]} lines
 * @returns {Block[]}
 */
function blocks(lines) {
  /** @type {Block[]} */
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = /** @type {string} */ (lines[i]);
    if (line.trim() === "") {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = /** @type {string} */ (fence[1]);
      const end = lines.findIndex((l, n) => n > i && l.trimStart().startsWith(marker));
      const close = end === -1 ? lines.length : end;
      const body = lines.slice(i + 1, close);
      i = close + 1;
      out.push({ type: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }

    if (/^ {4}/.test(line)) {
      const body = [];
      while (i < lines.length && (/^ {4}/.test(lines[i] ?? "") || lines[i]?.trim() === "")) {
        body.push((lines[i++] ?? "").slice(4));
      }
      while (body.length && body[body.length - 1]?.trim() === "") body.pop();
      out.push({ type: "code", lang: "", text: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      out.push({
        type: "heading",
        level: /** @type {string} */ (heading[1]).length,
        children: inline(heading[2] ?? ""),
      });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      out.push({ type: "rule" });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && lines[i]?.trim() !== "") {
        body.push((lines[i] ?? "").replace(QUOTE, ""));
        i++;
      }
      out.push({ type: "quote", children: blocks(body) });
      continue;
    }

    const item = ITEM.exec(line);
    if (item) {
      const [list, next] = readList(lines, i);
      out.push(list);
      i = next;
      continue;
    }

    if (
      line.includes("|") &&
      TABLE_DIVIDER.test(lines[i + 1] ?? "") &&
      /-/.test(lines[i + 1] ?? "")
    ) {
      const head = cells(line);
      const align = cells(lines[i + 1] ?? "").map((c) =>
        c.startsWith(":") && c.endsWith(":")
          ? "center"
          : c.endsWith(":")
            ? "right"
            : c.startsWith(":")
              ? "left"
              : null,
      );
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i]?.includes("|") && lines[i]?.trim() !== "") {
        rows.push(cells(lines[i++] ?? "").map(inline));
      }
      out.push({ type: "table", align, head: head.map(inline), rows });
      continue;
    }

    const body = [];
    while (i < lines.length && lines[i]?.trim() !== "" && !startsBlock(lines[i] ?? "")) {
      body.push(lines[i++]);
    }
    if (body.length === 0) body.push(lines[i++]);
    out.push({ type: "paragraph", children: inline(body.join("\n").trim()) });
  }
  return out;
}

/** @param {string} line */
function startsBlock(line) {
  return (
    FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line)
  );
}

/**
 * Reads a run of list items starting at `start`.
 * @param {string[]} lines
 * @param {number} start
 * @returns {[Block, number]}
 */
function readList(lines, start) {
  const first = /** @type {RegExpExecArray} */ (ITEM.exec(lines[start] ?? ""));
  const ordered = /\d/.test(first[2] ?? "");
  /** @type {Block[][]} */
  const items = [];
  let i = start;
  while (i < lines.length) {
    const match = ITEM.exec(lines[i] ?? "");
    if (!match || /\d/.test(match[2] ?? "") !== ordered) break;
    const indent = match[0].length;
    const body = [(lines[i] ?? "").slice(indent)];
    i++;
    while (i < lines.length) {
      const line = lines[i] ?? "";
      if (line.trim() === "") {
        // A blank line ends the item unless indented content follows.
        if (/^ {2,}\S/.test(lines[i + 1] ?? "")) {
          body.push("");
          i++;
          continue;
        }
        break;
      }
      if (/^ {2,}/.test(line)) {
        body.push(line.replace(/^ {1,4}/, ""));
        i++;
        continue;
      }
      if (ITEM.test(line) || startsBlock(line)) break;
      body.push(line); // lazy continuation of the item's paragraph
      i++;
    }
    items.push(blocks(body));
    while (i < lines.length && lines[i]?.trim() === "" && ITEM.test(lines[i + 1] ?? "")) i++;
  }
  const start1 = ordered ? Number.parseInt(first[2] ?? "1", 10) : 1;
  return [{ type: "list", ordered, start: start1, items }, i];
}

/** @param {string} line */
function cells(line) {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

/**
 * Only links that leave the page for a known kind of place are kept.
 * @param {string} href
 * @returns {string | null}
 */
export function safeHref(href) {
  const trimmed = href.trim();
  return /^(https?:|mailto:)/i.test(trimmed) ? trimmed : null;
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;

/**
 * @param {string} text
 * @returns {Inline[]}
 */
export function inline(text) {
  /** @type {Inline[]} */
  const out = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push({ type: "text", text: plain });
    plain = "";
  };
  let i = 0;
  while (i < text.length) {
    const c = /** @type {string} */ (text[i]);
    const rest = text.slice(i);

    if (c === "\\" && text[i + 1] === "\n") {
      flush();
      out.push({ type: "br" });
      i += 2;
      continue;
    }
    if (c === "\\" && PUNCTUATION.test(text[i + 1] ?? "")) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (c === "\n") {
      if (plain.endsWith("  ")) {
        plain = plain.replace(/ +$/, "");
        flush();
        out.push({ type: "br" });
      } else {
        plain += "\n";
      }
      i++;
      continue;
    }

    if (c === "`") {
      const run = /^`+/.exec(rest)?.[0] ?? "`";
      const end = text.indexOf(run, i + run.length);
      if (end !== -1) {
        flush();
        const code = text.slice(i + run.length, end).replace(/\n/g, " ");
        out.push({
          type: "code",
          text: code.length > 2 && /^ .* $/.test(code) ? code.slice(1, -1) : code,
        });
        i = end + run.length;
        continue;
      }
      plain += run;
      i += run.length;
      continue;
    }

    if (c === "<") {
      const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(rest);
      if (auto) {
        flush();
        const href = /** @type {string} */ (auto[1]);
        out.push({ type: "link", href: safeHref(href), children: [{ type: "text", text: href }] });
        i += auto[0].length;
        continue;
      }
    }

    if (c === "[" || (c === "!" && text[i + 1] === "[")) {
      const image = c === "!";
      const link = readLink(text, image ? i + 1 : i);
      if (link) {
        flush();
        const label = inline(link.label);
        out.push({
          type: "link",
          href: safeHref(link.href),
          // Pictures are shown as links, so a file cannot make the page fetch from elsewhere.
          children: image ? [{ type: "text", text: `Picture: ${link.label || link.href}` }] : label,
        });
        i = link.end;
        continue;
      }
    }

    const delimiter = /^(\*\*|__|~~|\*|_)/.exec(rest)?.[0];
    if (delimiter) {
      const before = text[i - 1] ?? " ";
      const after = text[i + delimiter.length] ?? " ";
      const intraword = delimiter.startsWith("_") && /[\p{L}\p{N}]/u.test(before);
      if (!intraword && !/\s/.test(after)) {
        const end = closing(text, delimiter, i + delimiter.length);
        if (end !== -1) {
          flush();
          const type = delimiter === "~~" ? "del" : delimiter.length === 2 ? "strong" : "em";
          out.push({ type, children: inline(text.slice(i + delimiter.length, end)) });
          i = end + delimiter.length;
          continue;
        }
      }
      plain += delimiter;
      i += delimiter.length;
      continue;
    }

    plain += c;
    i++;
  }
  flush();
  return out;
}

/**
 * Finds the end of an emphasis run that starts after `from`.
 * @param {string} text
 * @param {string} delimiter
 * @param {number} from
 */
function closing(text, delimiter, from) {
  let i = from;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    if (text.startsWith(delimiter, i) && i > from && !/\s/.test(text[i - 1] ?? "")) {
      const next = text[i + delimiter.length] ?? "";
      // "**" closing must not be a "*" closing followed by another "*".
      if (delimiter.length === 1 && next === delimiter) {
        i += 2;
        continue;
      }
      if (delimiter.startsWith("_") && /[\p{L}\p{N}]/u.test(next)) {
        i++;
        continue;
      }
      return i;
    }
    i++;
  }
  return -1;
}

/**
 * Reads "[label](href "title")" at `start`.
 * @param {string} text
 * @param {number} start
 * @returns {{ label: string, href: string, end: number } | null}
 */
function readLink(text, start) {
  let depth = 0;
  let i = start;
  for (; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === "[") depth++;
    if (text[i] === "]" && --depth === 0) break;
  }
  if (i >= text.length || text[i + 1] !== "(") return null;
  const target =
    /^\(\s*(<[^>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+("[^"]*"|'[^']*'))?\s*\)/.exec(
      text.slice(i + 1),
    );
  if (!target) return null;
  const href = /** @type {string} */ (target[1]).replace(/^<|>$/g, "");
  return { label: text.slice(start + 1, i), href, end: i + 1 + target[0].length };
}
