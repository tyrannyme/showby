// Installing the app and turning on notifications for this device (M2, N1):
// the "This device" part of Settings, and a one-time line on the queue.
import { type Settings } from "@showby/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { Bell } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { RecentNotifications } from "@/components/notify-log";
import { client } from "@/lib/client";
import {
  can,
  describe,
  doneOfferingPasskey,
  keys,
  queryClient,
  signedInHere,
  useMe,
  useOfferPasskey,
  useSettings,
} from "@/lib/data";
import { installState, unblockHint, type InstallState, type PushState } from "@/lib/device";
import { relative, rough } from "@/lib/format";
import { addPasskey, passkeysHere } from "@/lib/passkeys";
import { passkeyProblem } from "@/lib/webauthn";
import {
  forgetLost,
  label,
  pushKeys,
  pushLost,
  sendTest,
  thisDeviceId,
  turnOff,
  turnOn,
  usePushDevices,
  usePushState,
} from "@/lib/push";
import { install, isIosDevice, isStandalone, useInstallPrompt } from "@/lib/pwa";

function useInstall(): InstallState {
  const prompt = useInstallPrompt();
  return installState({ standalone: isStandalone(), prompt: !!prompt, ios: isIosDevice() });
}

function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  const { message, hint } = describe(error);
  return (
    <p className="error-in text-xs text-danger">
      {message} {hint}
    </p>
  );
}

const IOS_STEPS = (
  <ol className="flex flex-col gap-0.5 text-dim">
    <li>1. Tap Share in the browser's toolbar.</li>
    <li>2. Tap Add to Home Screen, then open Showby from there.</li>
  </ol>
);

/** What notifications cannot do here, and what to do about it. */
function stateWords(state: PushState): string | null {
  switch (state) {
    case "insecure":
      return `Notifications need a secure address: HTTPS, or localhost on the machine running Showby. This page is on plain http at ${location.host}. Serve Showby over HTTPS, such as with tailscale serve, and open it there.`;
    case "install-first":
      return "On iPhone and iPad, notifications work only in the installed app. Install Showby, open it from the home screen, and turn them on there.";
    case "unsupported":
      return "This browser cannot show notifications from a web app. Try a current Chrome, Edge, Firefox or Safari.";
    case "blocked":
      return `Notifications are blocked for Showby in this browser. ${unblockHint(navigator.userAgent, isStandalone(), navigator.maxTouchPoints)}`;
    default:
      return null;
  }
}

export function ThisDevice({ admin }: { admin: boolean }) {
  const installing = useInstall();
  const state = usePushState();
  const devices = usePushDevices(true);
  const mine = thisDeviceId();
  const on = useMutation({ mutationFn: turnOn });
  const off = useMutation({ mutationFn: turnOff });
  const test = useMutation({ mutationFn: sendTest });
  const remove = useMutation({
    mutationFn: (id: number) => client.removePushDevice({ id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: pushKeys.devices }),
  });
  const words = state.data ? stateWords(state.data) : null;

  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-base font-medium">Notifications</h2>
        <p className="text-xs text-dim">
          One notification when asks arrive for you or are held for a second look, not one per ask,
          and none while you are using Showby on some device.
        </p>
      </div>

      {installing === "prompt" && (
        <div className="flex items-center gap-3">
          <Button variant="outline" className="h-9" onClick={() => void install()}>
            Install Showby
          </Button>
          <span className="text-xs text-dim">Opens like an app, and works offline.</span>
        </div>
      )}
      {installing === "ios-steps" && (
        <div className="flex flex-col gap-1">
          <p>Install Showby on this {/iPad/.test(label()) ? "iPad" : "iPhone"}:</p>
          {IOS_STEPS}
        </div>
      )}

      {words && <p className="text-dim">{words}</p>}
      {state.data === "off" && pushLost() && (
        <p className="text-dim">
          Notifications stopped reaching this device: its push service dropped the subscription.
          Turn them on again.
        </p>
      )}
      {state.data === "off" && (
        <div className="flex items-center gap-3">
          <Button className="h-9" disabled={on.isPending} onClick={() => on.mutate()}>
            {on.isPending ? "Turning on…" : "Turn on notifications"}
          </Button>
          <Problem error={on.error} />
        </div>
      )}
      {state.data === "on" && (
        <div className="flex flex-wrap items-center gap-3">
          <span>
            On for this device
            {on.data ? <span className="text-dim">, as {on.data.label}</span> : null}.
          </span>
          <Button
            variant="outline"
            className="h-9"
            disabled={test.isPending}
            onClick={() => test.mutate()}
          >
            {test.isPending ? "Sending…" : "Send a test"}
          </Button>
          <Button
            variant="ghost"
            className="h-9"
            disabled={off.isPending}
            onClick={() => off.mutate()}
          >
            Turn off
          </Button>
          {test.data === true && (
            <span className="text-xs text-dim">Sent. It should appear now.</span>
          )}
          {test.data === false && (
            <span className="text-xs text-danger">
              The push service refused it. Turn notifications off and on again.
            </span>
          )}
          <Problem error={test.error ?? off.error} />
        </div>
      )}

      {devices.data && devices.data.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm">Devices with notifications</h3>
          <ul className="flex flex-col divide-y divide-line border-y border-line">
            {devices.data.map((device) => (
              <li key={device.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span>{device.label}</span>
                {device.id === mine && <span className="text-xs text-dim">this device</span>}
                <span className="font-mono text-xs text-dim">{device.scopes.join(" ")}</span>
                <span className="text-xs text-dim">
                  added {relative(device.createdAt)}
                  {device.lastSentAt ? `, last sent ${relative(device.lastSentAt)}` : ""}
                </span>
                {device.failed && (
                  <span className="text-xs text-danger">
                    The push service dropped it; turn notifications on there again.
                  </span>
                )}
                {(admin || device.id === mine) && (
                  <button
                    type="button"
                    className="ml-auto text-xs text-dim hover:text-danger"
                    // This device is turned off in the browser too.
                    onClick={() => (device.id === mine ? off.mutate() : remove.mutate(device.id))}
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Problem error={devices.error ?? remove.error} />

      {admin && <NotifySettings />}
      {admin && <RecentNotifications />}
    </section>
  );
}

/** For everyone: whether Showby sends notifications at all, and how often. */
function NotifySettings() {
  const settings = useSettings();
  const saved = settings.data?.notify;
  const [gap, setGap] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (notify: Settings["notify"]) => client.putSettings({ notify }),
    onSuccess: (next) => {
      queryClient.setQueryData(keys.settings, next);
      setGap(null);
    },
  });
  if (!saved) return null;
  const minutes = gap ?? String(saved.minGapMinutes);
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm">For every device</h3>
      <label className="flex items-center gap-3">
        <Switch
          checked={saved.enabled}
          disabled={save.isPending}
          onCheckedChange={(enabled) => save.mutate({ ...saved, enabled })}
        />
        <span>Send notifications</span>
      </label>
      <label className="flex items-center gap-3">
        <Switch
          checked={saved.held}
          disabled={save.isPending || !saved.enabled}
          onCheckedChange={(held) => save.mutate({ ...saved, held })}
        />
        <span className="flex min-w-0 flex-col">
          <span>Notify about held asks</span>
          <span className="text-xs text-dim">asks waiting for a second look</span>
        </span>
      </label>
      <form
        className="flex items-center gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const value = Number(minutes);
          if (Number.isFinite(value) && value >= 0) save.mutate({ ...saved, minGapMinutes: value });
        }}
      >
        <span className="flex min-w-0 flex-1 flex-col sm:flex-none">
          <span>Quiet gap</span>
          <span className="text-xs text-dim">least minutes between two notifications</span>
        </span>
        <Input
          type="number"
          min={0}
          max={1440}
          step="any"
          value={minutes}
          onChange={(event) => setGap(event.target.value)}
          className="h-9 w-24 text-right font-mono tabular"
        />
        <Button
          type="submit"
          variant="outline"
          className="h-9"
          disabled={gap === null || save.isPending}
        >
          Save
        </Button>
      </form>
      <Problem error={save.error} />
    </div>
  );
}

const FIRST_RUN_KEY = "showby.firstRun";

function seenFirstRun(): boolean {
  try {
    return localStorage.getItem(FIRST_RUN_KEY) === "done";
  } catch {
    return true;
  }
}

// Shared, so the queue and the first-run screen agree once it is done.
let seenNow = seenFirstRun();
const seenListeners = new Set<() => void>();
function setSeen(value: boolean) {
  seenNow = value;
  for (const listener of seenListeners) listener();
}
function useSeen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      seenListeners.add(listener);
      return () => seenListeners.delete(listener);
    },
    () => seenNow,
  );
}

/** The first run is over for good on this device, and any offer to turn notifications on again with it. */
function finishFirstRun() {
  forgetLost();
  try {
    localStorage.setItem(FIRST_RUN_KEY, "done");
  } catch {
    // It comes back next time; no harm.
  }
  setSeen(true);
}

/** What the first run offers on this device, once: notifications, or installing first. */
function useFirstRun() {
  const seen = useSeen();
  const installing = useInstall();
  const state = usePushState();
  const on = useMutation({ mutationFn: turnOn, onSuccess: () => finishFirstRun() });
  useEffect(() => {
    if (state.data === "on") setSeen(true);
  }, [state.data]);
  let offer: "notify" | "install-steps" | "install" | null = null;
  // Notifications that stopped reaching this device are offered again, once.
  if (state.data === "off" && pushLost()) offer = "notify";
  else if (!seen && state.data) {
    if (state.data === "off") offer = "notify";
    else if (state.data === "install-first" && installing === "ios-steps") offer = "install-steps";
    else if (installing === "prompt") offer = "install";
  }
  return { offer, on, done: finishFirstRun };
}

/** True while an offer waits for this device: notifications, installing, or a passkey. */
export function useOfferWaiting(): boolean {
  const offered = useOfferPasskey();
  const me = useMe();
  const passkey =
    offered &&
    me.data?.open === false &&
    (can(me.data.scopes, "answer") || can(me.data.scopes, "review")) &&
    passkeysHere() === "ok";
  return useFirstRun().offer !== null || passkey;
}

/**
 * True while the deck should show the first-run screen instead of the queue:
 * on a touch screen only, so a narrow desk window keeps the one-line offer.
 */
export function useFirstRunScreen(): boolean {
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  // A device that just signed in gets slim lines instead, so the queue is not held up.
  return useFirstRun().offer === "notify" && touch && !signedInHere();
}

/**
 * A one-time line above the queue offering notifications, or installing
 * first where that is needed. It sits in the flow, never over the take, and
 * goes for good once dismissed or used. On the deck, notifications get a
 * screen of their own instead (FirstRunScreen).
 */
export function FirstRun({ deck }: { deck?: boolean }) {
  const { offer, on, done } = useFirstRun();
  const screen = useFirstRunScreen();
  // It arrives as a notice does, and leaves in the frame it is dismissed.
  const visible = !!offer && !(deck && screen);
  let body: React.ReactNode = null;
  if (!offer) {
    body = null;
  } else if (offer === "notify") {
    body = (
      <>
        <span>
          {pushLost()
            ? "Notifications stopped reaching this device."
            : "Get one notification when asks arrive, instead of checking."}
        </span>
        <button
          type="button"
          disabled={on.isPending}
          className="text-foreground underline decoration-line underline-offset-2 hover:decoration-foreground"
          onClick={() => on.mutate()}
        >
          {on.isPending ? "Turning on…" : "Turn on"}
        </button>
        {on.error ? <span className="text-danger">{describe(on.error).message}</span> : null}
      </>
    );
  } else if (offer === "install-steps") {
    body = (
      <span>
        To be notified when asks arrive, install Showby: tap Share, then Add to Home Screen.
      </span>
    );
  } else {
    body = (
      <>
        <span>Install Showby to open it like an app.</span>
        <button
          type="button"
          className="text-foreground underline decoration-line underline-offset-2 hover:decoration-foreground"
          onClick={() => void install().then((accepted) => accepted && done())}
        >
          Install
        </button>
      </>
    );
  }
  if (!visible) return null;
  return (
    <p
      role="status"
      className={cn(
        "notice flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line text-dim",
        deck ? "min-h-11 bg-surface py-1 pr-1 pl-4 text-[13px]" : "px-4 py-1.5 text-xs md:px-6",
      )}
    >
      {body}
      <button
        type="button"
        className={cn("ml-auto hover:text-foreground", deck && "min-h-11 px-2.5")}
        onClick={done}
      >
        Dismiss
      </button>
    </p>
  );
}

/**
 * The deck's first run, once after sign-in: why notifications help and what
 * one says (N1, N2). The browser's own prompt follows the tap, as it must.
 */
export function FirstRunScreen() {
  const { on, done } = useFirstRun();
  const me = useMe();
  const answer = can(me.data?.scopes, "answer");
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue(), enabled: answer });
  const front = queue.data?.window ?? [];
  // The words a real notification carries (the server's notifier).
  const count = Math.max(front.length, 1);
  const title = answer
    ? count === 1
      ? "An ask is waiting"
      : `${count} asks are waiting`
    : "An ask is held for a second look";
  const body = front[0]
    ? `${front[0].question} (${rough(queue.data!.windowPrice)})`
    : "The first question, and roughly how long the asks take.";
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6">
      <div className="flex flex-1 flex-col justify-center gap-3.5 py-6">
        <div className="flex size-16 items-center justify-center rounded-[14px] bg-raised">
          <Bell className="size-[30px]" />
        </div>
        <h1 className="text-2xl font-semibold tracking-[-0.01em]">Know when asks wait</h1>
        <p className="text-[15px] leading-normal text-dim">
          This device gets one notification when asks arrive in front of you, not one for each ask,
          and none while you are using Showby. Tap it to open the first ask.
        </p>
        <div className="flex items-start gap-3 rounded-lg border border-line bg-surface px-3.5 py-3">
          <img
            src="/icons/icon-192.png"
            alt=""
            width={34}
            height={34}
            className="size-[34px] shrink-0 rounded-[8px] outline-1 outline-line"
          />
          <div className="min-w-0 text-sm leading-[1.4]">
            <b className="font-semibold">{title}</b>
            <br />
            <span className="text-dim">{body}</span>
          </div>
        </div>
        <p className="text-[13px] text-dim">
          Turn them off any time in Settings, for this device only.
        </p>
        {on.error ? (
          <p className="text-sm text-danger">
            {describe(on.error).message} {describe(on.error).hint}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2 pb-[calc(0.75rem+var(--deck-bottom))]">
        <Button
          className="h-[52px] gap-2 bg-key text-base text-key-foreground hover:bg-key/90"
          disabled={on.isPending}
          onClick={() => on.mutate()}
        >
          <Bell className="size-[18px]" />
          {on.isPending ? "Turning on…" : "Turn on notifications"}
        </Button>
        <Button variant="ghost" className="h-12 text-[15px] text-dim" onClick={done}>
          Not now
        </Button>
      </div>
    </div>
  );
}

/**
 * Once, after this device signed in with a code, a link or a token: a slim
 * line offering a passkey, so next time needs no other device (D2). It sits
 * above the queue, never over it, and goes once used or dismissed.
 */
export function PasskeyOffer({ deck }: { deck?: boolean }) {
  const offered = useOfferPasskey();
  const me = useMe();
  const [said, setSaid] = useState<{ text: string; warn: boolean } | null>(null);
  const add = useMutation({
    mutationFn: addPasskey,
    onSuccess: () => {
      doneOfferingPasskey();
      setSaid({ text: "Passkey added. Next time, sign in with it on this device.", warn: false });
      void queryClient.invalidateQueries({ queryKey: keys.passkeys });
    },
    onError: (error) => {
      const problem = passkeyProblem(error, "add");
      setSaid({ text: problem.message, warn: problem.kind !== "cancelled" });
    },
  });
  const answers = can(me.data?.scopes, "answer") || can(me.data?.scopes, "review");
  const visible =
    (offered || !!said) && me.data?.open === false && answers && passkeysHere() === "ok";
  // It arrives as a notice does, and leaves in the frame it is dismissed.
  if (!visible) return null;
  const shownSaid = said;
  const done = () => {
    doneOfferingPasskey();
    setSaid(null);
  };
  const button = cn(
    "text-foreground underline decoration-line underline-offset-2 hover:decoration-foreground",
    deck && "min-h-11 px-1 no-underline",
  );
  return (
    <p
      role="status"
      className={cn(
        "notice flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line text-dim",
        deck ? "min-h-11 bg-surface py-1 pr-1 pl-4 text-[13px]" : "px-4 py-1.5 text-xs md:px-6",
        shownSaid?.warn && "border-danger/45 text-foreground",
      )}
    >
      {shownSaid ? (
        <span className="min-w-0 flex-1">{shownSaid.text}</span>
      ) : (
        <>
          <span className="min-w-0 flex-1 sm:flex-none">
            Sign in next time with your fingerprint, face or device PIN.
          </span>
          <button
            type="button"
            disabled={add.isPending}
            className={button}
            onClick={() => add.mutate()}
          >
            {add.isPending ? "Adding…" : "Add a passkey"}
          </button>
        </>
      )}
      <button
        type="button"
        className={cn("ml-auto hover:text-foreground", deck && "min-h-11 px-2.5")}
        onClick={done}
      >
        {shownSaid && !shownSaid.warn ? "Done" : "Dismiss"}
      </button>
    </p>
  );
}
