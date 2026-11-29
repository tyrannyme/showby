import { cn } from "cn";
import type { ComponentProps } from "react";

/**
 * A key drawn as a key. `next` marks what the keyboard does next, in the accent.
 * A touch screen hides key caps: they mean nothing to a thumb.
 */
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

/** A key followed by what it does, small. */
export function Hint({
  k,
  children,
  className,
}: {
  k: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs text-dim pointer-coarse:hidden",
        className,
      )}
    >
      <Key>{k}</Key>
      {children}
    </span>
  );
}
