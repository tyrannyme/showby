import type { Ask } from "@showby/protocol";
import { cn } from "cn";
import { Star } from "lucide-react";
import { useState } from "react";
import { useKeys } from "@/components/stage";
import { client } from "@/lib/client";
import { can, keys, queryClient, useMe } from "@/lib/data";
import { actionFor, KEYS } from "@/lib/keys";

/** The person's star on an ask or fyi, to find it again under Favorites. A tap, a click or `!`
 * (with `keyed`, where the desk shows one ask) turns it on or off at once. */
export function FavoriteStar({
  ask,
  keyed,
  className,
}: {
  ask: Pick<Ask, "id" | "favoriteAt">;
  keyed?: boolean;
  className?: string;
}) {
  const person = can(useMe().data?.scopes, "answer");
  const saved = ask.favoriteAt !== undefined;
  // Shown at once; the ask read again afterwards says what the server kept.
  const [on, setOn] = useState(saved);
  const [was, setWas] = useState(saved);
  if (was !== saved) {
    setWas(saved);
    setOn(saved);
  }
  const toggle = () => {
    const next = !on;
    setOn(next);
    client
      .favorite({ id: ask.id, on: next })
      .catch(() => setOn(!next))
      .finally(() => {
        for (const key of [keys.ask(ask.id), keys.asks, keys.queue]) {
          void queryClient.invalidateQueries({ queryKey: key });
        }
      });
  };
  useKeys((event, inText) => {
    if (!keyed || !person || event.repeat) return;
    const action = actionFor(event, { choices: 0, files: 0, inText, mode: "review" });
    if (action?.type !== "favorite") return;
    event.preventDefault();
    toggle();
  });
  if (!person) return null;
  const words = on ? "Take out of Favorites" : "Add to Favorites";
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={words}
      title={keyed ? `${words} (${KEYS.favorite})` : words}
      onClick={(event) => {
        // A row or a take under it must not take the tap as its own.
        event.stopPropagation();
        toggle();
      }}
      className={cn(
        "-my-2 flex size-9 shrink-0 items-center justify-center rounded-md hover:bg-raised pointer-coarse:-my-3 pointer-coarse:size-11",
        on ? "text-key" : "text-dim hover:text-foreground",
        className,
      )}
    >
      <Star className={cn("size-[17px]", on && "fill-current")} />
    </button>
  );
}
