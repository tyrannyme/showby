// Settings, Devices (D1 to D4): this device, signing in another one with a QR
// code, a short code or a link, passkeys, and every signed-in device. Hidden
// in open mode, where nothing signs in.
import { type Me, type Passkey, qr, type Scope, type Session, type Token } from "@showby/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { Check, Copy, Fingerprint, QrCode as QrIcon } from "lucide-react";
import { Collapsible } from "@base-ui/react/collapsible";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Group, Section } from "@/components/rows";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { client, onEvent } from "@/lib/client";
import { can, describe, keys, queryClient } from "@/lib/data";
import { relative } from "@/lib/format";
import { addPasskey, passkeysHere } from "@/lib/passkeys";
import {
  type Below,
  belowOf,
  countdown,
  descendantsOf,
  endingQuestion,
  endsDevice,
  howWords,
  offersSettings,
  pairedLabel,
  pairingScopes,
  qrPath,
  secondsLeft,
  stateOf,
  stateWords,
  stepPairing,
  type ThrownKind,
  throwOutWords,
  viaWords,
} from "@/lib/pairing";
import { passkeyProblem, supportWords } from "@/lib/webauthn";

const QUIET = 4;

/** The sign-in link as a QR code: dark modules on a light tile, with its quiet zone, in every theme. */
export function QrCode({ text, size }: { text: string; size: number }) {
  const matrix = useMemo(() => qr(text), [text]);
  const side = matrix.length + QUIET * 2;
  return (
    <svg
      role="img"
      aria-label="QR code of the sign-in link"
      viewBox={`0 0 ${side} ${side}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      className="shrink-0 rounded-md"
    >
      <rect width={side} height={side} fill="#ffffff" />
      <path d={qrPath(matrix, QUIET)} fill="#000000" />
    </svg>
  );
}

function CopyButton({ text, label, deck }: { text: string; label: string; deck: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      type="button"
      variant="outline"
      aria-label={label}
      className={cn("shrink-0 gap-1.5 bg-raised", deck ? "h-11 px-3.5 text-[15px]" : "h-8 px-2.5")}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(
          () => setCopied(true),
          () => {},
        )
      }
    >
      {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}

function Problem({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null;
  const { message, hint } = describe(error);
  return (
    <p className={cn("error-in text-xs text-danger", className)} role="alert">
      {message} {hint}
    </p>
  );
}

/** Throwing one out can end devices, passkeys and tokens, and switch plugins off. */
const refresh = () => {
  for (const queryKey of [keys.sessions, keys.passkeys, keys.tokens, keys.plugins]) {
    void queryClient.invalidateQueries({ queryKey });
  }
};

/** Everything the page lists that can hang from something: for counting what goes with it. */
export interface TreeRows {
  sessions: Session[];
  passkeys: Passkey[];
  tokens: Token[];
}

// ---------------------------------------------------------------- signing in another device

/**
 * A QR code, a short code and a link that sign in one other device, once,
 * within ten minutes; and the moment it does, its name (D1, D3).
 */
export function PairPanel({ deck, scopes }: { deck: boolean; scopes: readonly Scope[] }) {
  const [state, dispatch] = useReducer(stepPairing, { phase: "idle" });
  const [now, setNow] = useState(() => Date.now());
  const [settings, setSettings] = useState(false);
  // Only the latest start's answer counts: a new code replaces the one before it.
  const latest = useRef(0);
  const waiting = state.phase === "waiting";

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      dispatch({ type: "tick", now: at });
    }, 1000);
    return () => clearInterval(timer);
  }, [waiting]);

  useEffect(
    () =>
      onEvent((event) => {
        const label = pairedLabel(event);
        if (label === null) return;
        dispatch({ type: "paired", label });
        refresh();
      }),
    [],
  );

  const start = (changeSettings = settings) => {
    const mine = ++latest.current;
    dispatch({ type: "start" });
    client.startPairing({ scopes: pairingScopes(scopes, changeSettings) }).then(
      (pairing) => {
        if (mine !== latest.current) return;
        const at = Date.now();
        setNow(at);
        dispatch({ type: "started", pairing, now: at });
      },
      (error: unknown) => mine === latest.current && dispatch({ type: "failed", error }),
    );
  };

  // Off by default; a code already showing is replaced by one that matches.
  const choice = offersSettings(scopes) && (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-3",
        deck ? "-mx-4 min-h-[60px] border-b border-line px-4 py-2" : "self-start",
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn(deck ? "text-base leading-tight" : "text-sm")}>
          Let it change settings too
        </span>
        <span className={cn("text-dim", deck ? "text-[13px]" : "text-xs")}>
          Tokens, plugins, pace and held lanes. Leave off for a phone you only answer on.
        </span>
      </span>
      <Switch
        size={deck ? "lg" : "default"}
        checked={settings}
        disabled={state.phase === "starting"}
        onCheckedChange={(checked) => {
          setSettings(checked);
          if (state.phase === "waiting") start(checked);
        }}
      />
    </label>
  );

  const big = deck ? "h-[52px] w-full rounded-lg text-base" : "h-9 self-start";
  const keyButton = "gap-2 bg-key text-key-foreground hover:bg-key/90";

  if (state.phase === "idle" || state.phase === "starting" || state.phase === "failed") {
    return (
      <div className="flex flex-col gap-2.5">
        <p className={cn("text-dim", deck ? "text-[15px] leading-normal" : "text-sm")}>
          Show a QR code to point the other device's camera at, or a short code to type. Each works
          once, for 10 minutes.
        </p>
        {choice}
        <Button
          className={cn(big, keyButton)}
          disabled={state.phase === "starting"}
          onClick={() => start()}
        >
          <QrIcon className="size-[18px]" />
          {state.phase === "starting" ? "Making a code…" : "Sign in another device"}
        </Button>
        {state.phase === "failed" && <Problem error={state.error} className="text-sm" />}
      </div>
    );
  }

  if (state.phase === "used" || state.phase === "lapsed") {
    const used = state.phase === "used";
    return (
      <div className="flex flex-col gap-2.5">
        <p
          role="status"
          className={cn(
            "flex items-center gap-2",
            deck ? "text-[17px]" : "text-base",
            used ? "rise-in" : "text-dim",
          )}
        >
          {used && <Check className="size-5 shrink-0" />}
          {used ? (
            <span>
              Signed in: <span className="font-medium">{state.label}</span>
            </span>
          ) : (
            "The code ran out unused, so it no longer works."
          )}
        </p>
        {choice}
        <Button variant="outline" className={cn(big, "bg-raised")} onClick={() => start()}>
          {used ? "Sign in another device" : "Make a new code"}
        </Button>
      </div>
    );
  }

  const { pairing } = state;
  const left = secondsLeft(state, now);
  let host = "";
  try {
    host = new URL(pairing.url).host;
  } catch {
    // The link is shown as it came.
  }
  const code = (
    <div className="flex flex-col gap-1">
      <span className={cn("text-dim", deck ? "text-[13px]" : "text-xs")}>
        Or open <span className="font-mono text-foreground">{host}</span> there and type
      </span>
      <div className="flex items-center gap-3">
        <span
          className={cn(
            "font-mono font-medium tracking-[0.08em] tabular",
            deck ? "text-[34px] leading-tight" : "text-3xl",
          )}
        >
          {pairing.code}
        </span>
        <CopyButton text={pairing.code} label="Copy the code" deck={deck} />
      </div>
    </div>
  );
  const link = (
    <div className="flex min-w-0 items-center gap-2">
      <code
        className={cn(
          "min-w-0 flex-1 truncate rounded-sm bg-stage px-2 py-1.5 font-mono text-dim",
          deck ? "text-[13px]" : "text-xs",
        )}
      >
        {pairing.url}
      </code>
      <CopyButton text={pairing.url} label="Copy the link" deck={deck} />
    </div>
  );
  const footer = (
    <div className={cn("flex items-center gap-3 text-dim", deck ? "text-[13px]" : "text-xs")}>
      <span role="timer" aria-live="off">
        Works once · <span className="font-mono text-foreground tabular">{countdown(left)}</span>{" "}
        left
      </span>
      <button
        type="button"
        className={cn("ml-auto hover:text-foreground", deck && "min-h-11 px-2")}
        onClick={() => dispatch({ type: "close" })}
      >
        Cancel
      </button>
    </div>
  );

  if (deck) {
    return (
      <Unfold>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col items-center gap-2">
            <QrCode text={pairing.url} size={232} />
            <span className="text-[13px] text-dim">Point the other device's camera here</span>
          </div>
          {code}
          {link}
          {choice}
          {footer}
        </div>
      </Unfold>
    );
  }
  return (
    <Unfold>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start gap-5">
          <div className="flex flex-col items-center gap-1.5">
            <QrCode text={pairing.url} size={184} />
            <span className="text-xs text-dim">Point its camera here</span>
          </div>
          <div className="flex min-w-0 flex-1 basis-64 flex-col gap-4">
            {code}
            <div className="flex flex-col gap-1">
              <span className="text-xs text-dim">Or send it the link</span>
              {link}
            </div>
            {choice}
            {footer}
          </div>
        </div>
      </div>
    </Unfold>
  );
}

/** What opens to its height as it appears, as the code and QR code do: a fold with nothing to click. */
function Unfold({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(true), []);
  return (
    <Collapsible.Root open={open}>
      <Collapsible.Panel className="fold">{children}</Collapsible.Panel>
    </Collapsible.Root>
  );
}

// ---------------------------------------------------------------- renaming and ending

function RenameField({
  id,
  label,
  deck,
  onDone,
}: {
  /** Absent for this device. */
  id?: number;
  label: string;
  deck: boolean;
  onDone: () => void;
}) {
  const [text, setText] = useState(label);
  const rename = useMutation({
    mutationFn: () => client.renameSession({ id, label: text.trim() }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.me });
      refresh();
      onDone();
    },
  });
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim() && text.trim() !== label) rename.mutate();
        else onDone();
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          value={text}
          maxLength={100}
          aria-label="Device name"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Escape" && onDone()}
          className={cn("min-w-0 flex-1", deck ? "h-11 text-base" : "h-8")}
        />
        <Button
          type="submit"
          variant="outline"
          className={cn("bg-raised", deck ? "h-11" : "h-8")}
          disabled={!text.trim() || rename.isPending}
        >
          Save
        </Button>
        <Button type="button" variant="ghost" className={deck ? "h-11" : "h-8"} onClick={onDone}>
          Cancel
        </Button>
      </div>
      <Problem error={rename.error} />
    </form>
  );
}

/**
 * Throwing something out: at once when it takes nothing with it, or after a
 * question that says how many others go with it.
 */
export function EndControl({
  what,
  question,
  action,
  run,
  below,
  deck,
  onEnded,
}: {
  what: ThrownKind;
  question: string | null;
  action: string;
  run: () => Promise<{ ended: number; pluginsOff: number }>;
  /** What the page lists below it, by kind, counted before it goes. */
  below?: Below;
  deck: boolean;
  /** The row goes once it ends, so the list says what happened. */
  onEnded: (words: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const end = useMutation({
    mutationFn: async () => throwOutWords(what, await run(), below),
    onSuccess: onEnded,
    onSettled: () => {
      setAsking(false);
      refresh();
    },
  });
  const size = deck ? "h-11 text-[15px]" : "h-8";
  if (asking && question) {
    return (
      <div role="alertdialog" className="flex w-full flex-col gap-2">
        <p className={cn(deck ? "text-[15px] leading-normal" : "text-sm")}>{question}</p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            className={cn(size, "border-danger/60 bg-raised text-danger hover:bg-danger/10")}
            disabled={end.isPending}
            onClick={() => end.mutate()}
          >
            {end.isPending ? "Ending…" : action}
          </Button>
          <Button variant="ghost" className={size} onClick={() => setAsking(false)}>
            Keep it
          </Button>
        </div>
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        disabled={end.isPending}
        className={cn(
          "shrink-0 text-dim hover:text-danger",
          deck ? "min-h-11 px-1 text-[15px] text-danger" : "text-xs",
        )}
        onClick={() => (question ? setAsking(true) : end.mutate())}
      >
        {end.isPending ? "Ending…" : action}
      </button>
      <Problem error={end.error} className="basis-full" />
    </>
  );
}

// ---------------------------------------------------------------- this device

function signOutHere() {
  void client
    .signOut()
    .catch(() => {})
    .then(() => window.location.assign("/"));
}

/** This device: its name, how and when it signed in, and signing it out. */
function ThisDevicePart({ me, row, deck }: { me: Me; row?: Session; deck: boolean }) {
  const [renaming, setRenaming] = useState(false);
  const mayRename = can(me.scopes, "answer") || can(me.scopes, "review");
  const label = row?.label ?? me.session?.label ?? "This device";
  const how = row ? `Signed in ${viaWords(row.via)}, ${relative(row.createdAt)}` : null;
  return (
    <div className={cn("flex flex-col", deck ? "gap-0" : "gap-2")}>
      {renaming ? (
        <div className={cn(deck && "px-4 py-2.5")}>
          <RenameField label={label} deck={deck} onDone={() => setRenaming(false)} />
        </div>
      ) : (
        <div
          className={cn(
            "flex items-center gap-3",
            deck && "min-h-[60px] border-b border-line px-4 py-2",
          )}
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className={cn(deck ? "text-base leading-tight" : "")}>{label}</span>
            {how && <span className={cn("text-dim", deck ? "text-[13px]" : "text-xs")}>{how}</span>}
          </span>
          {mayRename && me.session && (
            <button
              type="button"
              className={cn(
                "shrink-0 text-dim hover:text-foreground",
                deck ? "min-h-11 px-1 text-[15px] text-foreground" : "text-xs",
              )}
              onClick={() => setRenaming(true)}
            >
              Rename
            </button>
          )}
        </div>
      )}
      {deck ? (
        <button
          type="button"
          onClick={signOutHere}
          className="flex min-h-[60px] w-full flex-col justify-center px-4 py-2 text-left"
        >
          <span className="text-base leading-tight text-danger">Sign out</span>
          <span className="text-[13px] text-dim">Other devices stay signed in.</span>
        </button>
      ) : (
        <div className="flex items-center gap-3">
          <Button variant="outline" className="h-8 bg-raised" onClick={signOutHere}>
            Sign out
          </Button>
          <span className="text-xs text-dim">Other devices stay signed in.</span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- passkeys

function PasskeysPart({
  me,
  admin,
  deck,
  passkeys,
  rows,
}: {
  me: Me;
  admin: boolean;
  deck: boolean;
  passkeys: Passkey[] | undefined;
  rows: TreeRows;
}) {
  const support = passkeysHere();
  const [said, setSaid] = useState<{ text: string; warn: boolean } | null>(null);
  const add = useMutation({
    mutationFn: addPasskey,
    onMutate: () => setSaid(null),
    onSuccess: (passkey) => {
      setSaid({ text: `Added ${passkey.label}.`, warn: false });
      refresh();
    },
    onError: (error) => {
      const problem = passkeyProblem(error, "add");
      setSaid({ text: problem.message, warn: problem.kind !== "cancelled" });
    },
  });
  const host = location.host;
  const explain = (
    <>
      Sign in next time with your fingerprint, face or device PIN. Works at{" "}
      <span className="font-mono">{host}</span> only.
    </>
  );
  const adder =
    support === "ok" ? (
      deck ? (
        <button
          type="button"
          disabled={add.isPending}
          onClick={() => add.mutate()}
          className="flex min-h-[60px] w-full items-center gap-3 border-b border-line px-4 py-2 text-left"
        >
          <Fingerprint className="size-[22px] shrink-0 text-key" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-base leading-tight">
              {add.isPending ? "Adding a passkey…" : "Add a passkey on this device"}
            </span>
            <span className="text-[13px] text-dim">{explain}</span>
          </span>
        </button>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button
            variant="outline"
            className="h-8 gap-1.5 bg-raised"
            disabled={add.isPending}
            onClick={() => add.mutate()}
          >
            <Fingerprint className="size-4" />
            {add.isPending ? "Adding…" : "Add a passkey on this device"}
          </Button>
          <span className="text-xs text-dim">{explain}</span>
        </div>
      )
    ) : (
      <p className={cn("text-dim", deck ? "px-4 py-3 text-[13px]" : "text-xs")}>
        {supportWords(support)}
      </p>
    );
  const line = said && (
    <p
      role="status"
      className={cn(
        said.warn ? "text-danger" : "text-dim",
        deck ? "px-4 py-2.5 text-[13px]" : "text-xs",
      )}
    >
      {said.text}
    </p>
  );
  const list =
    admin && passkeys ? (
      passkeys.length === 0 ? (
        <p className={cn("text-dim", deck ? "px-4 py-3 text-[15px]" : "text-sm")}>
          No passkeys yet.
        </p>
      ) : (
        <ul className={cn("flex flex-col", !deck && "divide-y divide-line border-y border-line")}>
          {passkeys.map((passkey) => (
            <li
              key={passkey.id}
              className={cn(
                "flex flex-wrap items-center gap-x-3 gap-y-1",
                deck ? "min-h-[60px] border-b border-line px-4 py-2" : "py-2",
              )}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={cn(deck && "text-base leading-tight")}>{passkey.label}</span>
                <span className={cn("text-dim", deck ? "text-[13px]" : "text-xs")}>
                  added {relative(passkey.createdAt)}
                  {passkey.lastUsedAt
                    ? `, last used ${relative(passkey.lastUsedAt)}`
                    : ", never used"}
                  {descendantsOf(passkey) > 0 && ` · ${descendantsOf(passkey)} signed in with it`}
                </span>
              </span>
              <EndControl
                what="passkey"
                deck={deck}
                action="Remove"
                question={endingQuestion(
                  "passkey",
                  passkey,
                  endsDevice({ kind: "passkey", id: passkey.id }, me.session?.id, rows),
                  belowOf({ kind: "passkey", id: passkey.id }, rows),
                )}
                below={belowOf({ kind: "passkey", id: passkey.id }, rows)}
                run={() => client.removePasskey({ id: passkey.id })}
                onEnded={(text) => setSaid({ text, warn: false })}
              />
            </li>
          ))}
        </ul>
      )
    ) : null;
  return (
    <div className={cn("flex flex-col", !deck && "gap-2")}>
      {list}
      {adder}
      {line}
    </div>
  );
}

// ---------------------------------------------------------------- every device

function limitsOf(row: { project?: string; lane?: string }): string | null {
  if (!row.project && !row.lane) return null;
  return `${row.project ?? "*"}/${row.lane ?? "*"}`;
}

function SessionRow({
  row,
  me,
  deck,
  rows,
  onEnded,
}: {
  row: Session;
  me: Me;
  deck: boolean;
  rows: TreeRows;
  onEnded: (words: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const state = stateOf(row);
  const gone = state !== "live";
  const mine = row.current === true || row.id === me.session?.id;
  const limits = limitsOf(row);
  const facts = [
    stateWords(state),
    howWords(row),
    `${gone ? "last used" : "used"} ${relative(row.lastUsedAt)}`,
    gone && descendantsOf(row) > 0 ? `${descendantsOf(row)} still signed in from it` : null,
  ].filter(Boolean);
  const takesMe = endsDevice({ kind: "session", id: row.id }, me.session?.id, rows);
  const below = belowOf({ kind: "session", id: row.id }, rows);
  return (
    <li
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1",
        deck ? "min-h-[60px] border-b border-line px-4 py-2" : "py-2",
        gone && "text-dim",
      )}
    >
      {renaming ? (
        <div className="w-full">
          <RenameField
            id={row.id}
            label={row.label}
            deck={deck}
            onDone={() => setRenaming(false)}
          />
        </div>
      ) : (
        <>
          <span className="flex min-w-0 flex-1 basis-56 flex-col">
            <span className={cn("flex flex-wrap items-baseline gap-x-2", deck && "text-base")}>
              <span className={cn(gone && "line-through decoration-dim/60")}>{row.label}</span>
              {mine && (
                <span className="rounded-[3px] border border-line px-1.5 text-xs text-foreground">
                  this device
                </span>
              )}
            </span>
            <span className={cn("text-dim", deck ? "text-[13px]" : "text-xs")}>
              {facts.join(" · ")}
            </span>
            <span className={cn("font-mono text-dim", deck ? "text-xs" : "text-[11px]")}>
              {row.scopes.join(" ")}
              {limits && ` · ${limits}`}
            </span>
          </span>
          {/* On the deck the actions sit on a line of their own, under the thumb. */}
          <span
            className={cn(
              // A question about signing it out takes a line of its own, under the row.
              "flex flex-wrap items-center has-[[role=alertdialog]]:basis-full",
              deck ? "-ml-1 basis-full gap-x-5" : "shrink-0 gap-x-3",
            )}
          >
            {!gone && (
              <button
                type="button"
                className={cn(
                  "shrink-0 text-dim hover:text-foreground",
                  deck ? "min-h-11 px-1 text-[15px] text-foreground" : "text-xs",
                )}
                onClick={() => setRenaming(true)}
              >
                Rename
              </button>
            )}
            {!mine && (
              <EndControl
                what="device"
                deck={deck}
                action={gone ? "Sign out everything from it" : "Sign out"}
                question={endingQuestion("device", row, takesMe, below)}
                below={below}
                run={() => client.revokeSession({ id: row.id })}
                onEnded={onEnded}
              />
            )}
          </span>
        </>
      )}
    </li>
  );
}

function SessionsPart({ me, deck, rows }: { me: Me; deck: boolean; rows: TreeRows }) {
  const { sessions } = rows;
  // Live ones first, this device at the top; ones that left keep their place after.
  const sorted = sessions.toSorted(
    (a, b) =>
      Number(stateOf(a) !== "live") - Number(stateOf(b) !== "live") ||
      Number(!!b.current) - Number(!!a.current) ||
      Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt),
  );
  const [said, setSaid] = useState<string | null>(null);
  return (
    <>
      {said && (
        <p role="status" className={cn("text-dim", deck ? "px-4 py-2.5 text-[13px]" : "text-xs")}>
          {said}
        </p>
      )}
      <ul className={cn("flex flex-col", !deck && "divide-y divide-line border-y border-line")}>
        {sorted.map((row) => (
          <SessionRow key={row.id} row={row} me={me} deck={deck} rows={rows} onEnded={setSaid} />
        ))}
      </ul>
    </>
  );
}

// ---------------------------------------------------------------- the whole part

/** The lists a throw-out is counted against; only an admin may read them. */
export function useDevices(admin: boolean) {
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
  const tokens = useQuery({
    queryKey: keys.tokens,
    queryFn: async () => (await client.listTokens()).tokens,
    enabled: admin,
  });
  const rows: TreeRows = {
    sessions: sessions.data ?? [],
    passkeys: passkeys.data ?? [],
    tokens: tokens.data ?? [],
  };
  return { sessions, passkeys, rows };
}

/** Settings, Devices on the desk: one section. */
export function DevicesSection({ me, focus }: { me: Me; focus?: boolean }) {
  const admin = can(me.scopes, "admin");
  const pairs = can(me.scopes, "answer") || can(me.scopes, "review");
  const { sessions, passkeys, rows } = useDevices(admin);
  const current = sessions.data?.find((row) => row.current || row.id === me.session?.id);
  useEffect(() => {
    if (focus) document.getElementById("devices")?.scrollIntoView();
  }, [focus]);
  const sub = "text-sm font-medium";
  return (
    <Section
      id="devices"
      title="Devices"
      note="Where Showby is signed in, and signing in your other devices without a token."
    >
      <div className="flex flex-col gap-2">
        <h3 className={sub}>This device</h3>
        <ThisDevicePart me={me} row={current} deck={false} />
      </div>
      {pairs && (
        <div className="flex flex-col gap-2">
          <h3 className={sub}>Sign in another device</h3>
          <PairPanel deck={false} scopes={me.scopes} />
        </div>
      )}
      {(pairs || admin) && (
        <div className="flex flex-col gap-2">
          <h3 className={sub}>Passkeys</h3>
          <PasskeysPart me={me} admin={admin} deck={false} passkeys={passkeys.data} rows={rows} />
          <Problem error={passkeys.error} />
        </div>
      )}
      {admin && (
        <div className="flex flex-col gap-2">
          <h3 className={sub}>Signed-in devices</h3>
          {sessions.data && <SessionsPart me={me} deck={false} rows={rows} />}
          <Problem error={sessions.error} />
        </div>
      )}
    </Section>
  );
}

/** Settings, Devices on a phone: grouped rows with large targets. */
export function DeckDevices({ me }: { me: Me }) {
  const admin = can(me.scopes, "admin");
  const pairs = can(me.scopes, "answer") || can(me.scopes, "review");
  const { sessions, passkeys, rows } = useDevices(admin);
  const current = sessions.data?.find((row) => row.current || row.id === me.session?.id);
  return (
    <div className="flex flex-col pb-4">
      <Group title="This device">
        <ThisDevicePart me={me} row={current} deck />
      </Group>
      {pairs && (
        <Group title="Sign in another device">
          <div className="px-4 py-4">
            <PairPanel deck scopes={me.scopes} />
          </div>
        </Group>
      )}
      {(pairs || admin) && (
        <Group title="Passkeys">
          <PasskeysPart me={me} admin={admin} deck passkeys={passkeys.data} rows={rows} />
          {passkeys.error ? <Problem error={passkeys.error} className="px-4 py-2" /> : null}
        </Group>
      )}
      {admin && (
        <Group title="Signed-in devices">
          {sessions.data && <SessionsPart me={me} deck rows={rows} />}
          {sessions.error ? <Problem error={sessions.error} className="px-4 py-2" /> : null}
        </Group>
      )}
    </div>
  );
}
