import type { AskDetail, QueueView } from "@showby/protocol";
import { carryDraft } from "./drafts.ts";
import { eligible } from "./queue-view.ts";

/** Only the latest lookup may move the page or a draft. A feed event can
 * invalidate a response even before the next window reaches the page. */
export function replacementLookup(
  read: (id: number) => Promise<AskDetail>,
  view: () => QueueView | undefined,
) {
  let active: { from: number; id: number; dirty: boolean; answering: boolean } | undefined;
  return {
    cancel() {
      active = undefined;
    },
    changed(id?: number) {
      if (active && (id === undefined || active.id === id)) active.dirty = true;
    },
    async follow(from: number, id = from, answering = false) {
      // The feed names a replacement twice. The queue and a refused answer may notice it too.
      if (active?.from === from) {
        active.answering ||= answering;
        return null;
      }
      const request = { from, id, dirty: false, answering };
      active = request;
      try {
        for (;;) {
          const before = view();
          request.dirty = false;
          const detail = await read(request.id);
          if (active !== request) return null;
          const latest = view();
          const { ask, takes } = detail;
          const next =
            latest?.window.find((item) => item.replaces === ask.id)?.id ?? ask.replacedBy;
          if (next !== undefined && next > ask.id) {
            request.id = next;
            continue;
          }
          if (request.dirty || before !== latest) continue;
          // The original may simply have left the window. Let the page explain why.
          if (ask.id !== from) {
            if (!latest || !eligible(ask, latest)) return null;
            // getAsk includes the full chain. Preserve edits (even an empty line)
            // made on an intermediate version while its predecessor was loading.
            for (let i = 1; i < takes.length; i++) carryDraft(takes[i - 1]!, takes[i]!);
          }
          return { detail, answering: request.answering };
        }
      } finally {
        if (active === request) active = undefined;
      }
    },
  };
}
