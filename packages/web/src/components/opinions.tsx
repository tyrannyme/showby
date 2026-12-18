// Friends' views on an ask the person shared: each friend's name, their choice and their line.
// They are not answers; the person still gives that.
import type { Ask, Opinion } from "@showby/protocol";
import { cn } from "cn";
import { choiceKey, choiceName } from "@/lib/keys";

type Asked = Pick<Ask, "choices" | "files">;

/** "B, Redo" or "none of these": what a friend picked, in the words the choices use. */
export function pickedWords(ask: Asked, choice: Opinion["choice"]): string | null {
  if (choice === undefined) return null;
  if (choice === "none") return "none of these";
  const letter = choiceKey(choice);
  const name = choiceName(ask, choice);
  return name && name !== letter ? `${letter}, ${name}` : letter;
}

export function Opinions({
  ask,
  className,
  heading = true,
}: {
  ask: Asked & Pick<Ask, "opinions">;
  className?: string;
  /** False where the page heads the list itself. */
  heading?: boolean;
}) {
  const opinions = ask.opinions ?? [];
  if (opinions.length === 0) return null;
  return (
    <section className={cn("text-[13px] leading-snug", className)} aria-label="Friends' views">
      {heading && (
        <h2 className="text-xs text-dim">
          {opinions.length === 1 ? "A friend's view" : "Friends' views"}
        </h2>
      )}
      <ul className="mt-1 flex flex-col gap-1.5">
        {opinions.map((opinion) => (
          <li key={opinion.share} className="break-words">
            <span className="font-medium text-foreground">{opinion.label}</span>
            {opinion.choice !== undefined && (
              <span className="text-dim"> · {pickedWords(ask, opinion.choice)}</span>
            )}
            {opinion.text && <span className="block text-dim">“{opinion.text}”</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
