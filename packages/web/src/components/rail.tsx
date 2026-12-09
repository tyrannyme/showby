// The desk's rail: the places, always in view down the left edge, so moving
// around a desktop is one click. The menu button at its top opens the sheet
// with the counts, what is in front and the projects. Icons only, with their
// names in a tooltip, until the window is wide enough to name them too.
import type { Me } from "@showby/protocol";
import { cn } from "cn";
import { Link } from "wouter";
import { MenuButton, useMenuNotice, usePlaces } from "./deck";

export function Rail({ me, pages }: { me: Me; pages: { id: string; name: string }[] }) {
  const places = usePlaces(me, pages);
  const notice = useMenuNotice();
  return (
    <div className="flex w-16 shrink-0 flex-col border-r border-line bg-surface 2xl:w-52">
      <div className="flex h-12 shrink-0 items-center justify-center gap-1 px-1.5 2xl:justify-start">
        <MenuButton small dot={notice} />
        <span className="hidden text-[15px] font-medium 2xl:inline">Showby</span>
      </div>
      <nav aria-label="Places" className="flex flex-col gap-0.5 px-1.5 pt-1">
        {places.map((place) => (
          <Link
            key={place.href}
            href={place.href}
            title={place.name}
            aria-label={place.count ? `${place.name}, ${place.count}` : place.name}
            aria-current={place.on ? "page" : undefined}
            className={cn(
              "relative flex h-10 items-center justify-center gap-3 rounded-md text-[15px] 2xl:justify-start 2xl:px-3.5 [&>svg]:size-[18px] [&>svg]:shrink-0",
              place.on
                ? "bg-raised text-foreground"
                : "text-dim hover:bg-raised/60 hover:text-foreground",
            )}
          >
            {place.icon}
            <span className="hidden flex-1 truncate 2xl:inline">{place.name}</span>
            {place.count !== undefined && (
              <span
                className={cn(
                  "absolute top-0.5 right-0.5 min-w-4 rounded-[3px] px-1 text-center font-mono text-[11px] leading-4 tabular 2xl:static 2xl:px-1.5 2xl:text-[13px] 2xl:leading-5",
                  place.on ? "bg-foreground text-background" : "bg-dim/30 text-foreground",
                )}
              >
                {place.count}
              </span>
            )}
          </Link>
        ))}
      </nav>
    </div>
  );
}
