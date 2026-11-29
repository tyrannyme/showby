// "Recent notifications" in Settings, for admin (N1, N2): what was sent, and
// why anything was not, so "why did I not get a notification?" has an answer.
// Read when opened, and again on a change to the settings or the queue while
// open (stale.ts); never polled.
import { Collapsible } from "@base-ui/react/collapsible";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { client } from "@/lib/client";
import { describe, keys, useSettings } from "@/lib/data";
import { logLine } from "@/lib/notify-log";
import { Waiting } from "./waiting";

const PAGE = 20;

export function RecentNotifications() {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className="flex flex-col gap-2">
      <Collapsible.Trigger className="-mx-1 flex items-center gap-1.5 self-start px-1 text-left text-sm hover:text-foreground">
        <ChevronRight className="fold-chevron size-4 shrink-0 text-dim" />
        Recent notifications
      </Collapsible.Trigger>
      <Collapsible.Panel className="fold">
        <LogList />
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

function LogList() {
  const [shown, setShown] = useState(PAGE);
  const gap = useSettings().data?.notify.minGapMinutes;
  const log = useQuery({
    queryKey: keys.pushLog,
    queryFn: async () => (await client.pushLog({ limit: 200 })).entries,
    staleTime: 0,
  });
  if (log.error) {
    const { message, hint } = describe(log.error);
    return (
      <p className="error-in text-xs text-danger">
        {message} {hint}
      </p>
    );
  }
  if (!log.data) return <Waiting className="text-xs text-dim">Reading the log…</Waiting>;
  if (log.data.length === 0) {
    return (
      <p className="text-xs text-dim">
        Nothing yet. Each notification shows here, and so does each one not sent, with the reason.
      </p>
    );
  }
  const now = Date.now();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-dim">Newest first: each notification sent, and why any was not.</p>
      <ul className="flex flex-col divide-y divide-line border-y border-line">
        {log.data.slice(0, shown).map((entry) => {
          const line = logLine(entry, now, gap);
          return (
            <li
              key={entry.id}
              className="flex flex-col gap-x-4 gap-y-0.5 py-2 sm:flex-row sm:items-baseline"
            >
              <time
                dateTime={entry.at}
                title={new Date(entry.at).toLocaleString()}
                className="shrink-0 font-mono text-xs text-dim tabular sm:w-28"
              >
                {line.when}
              </time>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className={cn(line.failed && "text-danger")}>{line.headline}</span>
                <span className="text-xs text-dim">{line.detail}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {log.data.length > shown && (
        <button
          type="button"
          className="self-start text-xs text-dim underline decoration-line underline-offset-2 hover:text-foreground hover:decoration-foreground"
          onClick={() => setShown((count) => count + PAGE)}
        >
          Show more ({log.data.length - shown} older)
        </button>
      )}
    </div>
  );
}
