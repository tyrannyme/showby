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
/** Quotes, lists, links and emphasis nested deeper than this stay text, so a crafted file cannot cost its length times its depth. */
const DEEPEST = 32;

/**
 * @param {string} source
 * @returns {Block[]}
 */
export function parse(source) {
  return blocks(source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"));
}

/**
 * @param {string[]} lines
 * @param {number} [depth] how deep inside quotes and lists these lines are
 * @returns {Block[]}
 */
function blocks(lines, depth = 0) {
  /** @type {Block[]} */
  const out = [];
  if (depth > DEEPEST) {
    const text = lines.join("\n").trim();
    if (text) out.push({ type: "paragraph", children: inline(text) });
    return out;
  }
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
      out.push({ type: "quote", children: blocks(body, depth + 1) });
      continue;
    }

    const item = ITEM.exec(line);
    if (item) {
      const [list, next] = readList(lines, i, depth);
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
 * @param {number} depth
 * @returns {[Block, number]}
 */
function readList(lines, start, depth) {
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
    items.push(blocks(body, depth + 1));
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
const AUTOLINK = /<((?:https?:\/\/|mailto:)[^\s<>]+)>/iy;
// A bare address stops before punctuation that ends the sentence around it.
const BARE = /https?:\/\/[^\s<>"'()[\]]*[^\s<>"'()[\].,;:!?*]/iy;
const TARGET = /\(\s*(<[^>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+("[^"]*"|'[^']*'))?\s*\)/y;

/**
 * Reads one paragraph's text. Every search ahead (for the end of emphasis, a
 * link's `]` or a code span's closing backticks) is answered from what earlier
 * searches found, so the cost grows with the text's length, not its square.
 * @param {string} text
 * @param {number} [depth] how deep inside links and emphasis this text is
 * @returns {Inline[]}
 */
export function inline(text, depth = 0) {
  if (depth > DEEPEST) return text ? [{ type: "text", text }] : [];
  const ahead = lookahead(text);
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
      let after = i + 1;
      while (text[after] === "`") after++;
      const end = ahead.ticks(after, after - i);
      if (end !== -1) {
        flush();
        const code = text.slice(after, end).replace(/\n/g, " ");
        out.push({
          type: "code",
          text: code.length > 2 && /^ .* $/.test(code) ? code.slice(1, -1) : code,
        });
        i = end + after - i;
        continue;
      }
      plain += text.slice(i, after);
      i = after;
      continue;
    }

    if (c === "<") {
      AUTOLINK.lastIndex = i;
      const auto = AUTOLINK.exec(text);
      if (auto) {
        flush();
        const href = /** @type {string} */ (auto[1]);
        out.push({ type: "link", href: safeHref(href), children: [{ type: "text", text: href }] });
        i += auto[0].length;
        continue;
      }
    }

    if ((c === "h" || c === "H") && !/[\p{L}\p{N}]/u.test(text[i - 1] ?? "")) {
      BARE.lastIndex = i;
      const href = BARE.exec(text)?.[0];
      if (href) {
        flush();
        out.push({ type: "link", href, children: [{ type: "text", text: href }] });
        i += href.length;
        continue;
      }
    }

    if (c === "[" || (c === "!" && text[i + 1] === "[")) {
      const image = c === "!";
      const link = readLink(text, image ? i + 1 : i, ahead);
      if (link) {
        flush();
        out.push({
          type: "link",
          href: safeHref(link.href),
          // Pictures are shown as links, so a file cannot make the page fetch from elsewhere.
          children: image
            ? [{ type: "text", text: `Picture: ${link.label || link.href}` }]
            : inline(link.label, depth + 1),
        });
        i = link.end;
        continue;
      }
    }

    const delimiter =
      c === "*" || c === "_" || (c === "~" && text[i + 1] === "~")
        ? text[i + 1] === c
          ? c + c
          : c
        : "";
    if (delimiter) {
      const before = text[i - 1] ?? " ";
      const after = text[i + delimiter.length] ?? " ";
      const intraword = delimiter.startsWith("_") && /[\p{L}\p{N}]/u.test(before);
      if (!intraword && !/\s/.test(after)) {
        const end = ahead.closing(delimiter, i + delimiter.length);
        if (end !== -1) {
          flush();
          const type = delimiter === "~~" ? "del" : delimiter.length === 2 ? "strong" : "em";
          out.push({ type, children: inline(text.slice(i + delimiter.length, end), depth + 1) });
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
 * The searches ahead in one text, each built the first time it is needed.
 * @param {string} text
 */
function lookahead(text) {
  /** @type {Map<string, Int32Array>} */
  const ends = new Map();
  /** @type {Int32Array | undefined} */
  let pairs;
  /** @type {{ starts: number[], lengths: number[], longer: number[] } | undefined} */
  let runs;
  return {
    /**
     * Where the emphasis opened by `delimiter` just before `from` closes, or -1.
     * @param {string} delimiter
     * @param {number} from
     */
    closing(delimiter, from) {
      let found = ends.get(delimiter);
      if (!found) ends.set(delimiter, (found = new Int32Array(text.length + 1)));
      return closing(text, delimiter, from, found);
    },
    /**
     * The `]` that closes the `[` at `start`, or -1.
     * @param {number} start
     */
    bracket(start) {
      pairs ??= brackets(text);
      return /** @type {number} */ (pairs[start]);
    },
    /**
     * Where the first run of at least `length` backticks at or after `from`
     * starts, or -1. `from` is never inside a run.
     * @param {number} from
     * @param {number} length
     */
    ticks(from, length) {
      runs ??= backtickRuns(text);
      const { starts, lengths, longer } = runs;
      let low = 0;
      let high = starts.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (/** @type {number} */ (starts[mid]) < from) low = mid + 1;
        else high = mid;
      }
      // Runs between a run and the next longer one are no longer, so skip them.
      let run = low;
      while (run < starts.length && /** @type {number} */ (lengths[run]) < length) {
        run = /** @type {number} */ (longer[run]);
      }
      return run < starts.length ? /** @type {number} */ (starts[run]) : -1;
    },
  };
}

/**
 * Finds the end of an emphasis run that starts after `from`. A search walks
 * the same way from any position it passes, whatever its start, so `found`
 * keeps where each passed position's search ended (plus 2; 0 is not yet
 * known), and a later search stops at the first position already passed.
 * @param {string} text
 * @param {string} delimiter
 * @param {number} from
 * @param {Int32Array} found
 */
function closing(text, delimiter, from, found) {
  /** @type {number[]} */
  const passed = [];
  let end = -1;
  let i = from;
  while (i < text.length) {
    if (i > from) {
      const known = /** @type {number} */ (found[i]);
      if (known) {
        end = known - 2;
        break;
      }
      passed.push(i);
    }
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      const tick = text.indexOf("`", i + 1);
      if (tick === -1) break;
      i = tick + 1;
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
      end = i;
      break;
    }
    i++;
  }
  for (const position of passed) found[position] = end + 2;
  return end;
}

/**
 * For each `[`, the index of the `]` that closes it, or -1. A backslash hides
 * the character after it.
 * @param {string} text
 */
function brackets(text) {
  const pairs = new Int32Array(text.length).fill(-1);
  /** @type {number[]} */
  const open = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "[") open.push(i);
    else if (c === "]" && open.length > 0) pairs[/** @type {number} */ (open.pop())] = i;
  }
  return pairs;
}

/**
 * Every run of backticks, with, for each, the index of the next longer run.
 * @param {string} text
 */
function backtickRuns(text) {
  /** @type {number[]} */
  const starts = [];
  /** @type {number[]} */
  const lengths = [];
  for (let i = text.indexOf("`"); i !== -1;) {
    let end = i + 1;
    while (text[end] === "`") end++;
    starts.push(i);
    lengths.push(end - i);
    i = text.indexOf("`", end);
  }
  const longer = Array.from(starts, () => starts.length);
  /** @type {number[]} */
  const waiting = [];
  for (let run = 0; run < lengths.length; run++) {
    const length = /** @type {number} */ (lengths[run]);
    while (
      waiting.length > 0 &&
      /** @type {number} */ (lengths[/** @type {number} */ (waiting.at(-1))]) < length
    ) {
      longer[/** @type {number} */ (waiting.pop())] = run;
    }
    waiting.push(run);
  }
  return { starts, lengths, longer };
}

/**
 * Reads "[label](href "title")" at `start`.
 * @param {string} text
 * @param {number} start
 * @param {ReturnType<typeof lookahead>} ahead
 * @returns {{ label: string, href: string, end: number } | null}
 */
function readLink(text, start, ahead) {
  const close = ahead.bracket(start);
  if (close === -1 || text[close + 1] !== "(") return null;
  TARGET.lastIndex = close + 1;
  const target = TARGET.exec(text);
  if (!target) return null;
  const href = /** @type {string} */ (target[1]).replace(/^<|>$/g, "");
  return { label: text.slice(start + 1, close), href, end: close + 1 + target[0].length };
}
