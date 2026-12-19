// The box on a choice of an ask that takes several picks: empty until picked, then checked, in
// the look of the page's checkboxes. It is drawn inside the choice's own button, never a control.
// And the quiet button beside the picks that picks every choice, or unpicks them all.
import { cn } from "cn";
import { CheckIcon } from "lucide-react";
import { Key } from "@/components/key";

export function PickBox({ picked, className }: { picked: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-[18px] shrink-0 items-center justify-center rounded-[4px] border",
        picked ? "border-foreground bg-foreground text-background" : "border-dim",
        className,
      )}
    >
      {picked && <CheckIcon className="size-3.5" strokeWidth={3} />}
    </span>
  );
}

/** "Pick all" while any choice is unpicked, "Unpick all" once every one is picked. Text, not a
 * box: it sits beside the button that sends, at least 44 px tall to tap. */
export function PickAll({
  all,
  onClick,
  k,
  disabled,
  onMouseDown,
  className,
}: {
  /** Every choice is picked. */
  all: boolean;
  onClick: () => void;
  /** Its key, on the desk. */
  k?: string;
  disabled?: boolean;
  onMouseDown?: (event: React.MouseEvent) => void;
  className?: string;
}) {
  const words = all ? "Unpick all" : "Pick all";
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseDown={onMouseDown}
      disabled={disabled}
      title={k ? `${words} (${k})` : undefined}
      className={cn(
        "flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-2.5 text-[13px] whitespace-nowrap text-dim hover:text-foreground disabled:cursor-progress",
        className,
      )}
    >
      {k && <Key className="h-6 min-w-6 text-xs">{k}</Key>}
      {/* As wide as its longer words, so the button that sends never shifts when they change. */}
      <span className="grid justify-items-start">
        <span aria-hidden className="invisible col-start-1 row-start-1">
          Unpick all
        </span>
        <span className="col-start-1 row-start-1">{words}</span>
      </span>
    </button>
  );
}
