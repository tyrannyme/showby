import { linkParts } from "@/lib/links";

/** Text whose web addresses open in a new tab. Everything else stays plain words. */
export function Linked({ text }: { text: string }) {
  return linkParts(text).map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      <a
        key={index}
        href={part.href}
        target="_blank"
        rel="noopener noreferrer"
        // A link inside a tappable row opens itself, not the row.
        onClick={(event) => event.stopPropagation()}
        className="relative underline decoration-current/40 underline-offset-[3px] [overflow-wrap:anywhere] hover:decoration-current"
      >
        {part.text}
      </a>
    ),
  );
}
