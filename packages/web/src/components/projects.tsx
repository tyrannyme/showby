// Projects (J4, J5, J9): every project with its icon and what waits in it, a
// pause or resume on each, and a focus, in the menu on the desk and the deck.
// The person may give a project an icon here, or remove one.
import type { Me, ProjectSummary } from "@showby/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useRef, useState } from "react";
import { ProjectIcon } from "@/components/project-icon";
import { client } from "@/lib/client";
import { can, changeProjects, describe, keys, queryClient, useProjects } from "@/lib/data";
import { focusLine, iconCommand, shapeProjects, type ProjectRow } from "@/lib/projects";
import { sha256Hex } from "@/lib/sha256";
import { Waiting } from "./waiting";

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

/** Upload a picture and make it the project's icon, as the person's choice (J9). */
async function setIcon(project: string, file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = await sha256Hex(bytes);
  if (!(await client.hasBlob(sha256))) await client.putBlob(sha256, file);
  await client.setProjectIcon({ project, blob: sha256, by: "person" });
}

async function clearIcon(project: string) {
  await client.clearProjectIcon({ project });
}

const done = () => queryClient.invalidateQueries({ queryKey: keys.projects });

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
        <Waiting className={cn("text-dim", deck ? "px-5 py-3" : "px-3 py-2")}>
          Reading the projects…
        </Waiting>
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
              "flex flex-col border-t border-line",
              deck ? "gap-1 py-1.5 pr-3 pl-5" : "gap-1 py-2 pr-4 pl-5",
            )}
          >
            <div className={cn("flex items-center", deck ? "min-h-12 gap-3" : "min-h-8 gap-2.5")}>
              <ProjectIcon project={row.name} size={deck ? 28 : 24} />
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
            </div>
            <IconLine project={row} answer={answer} deck={deck} />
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

/**
 * Under a project, a quiet line about its icon (J9): with none, the command an
 * agent can run, with a copy control; with one, who set it. The person may
 * choose a picture, or remove the icon; a refusal is shown as it comes.
 */
function IconLine({
  project,
  answer,
  deck,
}: {
  project: ProjectSummary;
  answer: boolean;
  deck?: boolean;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const set = useMutation({
    mutationFn: (picked: File) => setIcon(project.name, picked),
    onSuccess: done,
  });
  const clear = useMutation({ mutationFn: () => clearIcon(project.name), onSuccess: done });
  const problem = set.error ?? clear.error;
  const command = iconCommand(project.name);
  const link = cn(
    "shrink-0 text-dim underline decoration-line underline-offset-2 hover:text-foreground hover:decoration-foreground disabled:opacity-50",
    deck && "min-h-9 px-1",
  );
  const busy = set.isPending || clear.isPending;
  return (
    <div
      className={cn(
        "flex flex-col gap-0.5 text-dim",
        deck ? "pl-10 text-[13px]" : "pl-[34px] text-xs",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
        {project.icon ? (
          <span>
            {project.icon.setBy === "person" ? "Icon chosen by you" : "Icon set by an agent"}
          </span>
        ) : (
          <>
            <code className="min-w-0 truncate font-mono text-[11px]" title={command}>
              {command}
            </code>
            <button
              type="button"
              className={link}
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(command)
                  .then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  })
                  .catch(() => {});
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </>
        )}
        {answer && (
          <>
            <button
              type="button"
              disabled={busy}
              className={link}
              onClick={() => file.current?.click()}
            >
              {set.isPending ? "Setting…" : project.icon ? "Change" : "Choose a picture"}
            </button>
            {project.icon && (
              <button type="button" disabled={busy} className={link} onClick={() => clear.mutate()}>
                Remove
              </button>
            )}
            <input
              ref={file}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              aria-label={`An icon for ${project.name}`}
              className="sr-only"
              tabIndex={-1}
              onChange={(event) => {
                const picked = event.target.files?.[0];
                event.target.value = "";
                if (picked) set.mutate(picked);
              }}
            />
          </>
        )}
      </div>
      {problem ? (
        <p role="alert" className="text-danger">
          {describe(problem).message} {describe(problem).hint}
        </p>
      ) : null}
    </div>
  );
}
