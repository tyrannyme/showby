import type { MapEdit, MapView } from "@showby/protocol";
import { useRef, useState } from "react";
import { client } from "./client";
import { describe, keys, queryClient } from "./data";

/**
 * The person's edits to a map, sent as an agent's are, with undo as the inverse edits. A refused
 * edit says why and reads the map again; `settle` runs after every edit either way.
 */
export function useMapEdits(map: MapView, settle: () => void) {
  const [message, setMessage] = useState<string | null>(null);
  const undone = useRef<MapEdit[][]>([]);
  const where = { project: map.project, map: map.name };

  async function send(edits: MapEdit[], inverse?: (ids: number[]) => MapEdit[]) {
    setMessage(null);
    try {
      const result = await client.editMap({ ...where, rev: map.rev, edits });
      queryClient.setQueryData(keys.map(map.project, map.name), result.map);
      void queryClient.invalidateQueries({ queryKey: keys.maps, exact: true });
      if (inverse) undone.current.push(inverse(result.ids));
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

  async function see(through?: number) {
    await client
      .seeMap({ ...where, ...(through === undefined ? {} : { through }) })
      .catch(() => {});
    void queryClient.invalidateQueries({ queryKey: keys.maps });
  }

  function undo() {
    const last = undone.current.pop();
    if (last) void send(last);
    else setMessage("Nothing of yours to undo here.");
  }

  return { message, setMessage, send, see, undo };
}
