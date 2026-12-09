// Waiting words show after 300 ms, so a quick load never flashes them. No spinner: nothing
// loops while a take may be on screen.
import { cn } from "cn";
import { describe } from "@/lib/data";
import { useDelayed } from "@/lib/use-motion";

export function Waiting({
  children,
  className,
  as: Tag = "p",
}: {
  children: React.ReactNode;
  className?: string;
  as?: "p" | "li" | "span";
}) {
  const shown = useDelayed(true);
  if (!shown) return null;
  return <Tag className={cn("wait-in", className)}>{children}</Tag>;
}

export function Failed({ error }: { error: unknown }) {
  const { message, hint } = describe(error);
  return (
    <div className="p-6">
      <p>{message}</p>
      {hint && <p className="text-dim">{hint}</p>}
    </div>
  );
}
