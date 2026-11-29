// Projects (J4, J5): every project with what waits in it, a pause or resume on
// each, and a focus, in reach from the queue. The desk opens them from the top
// bar; the deck lists them in the menu sheet.
import type { Me } from "@showby/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import { setDeck, useDeckState } from "@/components/deck";
import { Key } from "@/components/key";
import { useKeys } from "@/components/stage";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { client } from "@/lib/client";
import { can, changeProjects, describe, keys, useProjects } from "@/lib/data";
import { actionFor, KEYS } from "@/lib/keys";
import { focusLabel, focusLine, shapeProjects, type ProjectRow } from "@/lib/projects";

type Change = Parameters<typeof changeProjects>[0];

/** Pause, resume and focus, with the error in plain words when one fails. */
export function useProjectChange() {
  const change = useMutation({ mutationFn: (what: Change) => changeProjects(what) });
  return {
    run: (what: Change) => change.mutate(what),
    busy: change.isPending,
    problem: change.error ? describe(change.error) : null,
  };
}

/** The focus as the page knows it: from the queue, or from the projects list. */
export function useFocus(me: Pick<Me, "scopes">): string | null {
  const answer = can(me.scopes, "answer");
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue(), enabled: answer });
  const projects = useProjects(can(me.scopes, "watch") && !answer);
  if (answer) return queue.data?.focus ?? null;
  return projects.data?.find((project) => project.focused)?.name ?? null;
}

/** "Only game. 4 asks wait elsewhere.", the project in the mono face. */
export function FocusWords({ focus, paused }: { focus: string; paused: number }) {
  const line = focusLine({ focus, paused }) ?? "";
  return (
    <>
      Only <span className="font-mono text-foreground">{focus}</span>
      {line.slice(`Only ${focus}`.length)}
    </>
  );
}

/** What a row says beside its counts: paused, or kept out by the focus. */
function standing(row: ProjectRow): string {
  if (row.paused) return `paused · ${row.counts}`;
  if (row.outOfFocus) return `out of focus · ${row.counts}`;
  return row.counts;
}

/**
 * The projects as rows: the name in the mono face, what waits in it, and
 * pause or resume and focus. `deck` makes every row and button thumb-sized.
 */
export function ProjectList({
  answer,
  deck,
  onDone,
}: {
  /** The device may pause and focus. Without it the list only reads. */
  answer: boolean;
  deck?: boolean;
  onDone?: () => void;
}) {
  const projects = useProjects();
  const change = useProjectChange();
  const rows = shapeProjects(projects.data ?? []);
  const act = (what: Change) => {
    change.run(what);
    onDone?.();
  };
  const button = cn(
    "shrink-0 rounded-lg border border-line bg-raised text-foreground hover:border-dim disabled:opacity-50 aria-pressed:border-foreground",
    deck ? "min-h-11 min-w-[76px] px-3 text-sm" : "h-7 min-w-16 px-2 text-xs",
  );

  return (
    <div className="flex flex-col">
      {projects.isPending && (
        <p className={cn("text-dim", deck ? "px-5 py-3" : "px-3 py-2")}>Reading the projects…</p>
      )}
      {projects.isError && (
        <p className={cn("text-dim", deck ? "px-5 py-3" : "px-3 py-2")}>
          {describe(projects.error).message}
        </p>
      )}
      {projects.isSuccess && rows.length === 0 && (
        <p className={cn("text-dim", deck ? "px-5 py-3" : "px-3 py-2")}>
          No projects yet. One appears with its first ask.
        </p>
      )}
      <ul className="flex flex-col">
        {rows.map((row) => (
          <li
            key={row.name}
            className={cn(
              "flex items-center border-t border-line",
              deck ? "min-h-[60px] gap-2 py-1.5 pr-3 pl-5" : "min-h-11 gap-2 py-1.5 pr-2 pl-3",
            )}
          >
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  "block truncate font-mono",
                  deck ? "text-[15px]" : "text-sm",
                  row.paused || row.outOfFocus ? "text-dim" : "text-foreground",
                )}
              >
                {row.name}
              </span>
              <span className={cn("block truncate text-dim", deck ? "text-[13px]" : "text-xs")}>
                {standing(row)}
              </span>
            </span>
            {answer && (
              <>
                <button
                  type="button"
                  disabled={change.busy}
                  aria-label={`${row.paused ? "Resume" : "Pause"} ${row.name}`}
                  onClick={() => act(row.paused ? { resume: row.name } : { pause: row.name })}
                  className={button}
                >
                  {row.paused ? "Resume" : "Pause"}
                </button>
                <button
                  type="button"
                  disabled={change.busy}
                  aria-pressed={row.focused}
                  aria-label={row.focused ? "Show all projects" : `Focus on ${row.name}`}
                  onClick={() => act({ focus: row.focused ? null : row.name })}
                  className={button}
                >
                  {row.focused ? "Show all" : "Focus"}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {change.problem && (
        <p className={cn("text-danger", deck ? "px-5 py-2 text-sm" : "px-3 py-2 text-xs")}>
          {change.problem.message} {change.problem.hint}
        </p>
      )}
    </div>
  );
}

const setOpen = (next: boolean) => setDeck({ projects: next });

/** The desk's control in the top bar: the focus, and the projects under it. */
export function ProjectsControl({ me }: { me: Me }) {
  const open = useDeckState().projects;
  const focus = useFocus(me);
  useKeys((event, inText) => {
    if (event.repeat) return;
    const action = actionFor(event, { choices: 0, files: 0, inText, mode: "review" });
    if (action?.type !== "projects") return;
    event.preventDefault();
    setOpen(!open);
  });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`Projects: ${focusLabel(focus)}`}
        className={cn(
          "flex h-7 shrink-0 items-center gap-1.5 rounded-sm px-2 text-xs hover:text-foreground",
          focus ? "text-foreground" : "text-dim",
        )}
      >
        <span className={cn(focus && "font-mono")}>{focusLabel(focus)}</span>
        <ChevronDown className="size-3.5" />
        <Key>{KEYS.projects}</Key>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[26rem] gap-0 rounded-md bg-surface p-0 py-1 shadow-none ring-line"
      >
        <div className="flex items-center gap-2 px-3 pt-1 pb-2 text-xs text-dim">
          Projects
          <span className="ml-auto">pause holds a project's asks back; focus shows only one</span>
        </div>
        <ProjectList answer={can(me.scopes, "answer")} />
      </PopoverContent>
    </Popover>
  );
}
