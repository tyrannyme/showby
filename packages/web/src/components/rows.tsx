// Settings: the desk's sections, and the deck's grouped rows with large targets.
import { cn } from "cn";
import { ChevronRight } from "lucide-react";
import { Link } from "wouter";
import { describe } from "@/lib/data";

export function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="px-4 pt-4 pb-1 text-xs font-semibold tracking-[0.08em] text-dim uppercase">
        {title}
      </h2>
      <div className="border-y border-line bg-surface [&>*:last-child]:border-b-0">{children}</div>
    </section>
  );
}

/** One row of the deck's settings: a name, a hint, and a value, a switch or a way in. */
export function Row({
  name,
  hint,
  value,
  href,
  control,
  onClick,
  danger,
}: {
  name: string;
  hint?: string;
  value?: React.ReactNode;
  href?: string;
  control?: React.ReactNode;
  onClick?: () => void;
  danger?: boolean;
}) {
  const body = (
    <>
      <span className={cn("min-w-0 flex-1 text-base leading-tight", danger && "text-danger")}>
        {name}
        {hint && (
          <>
            <br />
            <span className="text-[13px] text-dim">{hint}</span>
          </>
        )}
      </span>
      {value !== undefined && <span className="shrink-0 font-mono text-[15px]">{value}</span>}
      {control}
      {href && <ChevronRight className="size-[18px] shrink-0 text-dim" />}
    </>
  );
  const row = cn(
    "flex w-full items-center gap-3 border-b border-line px-4 text-left",
    hint ? "min-h-[60px] py-2" : "min-h-[52px]",
  );
  if (href)
    return (
      <Link href={href} className={row}>
        {body}
      </Link>
    );
  if (onClick)
    return (
      <button type="button" onClick={onClick} className={row}>
        {body}
      </button>
    );
  // A row holding a switch is a label, so the whole row toggles it.
  return <label className={row}>{body}</label>;
}

/** A part of the desk's settings: a title, a line about it, and what it holds. */
export function Section({
  title,
  note,
  id,
  children,
}: {
  title: string;
  note?: string;
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      className="flex scroll-mt-4 flex-col gap-3 border-t border-line pt-5 first:border-t-0 first:pt-0"
    >
      <div>
        <h2 className="text-base font-medium">{title}</h2>
        {note && <p className="text-xs text-dim">{note}</p>}
      </div>
      {children}
    </section>
  );
}

/** What went wrong, in plain words, and what to do about it. */
export function Problem({
  error,
  className = "error-in text-xs",
  alert,
}: {
  error: unknown;
  className?: string;
  alert?: boolean;
}) {
  if (!error) return null;
  const { message, hint } = describe(error);
  return (
    <p role={alert ? "alert" : undefined} className={cn("text-danger", className)}>
      {message} {hint}
    </p>
  );
}
