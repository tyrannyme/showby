// The frame: who is signed in, what they may see, the way to move around (the
// menu on the deck; the rail and the menu on the desk), and the routes.
import { badgeCount, SHARED_PATH, ShowbyError, type Me } from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { RotateCw, WifiOff } from "lucide-react";
import { Activity, memo, useEffect, useState, useSyncExternalStore } from "react";
import { Redirect, Route, Switch, useLocation } from "wouter";
import { MenuSheet, onScreenNow, Panel, PlainTop } from "@/components/deck";
import { lazyView, LoadBoundary } from "@/components/load-boundary";
import { Rail } from "@/components/rail";
import { ShareSheet } from "@/components/share";
import { DeckScreen, Plain, SignedFrame } from "@/components/screens";
import { Button } from "@/components/ui/button";
import { PluginPanels, usePluginPages } from "@/plugins";
import { client } from "@/lib/client";
import {
  can,
  describe,
  keep,
  kept,
  keys,
  queueForBadge,
  useLive,
  useMe,
  useSignedOut,
} from "@/lib/data";
import { keptSlot, settingsPart, type Kept } from "@/lib/kept";
import { PAIR_PATH } from "@/lib/pair-route";
import { PairPage, SignIn } from "@/pages/signin";
import { setBadge } from "@/lib/pwa";
import { showTabBadge } from "@/lib/tab-badge";
import { useDeck, useVisualViewport } from "@/lib/use-layout";
import { useTheme } from "@/lib/use-theme";
import { QueuePage } from "@/pages/queue";
import { useGone, useHeld } from "@/lib/hold";

/** The other screens' scripts, fetched when first opened, or ahead once the page is at rest. */
const screens = {
  fyi: () => import("@/pages/fyi"),
  quick: () => import("@/pages/quick"),
  record: () => import("@/pages/record"),
  review: () => import("@/pages/review"),
  settings: () => import("@/pages/settings"),
  hall: () => import("@/pages/hall"),
  maps: () => import("@/pages/maps"),
  page: () => import("@/components/page-viewer"),
};
/** How long after the page came up the other screens are fetched, clear of the first ask's files. */
const SCREENS_AHEAD_MS = 4000;

function useScreensAhead() {
  useEffect(() => {
    if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const timer = setTimeout(() => {
      // One that fails is fetched again when it is opened.
      for (const load of Object.values(screens)) load().catch(() => {});
    }, SCREENS_AHEAD_MS);
    return () => clearTimeout(timer);
  }, []);
}

const FyiPage = lazyView(async () => ({ default: (await screens.fyi()).FyiPage }));
const QuickPage = lazyView(async () => ({ default: (await screens.quick()).QuickPage }));
const ReviewPage = lazyView(async () => ({ default: (await screens.review()).ReviewPage }));
const RecordPage = lazyView(async () => ({ default: (await screens.record()).RecordPage }));
const RecordAskPage = lazyView(async () => ({
  default: (await screens.record()).RecordAskPage,
}));
const HallPage = lazyView(async () => ({ default: (await screens.hall()).HallPage }));
const MapsPage = lazyView(async () => ({ default: (await screens.maps()).MapsPage }));
const SettingsPage = lazyView(async () => ({
  default: (await screens.settings()).SettingsPage,
}));

/** A friend's page from a shared link: none of the person's app, and no sign-in. */
const SharedPage = lazyView(() => import("@/pages/shared"));

export function App() {
  const [path] = useLocation();
  if (path === SHARED_PATH) {
    return (
      <LoadBoundary>
        <SharedPage />
      </LoadBoundary>
    );
  }
  return <PersonApp />;
}

function PersonApp() {
  const me = useMe();
  const signedOut = useSignedOut();
  const [path] = useLocation();
  useTheme(can(me.data?.scopes, "watch"));

  // Signed out from elsewhere: straight to the sign-in screen, with the line
  // that says so, whatever the requests still in flight answer.
  if (signedOut) return <SignIn signedOut />;
  if (path === PAIR_PATH) return <PairPage />;
  if (me.isPending) return null;
  if (me.isError) {
    const error = me.error;
    if (error instanceof ShowbyError && error.code === "unauthorized") return <SignIn />;
    if (error instanceof ShowbyError && error.code === "closed") {
      return (
        <Plain title="This Showby is closed">
          <p>{error.message}</p>
          <p className="text-dim">
            {error.hint ?? "Set SHOWBY_PERSON_TOKEN where it runs, restart it, then reload."}
          </p>
        </Plain>
      );
    }
    return <Unreachable error={error} retry={() => void me.refetch()} />;
  }
  return (
    <>
      <AppBadge me={me.data} />
      <Signed me={me.data} />
    </>
  );
}

/** When the page last reached Showby, and how many asks were in front then. */
const LAST_REACHED = "showby.lastReached";

function lastReached(): string | null {
  try {
    const saved = JSON.parse(kept(LAST_REACHED) ?? "null") as {
      at?: unknown;
      front?: unknown;
    } | null;
    if (typeof saved?.at !== "number" || typeof saved.front !== "number") return null;
    const time = new Date(saved.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const front = saved.front === 1 ? "1 was in front" : `${saved.front} were in front`;
    return `Last reached ${time} · ${front}`;
  } catch {
    return null;
  }
}

/** The installed app opens to this from its kept copy of the page when offline. */
function Unreachable({ error, retry }: { error: unknown; retry: () => void }) {
  const online = useOnline();
  const deck = useDeck();
  useEffect(() => {
    addEventListener("online", retry);
    const timer = setInterval(retry, 30_000);
    return () => {
      removeEventListener("online", retry);
      clearInterval(timer);
    };
  }, [retry]);
  const { message, hint } = describe(error);
  if (deck) {
    const last = lastReached();
    return (
      <DeckScreen>
        <div className="flex h-12 shrink-0 items-center px-1">
          <span className="ml-auto pr-3.5 font-mono text-xs text-dim">
            {online ? "unreachable" : "offline"}
          </span>
        </div>
        <div className="flex flex-1 flex-col justify-center gap-3 bg-stage px-7">
          <WifiOff className="size-8 text-dim" />
          <p className="text-xl font-medium">Showby cannot be reached.</p>
          <p className="text-[15px] leading-normal text-dim">
            {online
              ? `${message}${hint ? ` ${hint}` : ""}`
              : "This device has no connection to the Showby it signed in to."}{" "}
            Nothing is lost: the asks wait in the queue until this device is back. It tries again on
            its own every 30 s.
          </p>
          {last && <p className="font-mono text-xs text-dim">{last}</p>}
        </div>
        <Panel>
          <Button
            variant="outline"
            className="h-[52px] gap-2 rounded-lg bg-raised text-base"
            onClick={retry}
          >
            <RotateCw className="size-[18px]" />
            Try again now
          </Button>
        </Panel>
      </DeckScreen>
    );
  }
  return (
    <Plain title="Cannot reach Showby">
      {online ? (
        <>
          <p>{message}</p>
          {hint && <p className="text-dim">{hint}</p>}
        </>
      ) : (
        <p className="text-dim">
          This device has no connection. Showby will try again when it is back.
        </p>
      )}
      <Button variant="outline" className="h-9 self-start" onClick={retry}>
        Try again
      </Button>
    </Plain>
  );
}

function useOnline(): boolean {
  return useSyncExternalStore(
    (listener) => {
      addEventListener("online", listener);
      addEventListener("offline", listener);
      return () => {
        removeEventListener("online", listener);
        removeEventListener("offline", listener);
      };
    },
    () => navigator.onLine,
  );
}

function subscribeVisibility(changed: () => void) {
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
}

/** The visible tab already reads the queue or held asks. Only a background tab
 * needs a separate count, so it can update without changing the take on screen. */
function AppBadge({ me }: { me: Me }) {
  const answer = can(me.scopes, "answer");
  const review = !answer && can(me.scopes, "review");
  const hidden = useSyncExternalStore(subscribeVisibility, () => document.hidden);
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue(), enabled: answer });
  const held = useQuery({
    queryKey: keys.held,
    queryFn: async () => (await client.held()).asks,
    enabled: review,
  });
  const badge = useQuery({
    queryKey: keys.badge,
    enabled: hidden && (answer || review),
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!answer) return (await client.held()).asks.length;
      const view = await queueForBadge();
      return badgeCount(me.scopes, {
        window: view.window.length,
        held: 0,
        quick: view.quick,
      });
    },
  });
  const view = answer ? queue : held;
  // Keep the latest count while the tab switches and the stale view catches up.
  let count: number | null = null;
  let fromBadge = false;
  if (badge.dataUpdatedAt > view.dataUpdatedAt && !badge.isError && (hidden || !view.isError)) {
    count = badge.data ?? null;
    fromBadge = true;
  } else if (view.data && !view.isError && !(hidden && badge.isError)) {
    count = badgeCount(me.scopes, {
      window: queue.data?.window.length ?? 0,
      held: held.data?.length ?? 0,
      quick: queue.data?.quick ?? 0,
    });
  }
  // An answer held on the page counts as given, and one on the way until the queue is read
  // again. A hidden tab reads only the badge, which may already count without it.
  const holding = useHeld().length;
  const gone = useGone().size;
  if (count !== null && answer) count = Math.max(0, count - (fromBadge ? holding : gone));
  const online = useOnline();
  useEffect(() => {
    if (count !== null) setBadge(count);
    showTabBadge(online ? count : null);
  }, [count, online]);
  // Signed out, closed or gone: the plain icon and title.
  useEffect(() => () => showTabBadge(null), []);
  const front = queue.data?.window.length;
  useEffect(() => {
    if (front !== undefined) keep(LAST_REACHED, JSON.stringify({ at: Date.now(), front }));
  }, [front, queue.dataUpdatedAt]);
  return null;
}

function Signed({ me }: { me: Me }) {
  useLive(me.scopes);
  useScreensAhead();
  const [path] = useLocation();
  const pages = usePluginPages();
  const answer = can(me.scopes, "answer");
  const review = can(me.scopes, "review");
  const watch = can(me.scopes, "watch");
  const home = answer ? "/" : review ? "/review" : watch ? "/record" : null;
  const deck = useDeck();
  useVisualViewport(deck);

  // The main pages stay mounted once visited, hidden while another shows, so
  // each comes back as it was left: its scroll, open parts and loaded data.
  // A hidden page runs no effects, so it holds no keys and no subscriptions.
  const allowed: Record<Kept, boolean> = {
    "/": answer,
    "/quick": answer,
    "/review": review,
    "/fyi": watch,
    "/record": watch,
    "/settings": watch || answer || review,
  };
  const slot = keptSlot(path);
  const current = slot && allowed[slot] ? slot : null;
  // Where each visited page was last, so a hidden one keeps showing that.
  const [visited, setVisited] = useState<Partial<Record<Kept, string>>>({});
  if (current && visited[current] !== path) setVisited({ ...visited, [current]: path });

  const routes = (
    <>
      {Object.entries(visited).map(
        ([kept, at]) =>
          allowed[kept as Kept] && (
            <Activity key={kept} mode={kept === current ? "visible" : "hidden"}>
              <LoadBoundary reset={path} front={onScreenNow}>
                <KeptPage slot={kept as Kept} at={at} />
              </LoadBoundary>
            </Activity>
          ),
      )}
      {current === null && (
        <LoadBoundary reset={path} front={onScreenNow}>
          <Switch>
            {watch && (
              <Route path="/record/:id">
                {(params) => <RecordAskPage id={Number(params.id)} />}
              </Route>
            )}
            {(answer || review || watch) && (
              <Route path="/hall">
                <HallPage />
              </Route>
            )}
            {(answer || review || watch) && (
              <Route path="/maps/:project?/:map?">
                {(params) => (
                  <MapsPage
                    project={params.project && decodeURIComponent(params.project)}
                    name={params.map && decodeURIComponent(params.map)}
                  />
                )}
              </Route>
            )}
            <Route path="/p/:id">
              {(params) => (
                <DeckPage title={pages.find((page) => page.id === params.id)?.name ?? "Plugin"}>
                  <PluginPanels slot="page" panelId={params.id} />
                </DeckPage>
              )}
            </Route>
            <Route>
              {home ? (
                <Redirect to={home} replace />
              ) : (
                <Plain title="Nothing to show">
                  <p className="text-dim">This token may not answer, review or read the record.</p>
                </Plain>
              )}
            </Route>
          </Switch>
        </LoadBoundary>
      )}
    </>
  );

  return (
    <SignedFrame
      deck={deck}
      rail={<Rail me={me} pages={pages} />}
      menu={<MenuSheet me={me} pages={pages} desk={!deck} />}
    >
      {routes}
      {answer && !me.open && <ShareSheet />}
    </SignedFrame>
  );
}

/** Memoized, so a hidden page does not render again on every move. */
const KeptPage = memo(function KeptPage({ slot, at }: { slot: Kept; at: string }) {
  if (slot === "/") return <QueuePage />;
  if (slot === "/quick") return <QuickPage />;
  if (slot === "/review") return <ReviewPage />;
  if (slot === "/fyi") return <FyiPage />;
  if (slot === "/record") return <RecordPage />;
  return <SettingsPage part={settingsPart(at)} />;
});

/** A page with a plain top bar (the menu and a title) and a body that scrolls. */
function DeckPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <PlainTop title={title} />
      <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(var(--fab-room,0px)+var(--deck-bottom))]">
        {children}
      </div>
    </>
  );
}
