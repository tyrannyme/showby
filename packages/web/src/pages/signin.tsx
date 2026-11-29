// Signing this device in (D1, D5): a short code from a device that is
// already signed in, or a pasted token as the fallback; and /pair, which a
// sign-in link or its QR code opens.
import { Collapsible } from "@base-ui/react/collapsible";
import { type Me, ShowbyError } from "@showby/protocol";
import { cn } from "cn";
import { Check, ChevronDown, ClipboardPaste, Fingerprint } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { navigate } from "wouter/use-browser-location";
import { DeckScreen, Plain } from "@/components/screens";
import { Button } from "@/components/ui/button";
import { client } from "@/lib/client";
import { describe, signedIn, useMe } from "@/lib/data";
import { pairLink } from "@/lib/pair-capture";
import { pairStart } from "@/lib/pair-route";
import { passkeysHere, signInWithPasskey, thisDeviceLabel } from "@/lib/passkeys";
import { codeHint, formatCode, isWholeCode, readCode } from "@/lib/signin";
import { useDeck } from "@/lib/use-layout";
import { passkeyProblem } from "@/lib/webauthn";

function framed(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    // A frame from another site cannot even be asked.
    return true;
  }
}

const SIGNED_OUT_LINE = "This device was signed out. Sign in again to carry on.";

function Logo() {
  return (
    <img
      src="/icons/icon-192.png"
      alt=""
      width={64}
      height={64}
      className="size-16 rounded-[14px] outline-1 outline-line"
    />
  );
}

/** Eight characters in two groups of four, large; sends itself when whole. */
function CodeField({
  deck,
  busy,
  onCode,
}: {
  deck: boolean;
  busy: boolean;
  onCode: (code: string) => void;
}) {
  const [text, setText] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const typed = readCode(text);
  // What was typed is kept tidy: upper case, the dash in place, refused look-alikes left out.
  const take = (value: string) => {
    const read = readCode(value);
    setText(read.tooLong ? value : formatCode(read.code));
    setHint(codeHint(read));
  };
  // Each whole code is sent once by itself; a refused one waits for a change.
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!isWholeCode(typed) || busy || sent.current === typed.code) return;
    sent.current = typed.code;
    onCode(typed.code);
  }, [typed, busy, onCode]);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="code" className="text-sm font-medium">
        Enter a code
      </label>
      <input
        id="code"
        value={text}
        onChange={(event) => take(event.target.value)}
        disabled={busy}
        inputMode="text"
        autoCapitalize="characters"
        autoComplete="one-time-code"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        maxLength={40}
        placeholder="XXXX-XXXX"
        aria-describedby="code-how"
        className={cn(
          "w-full rounded-lg border border-line bg-raised text-center font-mono tracking-[0.18em] uppercase tabular outline-none placeholder:text-dim/60 focus:border-key disabled:opacity-60",
          deck ? "h-16 text-[28px]" : "h-14 text-2xl",
        )}
      />
      {hint && (
        <p className="error-in text-sm text-danger" role="status">
          {hint}
        </p>
      )}
      <p id="code-how" className={cn("text-dim", deck ? "text-[13px] leading-normal" : "text-xs")}>
        On a device that is signed in: Settings, Devices, Sign in another device. Or run{" "}
        <code className="font-mono text-foreground">showby signin</code> in a terminal.
      </p>
    </div>
  );
}

/** The fallback (D5): a pasted token, folded away until asked for. */
function TokenFold({ deck, onDone }: { deck: boolean; onDone: (me: Me) => void }) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const canPaste = typeof navigator.clipboard?.readText === "function";
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await client.signIn(token.trim(), thisDeviceLabel()));
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy(false);
    }
  };
  // A token is long: it is pasted, not typed.
  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) setToken(text);
    } catch {
      // Refused: the field still takes a long press and paste.
    }
    field.current?.focus();
  };
  // Folded away until asked for; it then opens to its height, and the button that opened it goes.
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className="flex flex-col">
      {!open && (
        <Collapsible.Trigger
          className={cn(
            "flex items-center gap-1.5 self-start text-dim hover:text-foreground",
            deck ? "min-h-11 text-[15px]" : "text-sm",
          )}
        >
          <ChevronDown className="size-4" />
          Use a token instead
        </Collapsible.Trigger>
      )}
      <Collapsible.Panel className="fold">
        <form className="flex flex-col gap-2" onSubmit={submit}>
          <p className={cn("text-dim", deck ? "text-[13px] leading-normal" : "text-xs")}>
            Paste the person token, or one made with{" "}
            <code className="font-mono text-foreground">showby token new</code>.
          </p>
          <div
            className={cn(
              "flex items-center gap-2 rounded-lg border border-line bg-raised pr-1.5 pl-3.5 focus-within:border-key",
              deck ? "min-h-[52px]" : "min-h-11",
            )}
          >
            <input
              ref={field}
              type="password"
              autoFocus
              autoComplete="current-password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="sby_…"
              aria-label="Token"
              className="h-11 min-w-0 flex-1 bg-transparent font-mono text-base outline-none placeholder:text-dim"
            />
            {canPaste && (
              <button
                type="button"
                onClick={paste}
                className="flex min-h-10 shrink-0 items-center gap-1.5 px-2.5 text-sm text-foreground"
              >
                <ClipboardPaste className="size-4" />
                Paste
              </button>
            )}
          </div>
          <Button
            type="submit"
            variant="outline"
            className={cn("rounded-lg bg-raised", deck ? "h-[52px] text-base" : "h-11")}
            disabled={busy || !token.trim()}
          >
            {busy ? "Signing in…" : "Sign in with the token"}
          </Button>
          {error !== null && (
            <p className="error-in text-sm text-danger">
              {describe(error).message} {describe(error).hint}
            </p>
          )}
        </form>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** Sign in with a passkey: first, and large, where this browser and address allow it (D2). */
function PasskeyButton({
  deck,
  busy,
  onBusy,
}: {
  deck: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const [said, setSaid] = useState<{ text: string; quiet: boolean } | null>(null);
  const [working, setWorking] = useState(false);
  const run = async () => {
    setWorking(true);
    onBusy(true);
    setSaid(null);
    try {
      signedIn(await signInWithPasskey(), "passkey");
    } catch (error) {
      const problem = passkeyProblem(error, "sign-in");
      setSaid({
        text: problem.message,
        quiet: problem.kind === "cancelled" || problem.kind === "none-here",
      });
    } finally {
      setWorking(false);
      onBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <Button
        className={cn(
          "gap-2 rounded-lg bg-key text-key-foreground hover:bg-key/90",
          deck ? "h-14 text-[17px]" : "h-12 text-base",
        )}
        disabled={busy}
        onClick={() => void run()}
      >
        <Fingerprint className="size-5" />
        {working ? "Waiting for the passkey…" : "Sign in with a passkey"}
      </Button>
      {said && (
        <p
          role="status"
          className={cn("error-in text-sm", said.quiet ? "text-dim" : "text-danger")}
        >
          {said.text}
        </p>
      )}
    </div>
  );
}

function Or() {
  return (
    <div className="flex items-center gap-3 text-xs text-dim">
      <span className="h-px flex-1 bg-line" />
      or
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

export function SignIn({ signedOut = false }: { signedOut?: boolean }) {
  const deck = useDeck();
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const passkeys = passkeysHere() === "ok";
  const sendCode = async (code: string) => {
    setBusy(true);
    setProblem(null);
    try {
      signedIn(await client.pair({ code, label: thisDeviceLabel() }), "pairing");
    } catch (error) {
      // The server answers a wrong, spent, expired or voided code alike.
      setProblem(
        error instanceof ShowbyError && error.code === "unauthorized"
          ? "That code did not work: it may be mistyped, used or expired. Make a new one on the other device."
          : `${describe(error).message} ${describe(error).hint ?? ""}`.trim(),
      );
    } finally {
      setBusy(false);
    }
  };

  const body = (
    <>
      {signedOut && (
        <p role="status" className="rounded-lg border border-line bg-surface px-3.5 py-2.5 text-sm">
          {SIGNED_OUT_LINE}
        </p>
      )}
      {passkeys && (
        <>
          <PasskeyButton deck={deck} busy={busy || passkeyBusy} onBusy={setPasskeyBusy} />
          <Or />
        </>
      )}
      <CodeField deck={deck} busy={busy || passkeyBusy} onCode={(code) => void sendCode(code)} />
      {busy && <p className="text-sm text-dim">Signing in…</p>}
      {problem && (
        <p className="error-in text-sm text-danger" role="alert">
          {problem}
        </p>
      )}
      <div className="border-t border-line pt-3">
        <TokenFold deck={deck} onDone={(me) => signedIn(me, "token")} />
      </div>
    </>
  );

  if (deck) {
    return (
      <DeckScreen>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6">
          <div className="flex flex-1 flex-col justify-center gap-4 py-6 pb-[calc(1.5rem+var(--deck-bottom))]">
            <Logo />
            <h1 className="text-2xl font-semibold tracking-[-0.01em]">Sign in to Showby</h1>
            {body}
          </div>
        </div>
      </DeckScreen>
    );
  }
  return (
    <Plain title="Sign in to Showby">
      <div className="flex flex-col gap-4">{body}</div>
    </Plain>
  );
}

type PairPhase = "sending" | "confirm" | "failed" | "missing";

/** Where a sign-in link lands. The secret left the address before this drew (pair-capture.ts). */
export function PairPage() {
  const me = useMe();
  const deck = useDeck();
  const inFrame = framed();
  const [phase, setPhase] = useState<PairPhase | null>(null);
  const signedInHere = !!me.data;
  const unauthorized = me.error instanceof ShowbyError && me.error.code === "unauthorized";

  const send = () => {
    const sending = pairLink.send((secret) => client.pair({ secret, label: thisDeviceLabel() }));
    if (!sending) {
      setPhase("missing");
      return;
    }
    setPhase("sending");
    sending.then(
      (made) => {
        signedIn(made, "pairing");
        navigate("/", { replace: true });
      },
      () => setPhase("failed"),
    );
  };

  useEffect(() => {
    if (me.isPending || phase !== null) return;
    if (signedInHere) {
      // Keep the link unspent for a device that needs it; forget it here.
      pairLink.drop();
      return;
    }
    if (!unauthorized) return;
    const start = pairStart({ signedIn: false, secret: pairLink.has, framed: inFrame });
    if (start === "send") send();
    else if (start === "confirm") setPhase("confirm");
    else setPhase("missing");
    // send is stable enough: it reads only module state.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [me.isPending, signedInHere, unauthorized, phase, inFrame]);

  let title = "Signing in…";
  let words: React.ReactNode = null;
  let action: React.ReactNode = null;
  const big = deck ? "h-[52px] w-full rounded-lg text-base" : "h-11";
  const keyButton = "bg-key text-key-foreground hover:bg-key/90";

  if (signedInHere) {
    title = "This device is already signed in";
    words = me.data?.open
      ? "This Showby is on this machine, so nothing needs signing in. The link was not used."
      : `It is signed in${me.data?.session ? ` as ${me.data.session.label}` : ""}. The link was not used, so it still works on the device you meant it for.`;
    action = (
      <Button className={cn(big, keyButton)} onClick={() => navigate("/", { replace: true })}>
        Go to the queue
      </Button>
    );
  } else if (me.isError && !unauthorized) {
    title = "Cannot reach Showby";
    words = `${describe(me.error).message} Open the link again when this device is back online.`;
  } else if (phase === "confirm") {
    title = "Sign in this device?";
    words = "This page is inside another page, so it waits for you before using the sign-in link.";
    action = (
      <Button className={cn(big, keyButton)} onClick={send}>
        Sign in this device
      </Button>
    );
  } else if (phase === "failed" || phase === "missing") {
    title = phase === "failed" ? "This link did not work" : "This link has nothing in it";
    words =
      phase === "failed"
        ? "It has been used or has expired: a link works once, within 10 minutes."
        : "The sign-in part of the link is gone, as when the page is opened again.";
    action = (
      <>
        <p className="text-dim">
          Make a new one on a device that is signed in: Settings, Devices, Sign in another device,
          or <code className="font-mono text-foreground">showby signin</code> in a terminal.
        </p>
        <Button
          variant="outline"
          className={cn(big, "bg-raised")}
          onClick={() => navigate("/", { replace: true })}
        >
          Enter a code instead
        </Button>
      </>
    );
  }

  const content = (
    <>
      {words && <p className="text-[15px] leading-normal text-dim">{words}</p>}
      {action}
    </>
  );
  if (deck) {
    return (
      <DeckScreen>
        <div className="flex flex-1 flex-col justify-center gap-4 px-6 pb-[calc(1.5rem+var(--deck-bottom))]">
          <Logo />
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-[-0.01em]">
            {signedInHere && <Check className="size-6" />}
            {title}
          </h1>
          {content}
        </div>
      </DeckScreen>
    );
  }
  return (
    <Plain title={title}>
      <div className="flex flex-col gap-3">{content}</div>
    </Plain>
  );
}
