import type { ProjectSummary } from "@showby/protocol";
import { Collapsible } from "@base-ui/react/collapsible";
import { useMutation } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { cn } from "cn";
import { useRef, useState } from "react";
import { ProjectIcon } from "@/components/project-icon";
import { client } from "@/lib/client";
import { changeProjects, describe, keys, queryClient, useProjects } from "@/lib/data";
import { focusLine, iconCommand, shapeProjects, type ProjectRow } from "@/lib/projects";
import { sha256Hex } from "@/lib/sha256";
import { Problem } from "./rows";
import { Waiting } from "./waiting";

type Change = Parameters<typeof changeProjects>[0];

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

function standing(row: ProjectRow): string {
  if (row.paused) return `paused · ${row.counts}`;
  if (row.focused) return `in focus · ${row.counts}`;
  if (row.outOfFocus) return `out of focus · ${row.counts}`;
  return row.counts;
}

/** Uploads a picture unless the server has it already; its hash names it. */
export async function putPicture(file: File) {
  const sha256 = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
  if (!(await client.hasBlob(sha256))) await client.putBlob(sha256, file);
  return sha256;
}

const done = () => queryClient.invalidateQueries({ queryKey: keys.projects });

export function ProjectList({
  answer,
  deck,
}: {
  /** The device may pause and focus. Without it the list only reads. */
  answer: boolean;
  deck?: boolean;
}) {
  const projects = useProjects();
  const change = useMutation({ mutationFn: (what: Change) => changeProjects(what) });
  const rows = shapeProjects(projects.data ?? []);
  const act = (what: Change) => change.mutate(what);
  const note = cn("text-dim", deck ? "px-5 py-3" : "px-3 py-2");
  const button = cn(
    "shrink-0 rounded-lg border border-line bg-raised text-foreground hover:border-dim disabled:opacity-50 aria-pressed:border-foreground",
    deck ? "min-h-11 min-w-[76px] px-3 text-sm" : "h-7 min-w-16 px-2 text-xs",
  );

  return (
    <div className="flex flex-col">
      {projects.isPending && <Waiting className={note}>Reading the projects…</Waiting>}
      {projects.isError && <p className={note}>{describe(projects.error).message}</p>}
      {projects.isSuccess && rows.length === 0 && (
        <p className={note}>No projects yet. One appears with its first ask.</p>
      )}
      <ul className="flex flex-col">
        {rows.map((row) => {
          const actions = answer && (
            <>
              <button
                type="button"
                disabled={change.isPending}
                aria-label={`${row.paused ? "Resume" : "Pause"} ${row.name}`}
                onClick={() => act(row.paused ? { resume: row.name } : { pause: row.name })}
                className={button}
              >
                {row.paused ? "Resume" : "Pause"}
              </button>
              <button
                type="button"
                disabled={change.isPending}
                aria-pressed={row.focused}
                aria-label={row.focused ? "Show all projects" : `Focus on ${row.name}`}
                onClick={() => act({ focus: row.focused ? null : row.name })}
                className={button}
              >
                {row.focused ? "Show all" : "Focus"}
              </button>
            </>
          );
          return (
            <Collapsible.Root key={row.name} render={<li />} className="border-t border-line">
              <div className={cn("flex items-center", deck ? "pr-1" : "gap-2 pr-4")}>
                {/* The icon and, on a phone, pause and focus wait behind a tap on the row. */}
                <Collapsible.Trigger
                  className={cn(
                    "flex min-w-0 flex-1 items-center text-left hover:bg-raised/40",
                    deck ? "min-h-14 gap-3 py-1.5 pr-3 pl-5" : "min-h-11 gap-2.5 py-1.5 pl-5",
                  )}
                >
                  <ProjectIcon project={row.name} size={deck ? 28 : 24} />
                  <span className="min-w-0 flex-1">
                    <span
                      title={deck ? undefined : row.name}
                      className={cn(
                        "block font-mono",
                        deck
                          ? "text-[15px] leading-snug [overflow-wrap:anywhere]"
                          : "truncate text-sm",
                        row.paused || row.outOfFocus ? "text-dim" : "text-foreground",
                      )}
                    >
                      {row.name}
                    </span>
                    <span
                      className={cn("block truncate text-dim", deck ? "text-[13px]" : "text-xs")}
                    >
                      {standing(row)}
                    </span>
                  </span>
                  <ChevronRight className="fold-chevron size-4 shrink-0 text-dim" />
                </Collapsible.Trigger>
                {!deck && actions}
              </div>
              <Collapsible.Panel className="fold">
                <div
                  className={cn(
                    "flex flex-col gap-2",
                    deck ? "pr-4 pb-3 pl-[60px]" : "pr-4 pb-2 pl-[54px]",
                  )}
                >
                  {deck && actions && <div className="flex gap-2 [&>button]:flex-1">{actions}</div>}
                  <IconLine project={row} answer={answer} deck={deck} />
                </div>
              </Collapsible.Panel>
            </Collapsible.Root>
          );
        })}
      </ul>
      <Problem error={change.error} className={deck ? "px-5 py-2 text-sm" : "px-3 py-2 text-xs"} />
    </div>
  );
}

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
    mutationFn: async (picked: File) =>
      client.setProjectIcon({
        project: project.name,
        blob: await putPicture(picked),
        by: "person",
      }),
    onSuccess: done,
  });
  const clear = useMutation({
    mutationFn: () => client.clearProjectIcon({ project: project.name }),
    onSuccess: done,
  });
  const problem = set.error ?? clear.error;
  const command = iconCommand(project.name);
  const link = cn(
    "shrink-0 text-dim underline decoration-line underline-offset-2 hover:text-foreground hover:decoration-foreground disabled:opacity-50",
    deck && "min-h-9 px-1",
  );
  const busy = set.isPending || clear.isPending;
  return (
    <div className={cn("flex flex-col gap-0.5 text-dim", deck ? "text-[13px]" : "text-xs")}>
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
      <Problem alert error={problem} className="" />
    </div>
  );
}
