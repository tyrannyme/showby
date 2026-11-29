// Settings: this device, then the pace numbers, held lanes, tokens, themes and
// plugins. Only an admin may change those; anyone who may watch can read them.
// Anyone who answers or reviews may set up this device without watching.
import { type Me, Scope, type Settings, type Theme, type Token } from "@showby/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { PlainTop } from "@/components/deck";
import { Group, Row, Section } from "@/components/rows";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DeckDevices, DevicesSection, EndControl, useDevices } from "@/components/devices";
import { ThisDevice } from "@/components/this-device";
import { installState } from "@/lib/device";
import { sendTest, turnOff, turnOn, usePushDevices, usePushState } from "@/lib/push";
import { install, isIosDevice, isStandalone, useInstallPrompt } from "@/lib/pwa";
import { useDeck } from "@/lib/use-layout";
import { client } from "@/lib/client";
import { can, describe, keys, queryClient, useMe, useSettings, useThemes } from "@/lib/data";
import { relative } from "@/lib/format";
import {
  belowOf,
  endingQuestion,
  endsDevice,
  makerWords,
  stateOf,
  thrownOutMaker,
} from "@/lib/pairing";
import {
  BUILTIN_THEMES,
  guessScheme,
  parseThemeText,
  themeId,
  themeProperties,
  type Scheme,
} from "@/lib/themes";
import { activeTheme } from "@/lib/themes";
import { setPreviewTheme } from "@/lib/use-theme";
import { usePluginStatus } from "@/plugins";
import { EmptySection } from "@/components/empty-settings";

function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  const { message, hint } = describe(error);
  return (
    <p className="text-xs text-danger">
      {message} {hint}
    </p>
  );
}

/** The parts of Settings the deck opens as pages of their own. */
const PARTS = {
  devices: "Devices",
  device: "Notifications",
  pace: "Pace and held lanes",
  themes: "Themes",
  empty: "Empty queue",
  tokens: "Tokens",
  plugins: "Plugins",
} as const;
type Part = keyof typeof PARTS;

export function SettingsPage({ part }: { part?: string }) {
  const me = useMe();
  const deck = useDeck();
  const admin = can(me.data?.scopes, "admin");
  const watch = can(me.data?.scopes, "watch");
  const notified = can(me.data?.scopes, "answer") || can(me.data?.scopes, "review");
  const answers = can(me.data?.scopes, "answer");
  if (deck) {
    if (part && part in PARTS) {
      const which = part as Part;
      if (which === "devices") {
        return (
          <>
            <PlainTop title={PARTS.devices} back="/settings" />
            <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(1.5rem+var(--deck-bottom))]">
              {me.data && !me.data.open && <DeckDevices me={me.data} />}
            </div>
          </>
        );
      }
      return (
        <>
          <PlainTop title={PARTS[which]} back="/settings" />
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-[calc(1.5rem+var(--deck-bottom))] pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_input]:min-h-11 pointer-coarse:[&_select]:min-h-11">
            <div className="flex flex-col gap-8">
              {which === "device" && notified && <ThisDevice admin={admin} />}
              {which === "pace" && watch && <PaceSection admin={admin} />}
              {which === "themes" && watch && <ThemesSection admin={admin} />}
              {which === "empty" && (watch || answers) && <EmptySection canChange={answers} />}
              {which === "tokens" && admin && me.data && <TokensSection me={me.data} deck />}
              {which === "plugins" && watch && <PluginsSection admin={admin} />}
            </div>
          </div>
        </>
      );
    }
    return <DeckSettings admin={admin} watch={watch} notified={notified} open={!!me.data?.open} />;
  }
  return (
    <>
      <PlainTop title="Settings" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-6 md:px-6">
          {notified && <ThisDevice admin={admin} />}
          {me.data && !me.data.open && <DevicesSection me={me.data} focus={part === "devices"} />}
          {watch && !admin && (
            <p className="text-dim">
              You can read these settings. Changing them needs an admin token.
            </p>
          )}
          {watch && (
            <>
              <PaceSection admin={admin} />
              <ThemesSection admin={admin} />
              <Section
                title="Empty queue"
                note="A picture and your own words for when nothing waits. It never shows behind a take."
              >
                <EmptySection canChange={answers} />
              </Section>
              {admin && me.data && <TokensSection me={me.data} deck={false} />}
              <PluginsSection admin={admin} />
            </>
          )}
        </div>
      </div>
    </>
  );
}

const NUMBERS: {
  label: string;
  note: string;
  get: (s: Settings) => number;
  set: (s: Settings, v: number) => Settings;
}[] = [
  {
    label: "Window",
    note: "seconds of price in front of you at once",
    get: (s) => s.windowSeconds,
    set: (s, v) => ({ ...s, windowSeconds: v }),
  },
  {
    label: "Lane front",
    note: "open asks a lane may have in front",
    get: (s) => s.laneFront,
    set: (s, v) => ({ ...s, laneFront: v }),
  },
  {
    label: "Lane waiting",
    note: "asks a lane may have waiting behind",
    get: (s) => s.laneWaiting,
    set: (s, v) => ({ ...s, laneWaiting: v }),
  },
  {
    label: "Not now",
    note: "minutes an ask is put back for",
    get: (s) => s.notNowMinutes,
    set: (s, v) => ({ ...s, notNowMinutes: v }),
  },
  {
    label: "Clip extra",
    note: "seconds added to a clip's length",
    get: (s) => s.price.clipExtra,
    set: (s, v) => ({ ...s, price: { ...s.price, clipExtra: v } }),
  },
  {
    label: "Sound extra",
    note: "seconds added to a sound's length",
    get: (s) => s.price.soundExtra,
    set: (s, v) => ({ ...s, price: { ...s.price, soundExtra: v } }),
  },
  {
    label: "Picture",
    note: "seconds per picture",
    get: (s) => s.price.picture,
    set: (s, v) => ({ ...s, price: { ...s.price, picture: v } }),
  },
  {
    label: "Page",
    note: "seconds per page",
    get: (s) => s.price.page,
    set: (s, v) => ({ ...s, price: { ...s.price, page: v } }),
  },
  {
    label: "Unknown",
    note: "seconds when a length is not known",
    get: (s) => s.price.unknown,
    set: (s, v) => ({ ...s, price: { ...s.price, unknown: v } }),
  },
];

function PaceSection({ admin }: { admin: boolean }) {
  const settings = useSettings();
  const [draft, setDraft] = useState<Settings | null>(null);
  const [lane, setLane] = useState("");
  const value = draft ?? settings.data;
  const save = useMutation({
    mutationFn: (next: Settings) =>
      client.putSettings({
        windowSeconds: next.windowSeconds,
        laneFront: next.laneFront,
        laneWaiting: next.laneWaiting,
        notNowMinutes: next.notNowMinutes,
        price: next.price,
        heldLanes: next.heldLanes,
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(keys.settings, saved);
      setDraft(null);
    },
  });
  if (!value) return null;
  const change = (next: Settings) => setDraft(next);
  const addLane = () => {
    const pattern = lane.trim();
    if (!pattern || value.heldLanes.includes(pattern)) return;
    change({ ...value, heldLanes: [...value.heldLanes, pattern] });
    setLane("");
  };

  return (
    <>
      <Section title="Pace" note="How much is in front of you, and what each ask costs.">
        <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
          {NUMBERS.map((field) => (
            <label key={field.label} className="flex items-center gap-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <span>{field.label}</span>
                <span className="text-xs text-dim">{field.note}</span>
              </span>
              <Input
                type="number"
                min={0}
                step="any"
                disabled={!admin}
                value={field.get(value)}
                onChange={(event) => change(field.set(value, Number(event.target.value)))}
                className="h-9 w-24 text-right font-mono tabular"
              />
            </label>
          ))}
        </div>
      </Section>
      <Section
        title="Held lanes"
        note="Asks from these lanes wait for a second look first. A pattern matches <project>/<lane>, and * matches any run of characters: game/* holds the whole game project, game/art* some of its lanes."
      >
        <ul className="flex flex-col gap-1">
          {value.heldLanes.length === 0 && <li className="text-dim">No lanes are held.</li>}
          {value.heldLanes.map((pattern) => (
            <li key={pattern} className="flex items-center gap-3">
              <span className="font-mono">{pattern}</span>
              {admin && (
                <button
                  type="button"
                  className="text-xs text-dim hover:text-foreground"
                  onClick={() =>
                    change({ ...value, heldLanes: value.heldLanes.filter((p) => p !== pattern) })
                  }
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
        {admin && (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              addLane();
            }}
          >
            <Input
              value={lane}
              onChange={(event) => setLane(event.target.value)}
              placeholder="game/*"
              aria-label="Project and lane pattern"
              className="h-9 max-w-64 font-mono"
            />
            <Button type="submit" variant="outline" className="h-9">
              Hold this lane
            </Button>
          </form>
        )}
      </Section>
      {admin && (
        <div className="flex items-center gap-3">
          <Button
            disabled={!draft || save.isPending}
            onClick={() => draft && save.mutate(draft)}
            className="h-9"
          >
            {save.isPending ? "Saving…" : "Save pace and held lanes"}
          </Button>
          {draft && (
            <Button variant="ghost" className="h-9" onClick={() => setDraft(null)}>
              Undo changes
            </Button>
          )}
          {save.isSuccess && !draft && <span className="text-xs text-dim">Saved.</span>}
          <Problem error={save.error} />
        </div>
      )}
    </>
  );
}

function ThemesSection({ admin }: { admin: boolean }) {
  const settings = useSettings();
  const themes = useThemes();
  const all: Theme[] = [
    ...BUILTIN_THEMES.filter((builtin) => !themes.data?.some((theme) => theme.id === builtin.id)),
    ...(themes.data ?? []),
  ];
  const choice = settings.data?.theme;
  const setChoice = useMutation({
    mutationFn: (theme: Settings["theme"]) => client.putSettings({ theme }),
    onSuccess: (saved) => queryClient.setQueryData(keys.settings, saved),
  });
  const remove = useMutation({
    mutationFn: (id: string) => client.deleteTheme({ id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.themes }),
  });

  return (
    <Section title="Themes" note="Colours, type and spacing. A theme never changes the layout.">
      {choice && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs text-dim">
            Follow
            <select
              disabled={!admin}
              value={choice.follow}
              onChange={(event) =>
                setChoice.mutate({
                  ...choice,
                  follow: event.target.value as Settings["theme"]["follow"],
                })
              }
              className="h-9 rounded-md border border-line bg-raised px-2 text-sm text-foreground"
            >
              <option value="system">the system</option>
              <option value="light">always light</option>
              <option value="dark">always dark</option>
            </select>
          </label>
          {(["light", "dark"] as const).map((scheme) => (
            <label key={scheme} className="flex flex-col gap-1 text-xs text-dim">
              {scheme === "light" ? "Light theme" : "Dark theme"}
              <select
                disabled={!admin}
                value={choice[scheme]}
                onChange={(event) => setChoice.mutate({ ...choice, [scheme]: event.target.value })}
                className="h-9 rounded-md border border-line bg-raised px-2 text-sm text-foreground"
              >
                {all.map((theme) => (
                  <option key={theme.id} value={theme.id}>
                    {theme.name}
                    {theme.scheme !== scheme ? ` (${theme.scheme})` : ""}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      <Problem error={setChoice.error} />
      <ul className="flex flex-col divide-y divide-line border-y border-line">
        {all.map((theme) => (
          <li key={theme.id} className="flex items-center gap-3 py-2">
            <Swatches theme={theme} />
            <span>{theme.name}</span>
            <span className="font-mono text-xs text-dim">{theme.id}</span>
            <span className="text-xs text-dim">{theme.scheme}</span>
            {theme.builtin ? (
              <span className="ml-auto text-xs text-dim">built in</span>
            ) : (
              admin && (
                <button
                  type="button"
                  className="ml-auto text-xs text-dim hover:text-danger"
                  onClick={() => remove.mutate(theme.id)}
                >
                  Delete
                </button>
              )
            )}
          </li>
        ))}
      </ul>
      <Problem error={remove.error} />
      {admin && <AddTheme />}
    </Section>
  );
}

function Swatches({ theme }: { theme: Theme }) {
  const tokens = themeProperties(theme.tokens);
  const base =
    theme.scheme === "dark"
      ? { bg: "#181818", fg: "#e8e8e8", key: "#f0b429" }
      : { bg: "#ededed", fg: "#161616", key: "#b25f00" };
  const colours = [
    tokens["--background"] ?? base.bg,
    tokens["--foreground"] ?? base.fg,
    tokens["--accent"] ?? base.key,
  ];
  return (
    <span className="flex overflow-hidden rounded-sm border border-line">
      {colours.map((colour, i) => (
        <span key={i} className="size-4" style={{ background: colour }} />
      ))}
    </span>
  );
}

/** The theme a pasted text describes, or null when it has no tokens the page uses. */
function pastedTheme(text: string, name: string, scheme: "auto" | Scheme): Theme | null {
  const parsed = parseThemeText(text);
  const themeName = name.trim() || parsed.name || "My theme";
  const tokens = Object.fromEntries(
    Object.entries(themeProperties(parsed.tokens)).map(([key, value]) => [key.slice(2), value]),
  );
  if (Object.keys(tokens).length === 0) return null;
  return {
    id: parsed.id ?? themeId(themeName),
    name: themeName,
    scheme: scheme === "auto" ? (parsed.scheme ?? guessScheme(tokens)) : scheme,
    tokens,
  };
}

function AddTheme() {
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [scheme, setScheme] = useState<"auto" | Scheme>("auto");
  const [previewing, setPreviewing] = useState(false);
  let draft: Theme | null = null;
  try {
    draft = text.trim() ? pastedTheme(text, name, scheme) : null;
  } catch {
    // Half-pasted JSON; nothing to preview yet.
  }
  const draftKey = draft ? JSON.stringify(draft) : "";
  useEffect(() => {
    setPreviewTheme(previewing && draftKey ? (JSON.parse(draftKey) as Theme) : null);
  }, [previewing, draftKey]);
  useEffect(() => () => setPreviewTheme(null), []);
  const add = useMutation({
    mutationFn: async () => {
      const theme = pastedTheme(text, name, scheme);
      if (!theme) {
        throw new Error(
          "No theme tokens found. Paste JSON or CSS custom properties such as --background: #111;",
        );
      }
      return client.putTheme(theme);
    },
    onSuccess: () => {
      setName("");
      setText("");
      setPreviewing(false);
      void queryClient.invalidateQueries({ queryKey: keys.themes });
    },
  });
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate();
      }}
    >
      <h3 className="text-sm">Add a theme</h3>
      <div className="flex flex-wrap gap-2">
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Name"
          className="h-9 max-w-56"
        />
        <select
          value={scheme}
          onChange={(event) => setScheme(event.target.value as typeof scheme)}
          className="h-9 rounded-md border border-line bg-raised px-2 text-sm"
        >
          <option value="auto">scheme from the colours</option>
          <option value="dark">dark</option>
          <option value="light">light</option>
        </select>
        <label className="flex h-9 cursor-pointer items-center rounded-md border border-line px-3 text-sm hover:border-dim">
          Upload a file
          <input
            type="file"
            accept=".json,.css,application/json,text/css"
            className="sr-only"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              setText(await file.text());
              if (!name) setName(file.name.replace(/\.(json|css)$/i, ""));
            }}
          />
        </label>
      </div>
      <Textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={
          '{ "background": "#101010", "accent": "#7cc4fa" }\nor\n--background: #101010;\n--accent: #7cc4fa;'
        }
        className="min-h-28 font-mono text-xs"
      />
      <p className="text-xs text-dim">
        Tokens the page does not use are ignored; ones you leave out come from the built-in theme of
        the same scheme. See THEMES.md for the names.
      </p>
      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="outline"
          className="h-9"
          disabled={!text.trim() || add.isPending}
        >
          Add theme
        </Button>
        <label className="flex items-center gap-2 text-sm text-dim">
          <Checkbox
            checked={previewing}
            disabled={!draft}
            onCheckedChange={(checked) => setPreviewing(checked)}
          />
          Preview on this page
        </label>
        <Problem error={add.error} />
      </div>
    </form>
  );
}

function TokensSection({ me, deck }: { me: Me; deck: boolean }) {
  const tokens = useQuery({
    queryKey: keys.tokens,
    queryFn: async () => (await client.listTokens()).tokens,
  });
  // Sessions and passkeys too, to say what a revoke takes with it; open mode has none.
  const { rows } = useDevices(!me.open);
  const tree = { ...rows, tokens: tokens.data ?? [] };
  // A token holds no more than the device that makes it, so only those scopes are offered.
  const offered = Scope.options.filter((scope) => me.scopes.includes(scope));
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Scope[]>(() => offered.filter((scope) => scope === "ask"));
  const [said, setSaid] = useState<string | null>(null);
  const [project, setProject] = useState("");
  const [lane, setLane] = useState("");
  const [secret, setSecret] = useState<{ token: Token; secret: string } | null>(null);
  const create = useMutation({
    mutationFn: () =>
      client.createToken({
        name: name.trim(),
        scopes,
        project: project.trim() || undefined,
        lane: lane.trim() || undefined,
      }),
    onSuccess: (made) => {
      setSecret(made);
      setName("");
      setProject("");
      setLane("");
      void queryClient.invalidateQueries({ queryKey: keys.tokens });
    },
  });

  return (
    <Section
      title="Tokens"
      note="Each agent, reviewer or device gets its own token. A token can be limited to a project and to lanes within it."
    >
      <ul className="flex flex-col divide-y divide-line border-y border-line">
        {tokens.data?.length === 0 && <li className="py-2 text-dim">No tokens yet.</li>}
        {tokens.data?.map((token) => {
          const node = { kind: "token", id: token.id } as const;
          const below = belowOf(node, tree);
          const maker = makerWords(token.madeBy);
          return (
            <li key={token.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="flex min-w-0 flex-1 basis-56 flex-col">
                <span className="flex flex-wrap items-baseline gap-x-3">
                  <span>{token.name}</span>
                  <span className="font-mono text-xs">{token.scopes.join(" ")}</span>
                  <TokenLimits token={token} />
                </span>
                <span className="text-xs text-dim">
                  {maker ? `made ${maker}, ` : "made "}
                  {relative(token.createdAt)}
                  {token.lastUsedAt ? `, used ${relative(token.lastUsedAt)}` : ", never used"}
                  {(token.descendants ?? 0) > 0 && ` · ${token.descendants} made with it`}
                </span>
              </span>
              <EndControl
                what="token"
                deck={deck}
                action="Revoke"
                question={endingQuestion(
                  "token",
                  token,
                  endsDevice(node, me.session?.id, tree),
                  below,
                )}
                below={below}
                run={() => client.revokeToken({ id: token.id })}
                onEnded={setSaid}
              />
            </li>
          );
        })}
      </ul>
      {said && (
        <p role="status" className="text-xs text-dim">
          {said}
        </p>
      )}
      <Problem error={tokens.error} />
      {secret && (
        <div className="flex flex-col gap-2 rounded-md border border-key p-3">
          <p>
            The secret for <span className="font-medium">{secret.token.name}</span>. It is shown
            once; copy it now.
          </p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-sm bg-stage px-2 py-1.5 font-mono text-sm">
              {secret.secret}
            </code>
            <Button
              variant="outline"
              className="h-9"
              onClick={() => void navigator.clipboard?.writeText(secret.secret)}
            >
              Copy
            </Button>
            <Button variant="ghost" className="h-9" onClick={() => setSecret(null)}>
              Done
            </Button>
          </div>
        </div>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && scopes.length > 0) create.mutate();
        }}
      >
        <h3 className="text-sm">New token</h3>
        <div className="flex flex-wrap gap-2">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Name, such as laptop agents"
            className="h-9 max-w-64"
          />
          <Input
            value={project}
            onChange={(event) => setProject(event.target.value)}
            placeholder="Project pattern"
            aria-label="Project pattern"
            className="h-9 max-w-56 font-mono"
          />
          <Input
            value={lane}
            onChange={(event) => setLane(event.target.value)}
            placeholder="Lane pattern"
            aria-label="Lane pattern"
            className="h-9 max-w-56 font-mono"
          />
        </div>
        <p className="text-xs text-dim">
          Both patterns are optional, and * matches any run. A token limited to a project can only
          ask and read answers there.
        </p>
        <div className="flex flex-wrap gap-4">
          {offered.map((scope) => (
            <label key={scope} className="flex items-center gap-2">
              <Checkbox
                checked={scopes.includes(scope)}
                onCheckedChange={(checked) =>
                  setScopes((current) =>
                    checked ? [...current, scope] : current.filter((s) => s !== scope),
                  )
                }
              />
              <span className="font-mono text-sm">{scope}</span>
            </label>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <Button
            type="submit"
            variant="outline"
            className="h-9"
            disabled={!name.trim() || scopes.length === 0 || create.isPending}
          >
            Make token
          </Button>
          <Problem error={create.error} />
        </div>
      </form>
    </Section>
  );
}

/** Where a token may ask: its project and lane patterns, or everywhere. */
function TokenLimits({ token }: { token: Token }) {
  if (!token.project && !token.lane) {
    return token.scopes.includes("ask") ? (
      <span className="text-xs text-dim">any project</span>
    ) : null;
  }
  return (
    <span className="font-mono text-xs text-dim">
      {token.project ?? "*"}/{token.lane ?? "*"}
    </span>
  );
}

function PluginsSection({ admin }: { admin: boolean }) {
  const plugins = useQuery({
    queryKey: keys.plugins,
    queryFn: async () => (await client.listPlugins()).plugins,
  });
  const toggle = useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) => client.setPluginEnabled(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.plugins }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => client.deletePlugin({ id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.plugins }),
  });
  const statuses = usePluginStatus();
  const [confirm, setConfirm] = useState<string | null>(null);
  useEffect(() => {
    if (!confirm) return;
    const timer = setTimeout(() => setConfirm(null), 4000);
    return () => clearTimeout(timer);
  }, [confirm]);

  return (
    <Section
      title="Plugins"
      note="Only plugins you turn on run on this page. If one fails, its asks fall back to the plain view."
    >
      <ul className="flex flex-col divide-y divide-line border-y border-line">
        {plugins.data?.length === 0 && <li className="py-2 text-dim">No plugins installed.</li>}
        {plugins.data?.map(({ manifest, enabled, madeBy }) => (
          <li key={manifest.id} className="flex items-start gap-3 py-2.5">
            <Switch
              checked={enabled}
              disabled={!admin || toggle.isPending}
              onCheckedChange={(checked) => toggle.mutate({ id: manifest.id, enabled: checked })}
              aria-label={`Turn ${manifest.name} ${enabled ? "off" : "on"}`}
              className="mt-0.5"
            />
            <div className="flex min-w-0 flex-1 flex-col">
              <span>
                {manifest.name}{" "}
                <span className="font-mono text-xs text-dim">
                  {manifest.id} {manifest.version}
                </span>
              </span>
              {manifest.description && (
                <span className="text-xs text-dim">{manifest.description}</span>
              )}
              <span className="text-xs text-dim">
                {[
                  manifest.kinds?.length &&
                    `${manifest.kinds.length} kind${manifest.kinds.length > 1 ? "s" : ""}`,
                  manifest.controls?.length &&
                    `${manifest.controls.length} control${manifest.controls.length > 1 ? "s" : ""}`,
                  manifest.panels?.length &&
                    `${manifest.panels.length} panel${manifest.panels.length > 1 ? "s" : ""}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              <PluginMaker enabled={enabled} madeBy={madeBy} />
              {enabled &&
                statuses.map(
                  (status) =>
                    status.id === manifest.id &&
                    status.state === "failed" && (
                      <span key={status.id} className="text-xs text-danger" role="status">
                        Failed on this page, so its asks show the plain view: {status.error}
                      </span>
                    ),
                )}
            </div>
            {admin && (
              <button
                type="button"
                className="text-xs text-dim hover:text-danger"
                onClick={() =>
                  confirm === manifest.id ? remove.mutate(manifest.id) : setConfirm(manifest.id)
                }
              >
                {confirm === manifest.id ? "Remove for good?" : "Remove"}
              </button>
            )}
          </li>
        ))}
      </ul>
      <Problem error={plugins.error ?? toggle.error ?? remove.error} />
      <p className="text-xs text-dim">
        Install a plugin from its folder with the command line:{" "}
        <code className="rounded-sm bg-raised px-1.5 py-0.5 font-mono text-foreground">
          showby plugin add ./my-plugin
        </code>
      </p>
    </Section>
  );
}

/**
 * Who installed or last changed a plugin, when the server says. A plugin left
 * off after that device was thrown out says so; only a device maker tells
 * this apart, so a token or passkey maker is just named.
 */
function PluginMaker({ enabled, madeBy }: { enabled: boolean; madeBy: unknown }) {
  const thrown = thrownOutMaker(madeBy);
  if (!enabled && thrown) {
    return (
      <span className="text-xs text-danger">
        Off: {thrown}, which installed or last changed it, was thrown out. Turn it on again only if
        you trust it.
      </span>
    );
  }
  const maker = makerWords(madeBy);
  return maker ? <span className="text-xs text-dim">installed or changed {maker}</span> : null;
}

// ---------------------------------------------------------------- the deck (phones)

/** Short words for where notifications stand, when they cannot simply be switched. */
const STATE_HINT: Record<string, string> = {
  insecure: "Need a secure (HTTPS) address",
  "install-first": "Install Showby first",
  unsupported: "Not in this browser",
  blocked: "Blocked in this browser",
};

/** Settings on a phone: grouped rows, this device first (N1); each part opens its own page. */
function DeckSettings({
  admin,
  watch,
  notified,
  open,
}: {
  admin: boolean;
  watch: boolean;
  notified: boolean;
  open: boolean;
}) {
  const me = useMe();
  const answers = can(me.data?.scopes, "answer");
  const settings = useSettings(watch);
  const themes = useThemes(watch);
  const plugins = useQuery({
    queryKey: keys.plugins,
    queryFn: async () => (await client.listPlugins()).plugins,
    enabled: watch,
  });
  const tokens = useQuery({
    queryKey: keys.tokens,
    queryFn: async () => (await client.listTokens()).tokens,
    enabled: admin,
  });
  const push = usePushState();
  const devices = usePushDevices(notified);
  const prompt = useInstallPrompt();
  const installing = installState({
    standalone: isStandalone(),
    prompt: !!prompt,
    ios: isIosDevice(),
  });
  const on = useMutation({ mutationFn: turnOn });
  const off = useMutation({ mutationFn: turnOff });
  const test = useMutation({ mutationFn: sendTest });
  const problem = on.error ?? off.error ?? test.error;
  const s = settings.data;
  const all = [
    ...BUILTIN_THEMES.filter((builtin) => !themes.data?.some((theme) => theme.id === builtin.id)),
    ...(themes.data ?? []),
  ];
  const nameOf = (id: string) => all.find((theme) => theme.id === id)?.name ?? id;
  const dark =
    typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

  return (
    <>
      <PlainTop title="Settings" />
      <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(1.5rem+var(--deck-bottom))]">
        {notified && (
          <Group title="This device">
            {push.data === "on" || push.data === "off" ? (
              <Row
                name="Notifications"
                hint={answers ? "When asks arrive in front of you" : "When asks are held for you"}
                control={
                  <Switch
                    size="lg"
                    checked={push.data === "on"}
                    disabled={on.isPending || off.isPending}
                    onCheckedChange={(checked) => (checked ? on.mutate() : off.mutate())}
                  />
                }
              />
            ) : (
              <Row
                name="Notifications"
                hint={push.data ? STATE_HINT[push.data] : "Checking this device…"}
                href="/settings/device"
              />
            )}
            {push.data === "on" && (
              <Row
                name="Send a test"
                onClick={() => test.mutate()}
                control={
                  <span className="text-[15px]">
                    {test.isPending ? "Sending…" : test.data === true ? "Sent" : "Send"}
                  </span>
                }
              />
            )}
            {installing === "prompt" && (
              <Row
                name="Install Showby"
                hint="Opens like an app, and works offline"
                onClick={() => void install()}
                control={<span className="text-[15px]">Install</span>}
              />
            )}
            <Row
              name="Notified devices"
              hint="Every device with notifications"
              value={devices.data?.length ?? "–"}
              href="/settings/device"
            />
          </Group>
        )}
        {problem ? (
          <p className="px-4 pt-2 text-sm text-danger">
            {describe(problem).message} {describe(problem).hint}
          </p>
        ) : null}
        {test.data === false && (
          <p className="px-4 pt-2 text-sm text-danger">
            The push service refused it. Turn notifications off and on again.
          </p>
        )}
        {!open && me.data && <DeckSigningIn me={me.data} admin={admin} />}
        {watch && s && (
          <>
            <Group title="Pace">
              <Row
                name="Window"
                hint="Price in front of you at once"
                value={`${s.windowSeconds} s`}
                href="/settings/pace"
              />
              <Row
                name="Not now"
                hint="How long an ask is put back for"
                value={`${s.notNowMinutes} min`}
                href="/settings/pace"
              />
              <Row
                name="Per lane"
                hint="In front, and waiting behind"
                value={`${s.laneFront} + ${s.laneWaiting}`}
                href="/settings/pace"
              />
            </Group>
            <Group title="Look">
              <Row
                name="Theme"
                hint={
                  s.theme.follow === "system"
                    ? `Follows the system: ${nameOf(s.theme.dark)}, ${nameOf(s.theme.light)}`
                    : s.theme.follow === "dark"
                      ? "Always dark"
                      : "Always light"
                }
                value={
                  <span className="font-sans">
                    {activeTheme(s.theme, themes.data ?? [], dark).name}
                  </span>
                }
                href="/settings/themes"
              />
              <Row
                name="Empty queue"
                hint="A picture and your words for when nothing waits"
                href="/settings/empty"
              />
              <Row
                name="Plugins"
                value={`${plugins.data?.filter((plugin) => plugin.enabled).length ?? 0} on`}
                href="/settings/plugins"
              />
            </Group>
          </>
        )}
        <Group title="Showby">
          {watch && s && <Row name="Held lanes" value={s.heldLanes.length} href="/settings/pace" />}
          {admin && (
            <Row name="Tokens" value={tokens.data?.length ?? "–"} href="/settings/tokens" />
          )}
          {open && <Row name="On this machine" hint="No sign-in needed here" />}
        </Group>
        {watch && !admin && (
          <p className="px-4 pt-3 text-[13px] text-dim">
            You can read these settings. Changing them needs an admin token.
          </p>
        )}
      </div>
    </>
  );
}

/** The deck's way into Devices: this device, signing in another, passkeys, every device. */
function DeckSigningIn({ me, admin }: { me: Me; admin: boolean }) {
  const sessions = useQuery({
    queryKey: keys.sessions,
    queryFn: async () => (await client.listSessions()).sessions,
    enabled: admin,
  });
  const passkeys = useQuery({
    queryKey: keys.passkeys,
    queryFn: async () => (await client.listPasskeys()).passkeys,
    enabled: admin,
  });
  const pairs = can(me.scopes, "answer") || can(me.scopes, "review");
  const live = sessions.data?.filter((row) => stateOf(row) === "live").length;
  return (
    <Group title="Signing in">
      <Row
        name={me.session?.label ?? "This device"}
        hint="This device: rename it or sign it out"
        href="/settings/devices"
      />
      {pairs && (
        <Row
          name="Sign in another device"
          hint="With a QR code or a short code"
          href="/settings/devices"
        />
      )}
      {admin && (
        <Row name="Passkeys" value={passkeys.data?.length ?? "–"} href="/settings/devices" />
      )}
      {admin && <Row name="Signed-in devices" value={live ?? "–"} href="/settings/devices" />}
      <Row
        name="Sign out"
        hint="Other devices stay signed in"
        danger
        onClick={async () => {
          await client.signOut().catch(() => {});
          window.location.assign("/");
        }}
      />
    </Group>
  );
}
