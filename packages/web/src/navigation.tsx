// Wouter reads history synchronously, including Back and notification opens.
// Give every reader (the rail, the pages and their filters) the same address
// until both the code and the first read for its successor are ready.
import type { Me } from "@showby/protocol";
import {
  startTransition,
  useEffect,
  useMemo,
  useState,
  type FunctionComponent,
  type ReactNode,
} from "react";
import { Router } from "wouter";
import { navigate, useLocationProperty } from "wouter/use-browser-location";
import { lazyView } from "@/components/load-boundary";
import { PageShape } from "@/components/waiting";
import { preparePicture } from "@/lib/ahead";
import { client } from "@/lib/client";
import {
  can,
  detailQuery,
  firstMap,
  firstRows,
  hallQuery,
  heldQuery,
  mapQuery,
  mapsQuery,
  queryClient,
  quickQuery,
} from "@/lib/data";
import { groupFyis, leadPicture, shownFyis } from "@/lib/fyi";
import { keptSlot, settingsPart } from "@/lib/kept";

function page<P extends object>(load: () => Promise<FunctionComponent<P>>) {
  return lazyView(async () => ({ default: await load() }), <PageShape />);
}

export const FyiPage = page(async () => (await import("@/pages/fyi")).FyiPage);
export const QuickPage = page(async () => (await import("@/pages/quick")).QuickPage);
export const ReviewPage = page(async () => (await import("@/pages/review")).ReviewPage);
export const RecordPage = page(async () => (await import("@/pages/record")).RecordPage);
export const RecordAskPage = page(async () => (await import("@/pages/record")).RecordAskPage);
export const HallPage = page(async () => (await import("@/pages/hall")).HallPage);
export const MapsPage = page(async () => (await import("@/pages/maps")).MapsPage);
export const SettingsPage = page(async () => (await import("@/pages/settings")).SettingsPage);

const screens = {
  "/": undefined,
  "/quick": QuickPage,
  "/review": ReviewPage,
  "/hall": HallPage,
  "/record": RecordPage,
  "/fyi": FyiPage,
  "/settings": SettingsPage,
};
function screen(path: string) {
  const slot = keptSlot(path);
  if (slot) return screens[slot];
  if (path.startsWith("/record/")) return RecordAskPage;
  if (path === "/maps" || path.startsWith("/maps/")) return MapsPage;
  return undefined;
}

function useScreensAhead() {
  useEffect(() => {
    if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    // Leave the initial scripts and the front ask's files first in line.
    let idle: number | undefined;
    const warm = () => {
      for (const view of [...Object.values(screens), MapsPage]) {
        void view?.preload().catch(() => {});
      }
      void import("@/components/page-viewer").catch(() => {});
    };
    const timer = setTimeout(() => {
      if (typeof requestIdleCallback === "function")
        idle = requestIdleCallback(warm, { timeout: 2000 });
      else warm();
    }, 4000);
    const intent = (event: Event) => {
      const link = event.target instanceof Element && event.target.closest("a[href]");
      if (link instanceof HTMLAnchorElement && link.origin === location.origin)
        void screen(link.pathname)
          ?.preload()
          .catch(() => {});
    };
    const events = ["pointerover", "focusin", "touchstart"];
    for (const event of events) document.addEventListener(event, intent, { passive: true });
    return () => {
      clearTimeout(timer);
      if (idle !== undefined) cancelIdleCallback(idle);
      for (const event of events) document.removeEventListener(event, intent);
    };
  }, []);
}

// ensureQueryData returns cached rows even when stale. The page revalidates
// them on mount. Only reads here, never effects such as marking FYIs seen.
async function prepare({ pathname: path, search }: URL, me: Me) {
  const watch = can(me.scopes, "watch");
  const answer = can(me.scopes, "answer");
  const review = can(me.scopes, "review");
  if ((path === "/review" && review) || (path === "/quick" && answer)) {
    const asks =
      path === "/review"
        ? await queryClient.ensureQueryData(heldQuery)
        : await queryClient.ensureQueryData(quickQuery);
    return preparePicture(asks[0], client.fileUrl);
  }
  if ((path === "/fyi" || path === "/record") && watch) {
    const { asks } = await queryClient.ensureQueryData(firstRows(path, search));
    if (path === "/fyi") {
      const blocks = groupFyis(shownFyis(asks))[0]?.blocks ?? [];
      await Promise.all(
        blocks.slice(0, 2).map((block) => {
          const lead = leadPicture(block.asks);
          if (lead) return preparePicture(lead.ask, client.fileUrl, lead.index);
        }),
      );
    }
  }
  if (path.startsWith("/record/") && watch) {
    const id = Number(path.split("/")[2]);
    if (Number.isSafeInteger(id)) {
      const { ask } = await queryClient.ensureQueryData(detailQuery(id));
      await preparePicture(ask, client.fileUrl);
    }
  }
  if (!answer && !review && !watch) return;
  if (path === "/hall") await queryClient.ensureQueryData(hallQuery);
  if (path === "/maps" || path.startsWith("/maps/")) {
    const [, , project, name] = path.split("/");
    const target =
      project && name
        ? { project: decodeURIComponent(project), name: decodeURIComponent(name) }
        : firstMap(await queryClient.ensureQueryData(mapsQuery));
    if (target) await queryClient.ensureQueryData(mapQuery(target.project, target.name));
  }
  if (keptSlot(path) === "/settings") {
    const { prepareSettings } = await import("@/pages/settings");
    await prepareSettings(me, settingsPart(path));
  }
}

const address = () => location.pathname + location.search;

export function Navigation({ me, children }: { me: Me; children: ReactNode }) {
  useScreensAhead();
  const requested = useLocationProperty(address);
  const [shown, show] = useState(requested);
  useEffect(() => {
    if (requested === shown) return;
    const to = new URL(requested, location.origin);
    let live = true;
    const commit = () => {
      if (!live || requested !== address()) return;
      live = false;
      clearTimeout(timer);
      startTransition(() => show(requested));
    };
    // A stalled route can show its own shape and errors. Never trap the person
    // on the old page, even offline. Typing in Record already keeps its rows.
    const timer = setTimeout(commit, 1500);
    const typing =
      to.pathname === "/record" &&
      shown.split("?")[0] === "/record" &&
      new URL(shown, location.origin).searchParams.get("q") !== to.searchParams.get("q");
    if (typing) commit();
    else void Promise.allSettled([screen(to.pathname)?.preload(), prepare(to, me)]).then(commit);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [requested, shown, me]);
  const router = useMemo(() => {
    const { pathname, search } = new URL(shown, location.origin);
    return {
      hook: (): [string, typeof navigate] => [pathname, navigate],
      searchHook: () => search,
    };
  }, [shown]);
  return <Router {...router}>{children}</Router>;
}
