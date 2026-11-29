// A project's icon (J9), wherever the project is named: its picture when it
// has one, else a neutral tile with its initial, the same size. Shown only
// through <img>, never fetched and inlined, so an SVG icon cannot run.
import { cn } from "cn";
import { useState } from "react";
import { can, useMe, useProjects } from "@/lib/data";
import { iconLookup, projectInitial, type IconLookup } from "@/lib/projects";

/** Every project's icon by name. Empty for a device that may not list projects. */
export function useProjectIcons(): IconLookup {
  const me = useMe();
  const projects = useProjects(can(me.data?.scopes, "watch"));
  return iconLookup(projects.data);
}

export function ProjectIcon({
  project,
  size = 16,
  className,
}: {
  project: string;
  /** Its side in CSS pixels: about 16 to 20 beside text, larger in the projects list. */
  size?: number;
  className?: string;
}) {
  const url = useProjectIcons().get(project);
  const [broken, setBroken] = useState<string | null>(null);
  const box = cn(
    "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[min(var(--radius),25%)] align-middle select-none",
    className,
  );
  const style = { width: size, height: size };
  if (url && broken !== url) {
    return (
      <img
        src={url}
        alt=""
        width={size}
        height={size}
        draggable={false}
        loading="lazy"
        decoding="async"
        onError={() => setBroken(url)}
        className={cn(box, "object-contain")}
        style={style}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        box,
        "border border-line bg-raised font-mono leading-none font-medium text-dim",
      )}
      style={{ ...style, fontSize: Math.max(8, Math.round(size * 0.55)) }}
    >
      {projectInitial(project)}
    </span>
  );
}
