import type { MapEdit, MapView } from "@showby/protocol";
import { useRef, useState } from "react";
import { client } from "./client";
import { describe, keys, queryClient } from "./data";

type Step = { undo: MapEdit[]; redo: MapEdit[] };

/**
 * The person's edits to a map, sent as an agent's are, with undo as the inverse edits and redo as
 * the edits again (or, for what an edit added, bringing it back). A new change clears what could
 * be redone. A refused edit says why and reads the map again; `settle` runs after every edit.
 */
export function useMapEdits(map: MapView, settle: () => void) {
  const [message, setMessage] = useState<string | null>(null);
  const undone = useRef<Step[]>([]);
  const redone = useRef<Step[]>([]);
  const where = { project: map.project, map: map.name };

  async function send(
    edits: MapEdit[],
    inverse?: (ids: number[]) => MapEdit[],
    again?: (ids: number[]) => MapEdit[],
  ) {
    setMessage(null);
    try {
      const result = await client.editMap({ ...where, rev: map.rev, edits });
      queryClient.setQueryData(keys.map(map.project, map.name), result.map);
      void queryClient.invalidateQueries({ queryKey: keys.maps, exact: true });
      if (inverse) {
        undone.current.push({ undo: inverse(result.ids), redo: again?.(result.ids) ?? edits });
        redone.current = [];
      }
      return result;
    } catch (error) {
      const said = describe(error);
      setMessage(`${said.message}${said.hint ? ` ${said.hint}` : ""}`);
      void queryClient.invalidateQueries({ queryKey: keys.map(map.project, map.name) });
      return null;
    } finally {
      settle();
    }
  }

  async function step(from: Step[], to: Step[], back: boolean, none: string) {
    const last = from.pop();
    if (!last) return setMessage(none);
    if (await send(back ? last.undo : last.redo)) to.push(last);
  }
  const undo = () => step(undone.current, redone.current, true, "Nothing of yours to undo here.");
  const redo = () => step(redone.current, undone.current, false, "Nothing to redo.");

  async function see(through?: number) {
    await client
      .seeMap({ ...where, ...(through === undefined ? {} : { through }) })
      .catch(() => {});
    void queryClient.invalidateQueries({ queryKey: keys.maps });
  }

  return { message, setMessage, send, see, undo, redo };
}
