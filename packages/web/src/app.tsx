// The frame: who is signed in, what they may see, thin navigation at the top,
// and the routes.
import { badgeCount, ShowbyError, type Me } from "@showby/protocol";
import { cn } from "cn";
import { useQuery } from "@tanstack/react-query";
import { Component, useEffect, useState } from "react";
import { Link, Redirect, Route, Switch, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PluginPanels, usePluginPages } from "@/plugins";
import { client, mock } from "@/lib/client";
import { can, describe, keys, queryClient, useLive, useMe } from "@/lib/data";
import { setBadge, useUpdateReady } from "@/lib/pwa";
import { useTheme } from "@/lib/use-theme";
import { QueuePage } from "@/pages/queue";
import { RecordAskPage, RecordPage } from "@/pages/record";
import { ReviewPage } from "@/pages/review";
import { SettingsPage } from "@/pages/settings";

export function App() {
  const me = useMe();
  useTheme(can(me.data?.scopes, "watch"));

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

/**
 * Offline, or the server is down. The installed app opens to this from its
 * kept copy of the page (M3), and tries again when the connection returns.
 */
function Unreachable({ error, retry }: { error: unknown; retry: () => void }) {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const back = () => {
      setOnline(true);
      retry();
    };
    const gone = () => setOnline(false);
    addEventListener("online", back);
    addEventListener("offline", gone);
    return () => {
      removeEventListener("online", back);
      removeEventListener("offline", gone);
    };
  }, [retry]);
  const { message, hint } = describe(error);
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

/** The app icon's badge follows what waits for this person while the page is open (N5). */
function useAppBadge(answer: boolean, review: boolean) {
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue(), enabled: answer });
  const held = useQuery({
    queryKey: keys.held,
    queryFn: async () => (await client.held()).asks,
    enabled: review && !answer,
  });
  // The same count a push message carries, so the badge does not jump.
  const scopes = answer ? ["answer"] : review ? ["review"] : [];
  const ready = answer ? queue.data : held.data;
  const count = ready
    ? badgeCount(scopes, {
        window: queue.data?.window.length ?? 0,
        waiting: queue.data?.waiting.count ?? 0,
        held: held.data?.length ?? 0,
      })
    : null;
  useEffect(() => {
    if (count !== null) setBadge(count);
  }, [count]);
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

  return (
    // The installed app draws under the notch and the home indicator
    // (viewport-fit=cover), so the frame keeps clear of them.
    <div className="flex min-h-full flex-col pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:h-full">
      <TopBar me={me} pages={pages} />
      <main className="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom)] md:overflow-auto">
        <Crash key={path}>
          <Switch>
            {answer && <Route path="/" component={QueuePage} />}
            {review && <Route path="/review" component={ReviewPage} />}
            {watch && <Route path="/record" component={RecordPage} />}
            {watch && (
              <Route path="/record/:id">
                {(params) => <RecordAskPage id={Number(params.id)} />}
              </Route>
            )}
            {(watch || answer || review) && <Route path="/settings" component={SettingsPage} />}
            <Route path="/p/:id">
              {(params) => <PluginPanels slot="page" panelId={params.id} />}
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
      </main>
    </div>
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
          <button
            type="button"
            className="hover:text-foreground"
            onClick={async () => {
              await client.signOut().catch(() => {});
              // Start over: the cache, the live socket and loaded plugins all
              // belonged to the token that just left.
              window.location.assign("/");
            }}
          >
            Sign out
          </button>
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

function Plain({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="flex w-full max-w-md flex-col gap-3">
        <h1 className="text-lg font-medium">{title}</h1>
        {children}
      </div>
    </div>
  );
}

function SignIn() {
  const [token, setToken] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Plain title="Sign in to Showby">
      <p className="text-dim">
        This Showby runs away from your own machine, so it needs a token. Paste yours: the person
        token, or one made with <code className="font-mono text-foreground">showby token new</code>.
      </p>
      <form
        className="flex flex-col gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!token.trim()) return;
          setBusy(true);
          setError(null);
          try {
            const me = await client.signIn(token.trim());
            queryClient.setQueryData(keys.me, me);
          } catch (problem) {
            setError(problem);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Input
          type="password"
          autoFocus
          autoComplete="current-password"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          placeholder="sby_…"
          className="h-11 font-mono"
        />
        <Button type="submit" className="h-11" disabled={busy || !token.trim()}>
          {busy ? "Signing in…" : "Sign in"}
        </Button>
        {error !== null && (
          <p className="text-sm text-danger">
            {describe(error).message} {describe(error).hint}
          </p>
        )}
      </form>
    </Plain>
  );
}
