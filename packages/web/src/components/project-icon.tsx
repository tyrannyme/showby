// Shown only through <img>, never fetched and inlined, so an SVG icon cannot run.
import { cn } from "cn";
import { memo, useMemo, useState } from "react";
import { can, useMe, useProjects } from "@/lib/data";
import { iconLookup, projectInitial, type IconLookup } from "@/lib/projects";

export function useProjectIcons(): IconLookup {
  const me = useMe();
  const projects = useProjects(can(me.data?.scopes, "watch"));
  return useMemo(() => iconLookup(projects.data), [projects.data]);
}

type IconProps = {
  project: string;
  size?: number;
  className?: string;
};

export function ProjectIcon(props: IconProps) {
  const icons = useProjectIcons();
  return <ProjectMark {...props} url={icons.get(props.project)} />;
}

/** A list can subscribe to the project icons once for all its rows. */
export const ProjectMark = memo(function ProjectMark({
  project,
  size = 16,
  className,
  url,
}: IconProps & { url?: string }) {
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
});
