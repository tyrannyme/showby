/** A piece of plain text: words as they are, or a web link to open. */
export type TextPart = string | { text: string; href: string };

// A Markdown link, [words](https://…), or a bare http(s) address. A bare address stops before
// punctuation that ends the sentence around it, so "see https://a.b/c." links "https://a.b/c".
const LINK =
  /\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)|\bhttps?:\/\/[^\s<>"'()[\]]*[^\s<>"'()[\].,;:!?]/g;

/** Splits text into words and links. Only http and https addresses become links. */
export function linkParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let from = 0;
  for (const match of text.matchAll(LINK)) {
    const at = match.index;
    if (at > from) parts.push(text.slice(from, at));
    parts.push(
      match[1] !== undefined
        ? { text: match[1], href: match[2]! }
        : { text: match[0], href: match[0] },
    );
    from = at + match[0].length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}
