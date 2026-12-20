// Friends' views on an ask the person shared: each friend's name, their choice and their line.
// They are not answers; the person still gives that. They stand apart from the note, in the
// foreground colour beside an accent rule, under an accent label, so the eye finds them in a busy
// rail when the ask comes back. Where the person answers, a box beside them says whether they go to
// the agent with the answer, as views beside it.
import type { Ask, Opinion, OpinionChoice } from "@showby/protocol";
import { cn } from "cn";
import { UserRound } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { relative } from "@/lib/format";
import { pickWords } from "@/lib/keys";
import { toggleSendViews, useSendsViews } from "@/lib/send-views";

type Asked = Pick<Ask, "choices" | "files">;

/** "B, Redo", "A, Islands · C, Rivers" or "none of these": what a friend picked, in the words the choices use. */
export function pickedWords(ask: Asked, given: Pick<Opinion, "choice" | "picks">): string | null {
  if (given.picks) return pickWords(ask, given.picks);
  if (given.choice === undefined) return null;
  return given.choice === "none" ? "none of these" : pickWords(ask, [given.choice]);
}

/** "Aris" or "Aris, Sam": the friends who picked this choice, or null when none did. */
export function pickedBy(ask: Pick<Ask, "opinions">, choice: OpinionChoice): string | null {
  const picked = (each: Opinion) =>
    each.choice === choice || (typeof choice === "number" && !!each.picks?.includes(choice));
  const names = (ask.opinions ?? []).filter(picked).map((e) => e.label);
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
  passOn = false,
}: {
  ask: Asked & Pick<Ask, "id" | "opinions">;
  className?: string;
  /** False where the page heads the list itself. Headed, the views sit between two rules. */
  heading?: boolean;
  /** Where the person answers: the box that sends the views to the agent with the answer. */
  passOn?: boolean;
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
      <div className="border-l-2 border-key pl-3">
        {heading && (
          <div className="flex items-center gap-3">
            {/* The accent leans toward the ink, so it stays readable on a light theme. */}
            <h2 className="shrink-0 text-[11px] font-medium tracking-[0.07em] text-[color-mix(in_oklab,var(--accent)_80%,var(--foreground))] uppercase">
              {opinions.length === 1 ? "A friend's view" : "Friends' views"}
            </h2>
            {passOn && <SendViews id={ask.id} />}
          </div>
        )}
        <ul className={cn("flex flex-col gap-2", heading && "mt-1.5")}>
          {opinions.map((opinion) => (
            <li key={opinion.share} className="break-words">
              <span className="font-medium">{opinion.label}</span>
              {(opinion.choice !== undefined || opinion.picks) && (
                <> picked {pickedWords(ask, opinion)}</>
              )}
              <span className="text-xs text-dim"> · {relative(opinion.at)}</span>
              {opinion.text && <span className="mt-0.5 block">“{opinion.text}”</span>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** Ticked, the views go to the agent with the answer, marked as friends'. It takes no height of its
 * own, so the answers below never move when it shows. */
function SendViews({ id }: { id: number }) {
  const checked = useSendsViews(id);
  return (
    <label className="-my-1 ml-auto flex min-w-0 cursor-pointer items-center gap-1.5 text-xs text-dim hover:text-foreground">
      <Checkbox
        checked={checked}
        onCheckedChange={() => toggleSendViews(id)}
        className="size-3.5 rounded-[3px] border-dim data-checked:border-foreground data-checked:bg-foreground data-checked:text-background dark:data-checked:bg-foreground [&_svg]:size-3"
      />
      <span className="truncate">Send to the agent with my answer</span>
    </label>
  );
}
