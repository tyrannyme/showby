// The frame: who is signed in, what they may see, thin navigation at the top,
// and the routes.
import { badgeCount, ShowbyError, type Me } from "@showby/protocol";
import { cn } from "cn";
import { useQuery } from "@tanstack/react-query";
import { RotateCw, WifiOff } from "lucide-react";
import { Component, useEffect, useState, useSyncExternalStore } from "react";
import { Link, Redirect, Route, Switch, useLocation } from "wouter";
import { MenuSheet, Panel, PlainTop } from "@/components/deck";
import { DeckScreen, Plain } from "@/components/screens";
import { ProjectsControl } from "@/components/projects";
import { Button } from "@/components/ui/button";
import { PluginPanels, usePluginPages } from "@/plugins";
import { client, mock } from "@/lib/client";
import { can, describe, keys, useLive, useMe, useSignedOut } from "@/lib/data";
import { PAIR_PATH } from "@/lib/pair-route";
import { PairPage, SignIn } from "@/pages/signin";
import { setBadge, useUpdateReady } from "@/lib/pwa";
import { showTabBadge } from "@/lib/tab-badge";
import { useDeck, useVisualViewport } from "@/lib/use-layout";
import { useTheme } from "@/lib/use-theme";
import { QueuePage } from "@/pages/queue";
import { RecordAskPage, RecordPage } from "@/pages/record";
import { ReviewPage } from "@/pages/review";
import { SettingsPage } from "@/pages/settings";

export function App() {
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
  return <Signed me={me.data} />;
}

/** When the page last reached Showby, and how many asks were in front then. */
const LAST_REACHED = "showby.lastReached";

function rememberReached(front: number) {
  try {
    localStorage.setItem(LAST_REACHED, JSON.stringify({ at: Date.now(), front }));
  } catch {
    // Not remembered; the offline screen says less.
  }
}

function lastReached(): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_REACHED) ?? "null") as {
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

/** How often an unreachable page tries again by itself. */
const RETRY_MS = 30_000;

/**
 * Offline, or the server is down. The installed app opens to this from its
 * kept copy of the page (M3), and tries again every 30 s and when the
 * connection returns.
 */
function Unreachable({ error, retry }: { error: unknown; retry: () => void }) {
  const [online, setOnline] = useState(navigator.onLine);
  const deck = useDeck();
  useEffect(() => {
    const back = () => {
      setOnline(true);
      retry();
    };
    const gone = () => setOnline(false);
    addEventListener("online", back);
    addEventListener("offline", gone);
    const timer = setInterval(retry, RETRY_MS);
    return () => {
      removeEventListener("online", back);
      removeEventListener("offline", gone);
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

/**
 * The app icon's badge, and the tab's icon and title, follow what waits for
 * this person while the page is open, shown or hidden (N5). Its own small
 * query, so a hidden tab refreshes only this.
 */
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

function useAppBadge(answer: boolean, review: boolean) {
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue(), enabled: answer });
  // The same count a push message carries, so the badge does not jump.
  const scopes = answer ? ["answer"] : review ? ["review"] : [];
  const badge = useQuery({
    queryKey: keys.badge,
    queryFn: async () => {
      if (answer) {
        const view = await client.queue();
        return badgeCount(scopes, {
          window: view.window.length,
          waiting: view.waiting.count,
          held: 0,
        });
      }
      return badgeCount(scopes, { window: 0, waiting: 0, held: (await client.held()).asks.length });
    },
    enabled: answer || review,
  });
  // Not known (an error, or offline): the plain icon, never a stale count.
  const count = badge.isError || badge.data === undefined ? null : badge.data;
  const online = useOnline();
  useEffect(() => {
    if (count !== null) setBadge(count);
    showTabBadge(online ? count : null);
  }, [count, online]);
  // Signed out, closed or gone: the plain icon and title.
  useEffect(() => () => showTabBadge(null), []);
  const front = queue.data?.window.length;
  useEffect(() => {
    if (front !== undefined) rememberReached(front);
  }, [front, queue.dataUpdatedAt]);
}

function Signed({ me }: { me: Me }) {
  useLive();
  const [path] = useLocation();
  const pages = usePluginPages();
  const answer = can(me.scopes, "answer");
  const review = can(me.scopes, "review");
  const watch = can(me.scopes, "watch");
  const home = answer ? "/" : review ? "/review" : watch ? "/record" : null;
  useAppBadge(answer, review);
  const deck = useDeck();
  useVisualViewport(deck);

  const routes = (
    <Crash key={path}>
      <Switch>
        {answer && <Route path="/" component={QueuePage} />}
        {review && <Route path="/review" component={ReviewPage} />}
        {watch && <Route path="/record" component={RecordPage} />}
        {watch && (
          <Route path="/record/:id">{(params) => <RecordAskPage id={Number(params.id)} />}</Route>
        )}
        {(watch || answer || review) && (
          <Route path="/settings">
            <SettingsPage />
          </Route>
        )}
        {(watch || answer || review) && (
          <Route path="/settings/:part">{(params) => <SettingsPage part={params.part} />}</Route>
        )}
        <Route path="/p/:id">
          {(params) =>
            deck ? (
              <DeckPage title={pages.find((page) => page.id === params.id)?.name ?? "Plugin"}>
                <PluginPanels slot="page" panelId={params.id} />
              </DeckPage>
            ) : (
              <PluginPanels slot="page" panelId={params.id} />
            )
          }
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
    </Crash>
  );

  if (deck) {
    // The deck fills what is visible (the visual viewport, above any keyboard)
    // and keeps clear of the notch; the bottom of each screen pads itself for
    // the home indicator, so its surface runs to the edge.
    return (
      <div className="fixed inset-x-0 top-[var(--vv-top,0px)] flex h-[var(--vv-height,100dvh)] flex-col overflow-hidden overscroll-none bg-background pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
        <main className="flex min-h-0 flex-1 flex-col">{routes}</main>
        <MenuSheet me={me} pages={pages} />
      </div>
    );
  }

  return (
    // The installed app draws under the notch and the home indicator
    // (viewport-fit=cover), so the frame keeps clear of them.
    <div className="flex min-h-full flex-col pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:h-full">
      <TopBar me={me} pages={pages} />
      <main className="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom)] md:overflow-auto">
        {routes}
      </main>
    </div>
  );
}

/** A deck page with a plain top bar and a body that scrolls. */
export function DeckPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <PlainTop title={title} />
      <div className="min-h-0 flex-1 overflow-y-auto pb-[var(--deck-bottom)]">{children}</div>
    </>
  );
}

function TopBar({ me, pages }: { me: Me; pages: { id: string; name: string }[] }) {
  const [location] = useLocation();
  const updated = useUpdateReady();
  const links = [
    can(me.scopes, "answer") && { href: "/", label: "Queue" },
    can(me.scopes, "review") && { href: "/review", label: "Second look" },
    can(me.scopes, "watch") && { href: "/record", label: "Record" },
    ...pages.map((page) => ({ href: `/p/${page.id}`, label: page.name })),
    (can(me.scopes, "watch") || can(me.scopes, "answer") || can(me.scopes, "review")) && {
      href: "/settings",
      label: "Settings",
    },
  ].filter((link): link is { href: string; label: string } => !!link);
  const active = (href: string) => (href === "/" ? location === "/" : location.startsWith(href));

  return (
    <nav className="box-content flex h-10 shrink-0 items-center gap-1 overflow-x-auto border-b border-line bg-surface px-2 pt-[env(safe-area-inset-top)] text-sm md:px-4">
      <span className="mr-3 px-2 font-medium tracking-tight">showby</span>
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          className={cn(
            "flex h-10 shrink-0 items-center border-b-2 px-2.5",
            active(link.href)
              ? "border-foreground text-foreground"
              : "border-transparent text-dim hover:text-foreground",
          )}
        >
          {link.label}
        </Link>
      ))}
      <span className="ml-auto flex shrink-0 items-center gap-3 pl-3 text-xs text-dim">
        {can(me.scopes, "watch") && <ProjectsControl me={me} />}
        {mock && <span>sample data</span>}
        {updated && (
          <button
            type="button"
            className="text-foreground hover:underline"
            onClick={() => window.location.reload()}
          >
            New version: reload
          </button>
        )}
        {!me.open && (
          <Link href="/settings/devices" className="hover:text-foreground">
            {me.session?.label ?? "This device"}
          </Link>
        )}
      </span>
    </nav>
  );
}

/** A bug on one screen says so instead of blanking the whole page. */
class Crash extends Component<{ children: React.ReactNode }, { error: unknown }> {
  override state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    return (
      <Plain title="This screen stopped working">
        <p className="text-dim">{describe(this.state.error).message}</p>
        <Button variant="outline" className="h-9 self-start" onClick={() => location.reload()}>
          Reload
        </Button>
      </Plain>
    );
  }
}
