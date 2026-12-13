// The mic beside a line, and what went wrong with it. Offered only where the browser can turn
// speech into text; what is heard lands in the field and never sends.
import { cn } from "cn";
import { Mic } from "lucide-react";
import type { useDictation } from "@/lib/dictation";

type Dictation = ReturnType<typeof useDictation>;

/** Pressing a button beside a field keeps the field focused, and its keyboard open. */
export const keepFocus = (event: React.PointerEvent | React.MouseEvent) => event.preventDefault();

export function MicButton({
  dictation,
  onClick,
  disabled,
  className,
}: {
  dictation: Dictation;
  onClick: () => void;
  disabled?: boolean;
  className: string;
}) {
  const { supported, listening } = dictation;
  if (!supported) return null;
  return (
    <button
      type="button"
      onPointerDown={keepFocus}
      onMouseDown={keepFocus}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={listening}
      aria-label="Dictate"
      title={listening ? "Stop dictation" : "Dictate"}
      className={cn(
        "flex shrink-0 items-center justify-center disabled:cursor-progress [&_svg]:size-[18px]",
        listening ? "bg-key text-key-foreground" : "text-dim hover:text-foreground",
        className,
      )}
    >
      <Mic />
    </button>
  );
}

export function DictationProblem({ dictation }: { dictation: Dictation }) {
  const { problem } = dictation;
  return problem ? (
    <p role="status" className="px-1 text-[13px] text-danger">
      {problem}
    </p>
  ) : null;
}
