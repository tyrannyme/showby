// Friends' views on an ask the person shared: each friend's name, their choice and their line.
// They are not answers; the person still gives that. They stand apart from the note, in the
// foreground colour, so the eye finds them when the ask comes back.
import type { Ask, Opinion, OpinionChoice } from "@showby/protocol";
import { cn } from "cn";
import { UserRound } from "lucide-react";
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

/** "Aris" or "Aris, Sam": the friends who picked this choice, or null when none did. */
export function pickedBy(ask: Pick<Ask, "opinions">, choice: OpinionChoice): string | null {
  const names = (ask.opinions ?? []).filter((each) => each.choice === choice).map((e) => e.label);
  return names.length > 0 ? names.join(", ") : null;
}

/** The friends who picked this choice, on the choice itself, where the person is about to answer:
 * the person icon that "Ask a friend" wears, then their names. */
export function PickedBy({
  ask,
  choice,
  className,
}: {
  ask: Pick<Ask, "opinions">;
  choice: OpinionChoice;
  className?: string;
}) {
  const names = pickedBy(ask, choice);
  if (!names) return null;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs text-foreground", className)}>
      <UserRound aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">
        {names}
        <span className="sr-only"> picked this</span>
      </span>
    </span>
  );
}

export function Opinions({
  ask,
  className,
  heading = true,
}: {
  ask: Asked & Pick<Ask, "opinions">;
  className?: string;
  /** False where the page heads the list itself. Headed, the views sit between two rules. */
  heading?: boolean;
}) {
  const opinions = ask.opinions ?? [];
  if (opinions.length === 0) return null;
  return (
    <section
      className={cn(
        "text-sm leading-snug text-foreground",
        heading && "border-y border-line py-2.5",
        className,
      )}
      aria-label="Friends' views"
    >
      {heading && (
        <h2 className="text-[11px] font-medium tracking-[0.07em] text-dim uppercase">
          {opinions.length === 1 ? "A friend's view" : "Friends' views"}
        </h2>
      )}
      <ul className={cn("flex flex-col gap-2", heading && "mt-1.5")}>
        {opinions.map((opinion) => (
          <li key={opinion.share} className="break-words">
            <span className="font-medium">{opinion.label}</span>
            {opinion.choice !== undefined && <> picked {pickedWords(ask, opinion.choice)}</>}
            {opinion.text && <span className="mt-0.5 block">“{opinion.text}”</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
