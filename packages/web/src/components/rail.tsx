import type { Me } from "@showby/protocol";
import { cn } from "cn";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useState } from "react";
import { Link } from "wouter";
import { keep, kept } from "@/lib/data";
import { actionFor, KEYS } from "@/lib/keys";
import { MenuButton, usePlaces } from "./deck";
import { Key } from "./key";
import { useKeys } from "./stage";

/** Kept per device: "away" while the person has put the rail away. */
const RAIL = "showby.rail";

export function Rail({ me, pages }: { me: Me; pages: { id: string; name: string }[] }) {
  const { places } = usePlaces(me, pages);
  const [away, setAway] = useState(() => kept(RAIL) === "away");
  const toggle = () => {
    keep(RAIL, away ? null : "away");
    setAway(!away);
  };
  useKeys((event, inText) => {
    if (event.repeat) return;
    const action = actionFor(event, { choices: 0, files: 0, inText, mode: "review" });
    if (action?.type !== "rail") return;
    event.preventDefault();
    toggle();
  });
  if (away) {
    // The thinnest way back, with one dot while anything the rail counts is waiting.
    const waiting = places.some((place) => place.count);
    return (
      <button
        type="button"
        onClick={toggle}
        title={`Bring the rail back (${KEYS.rail})`}
        aria-label={waiting ? "Bring the rail back: something is waiting" : "Bring the rail back"}
        className="flex w-5 shrink-0 flex-col items-center gap-2 border-r border-line bg-surface pt-4 text-dim hover:bg-raised hover:text-foreground"
      >
        <PanelLeftOpen className="size-3.5" />
        {waiting && <span className="size-1.5 rounded-full bg-foreground" />}
      </button>
    );
  }
  return (
    <div className="flex w-16 shrink-0 flex-col border-r border-line bg-surface 2xl:w-52">
      <div className="flex h-12 shrink-0 items-center justify-center gap-1 px-1.5 2xl:justify-start">
        <MenuButton small />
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
      <button
        type="button"
        onClick={toggle}
        title={`Put the rail away (${KEYS.rail})`}
        aria-label="Put the rail away"
        className="mx-1.5 mt-auto mb-1.5 flex h-10 items-center justify-center gap-3 rounded-md text-[13px] text-dim hover:bg-raised/60 hover:text-foreground 2xl:justify-start 2xl:px-3.5"
      >
        <PanelLeftClose className="size-4 shrink-0" />
        <span className="hidden flex-1 text-left 2xl:inline">Put away</span>
        <Key className="hidden 2xl:inline-flex">{KEYS.rail}</Key>
      </button>
    </div>
  );
}
