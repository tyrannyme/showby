// The box on a choice of an ask that takes several picks: empty until picked, then checked, in
// the look of the page's checkboxes. It is drawn inside the choice's own button, never a control.
import { cn } from "cn";
import { CheckIcon } from "lucide-react";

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
