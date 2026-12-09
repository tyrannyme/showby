import { cn } from "cn";
import type { ComponentProps } from "react";

/** `next` marks what the keyboard does next, in the accent. */
export function Key({ className, next, ...props }: ComponentProps<"kbd"> & { next?: boolean }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 shrink-0 items-center pointer-coarse:hidden justify-center rounded-sm border border-b-2 px-1 font-sans text-xs leading-none select-none",
        next ? "border-key bg-key text-key-foreground" : "border-line bg-raised text-dim",
        className,
      )}
      {...props}
    />
  );
}
