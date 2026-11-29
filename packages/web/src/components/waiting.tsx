// Words that say the page is waiting ("Reading the projects…"). They wait
// 300 ms before they show, so a quick load never flashes them, then fade in;
// what was waited for arrives at once. No spinner: nothing loops while a take
// may be on screen (docs/architecture.md, "Motion").
import { cn } from "cn";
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
