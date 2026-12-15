import { linkParts } from "@/lib/links";

/** Text whose web addresses open in a new tab. Everything else stays plain words. */
export function Linked({ text }: { text: string }) {
  return linkParts(text).map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      <WebLink key={index} href={part.href}>
        {part.text}
      </WebLink>
    ),
  );
}

/** A link out of the page, in a new tab. */
export function WebLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      // A link inside a tappable row opens itself, not the row.
      onClick={(event) => event.stopPropagation()}
      className="relative underline decoration-current/40 underline-offset-[3px] [overflow-wrap:anywhere] hover:decoration-current"
    >
      {children}
    </a>
  );
}
