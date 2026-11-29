// Installing the app and turning on notifications for this device (M2, N1):
// the "This device" part of Settings, and a one-time line on the queue.
import { type Settings } from "@showby/protocol";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { client } from "@/lib/client";
import { describe, keys, queryClient, useSettings } from "@/lib/data";
import { installState, unblockHint, type InstallState, type PushState } from "@/lib/device";
import { relative } from "@/lib/format";
import {
  label,
  pushKeys,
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
    <p className="text-xs text-danger">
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
        <h2 className="text-base font-medium">This device</h2>
        <p className="text-xs text-dim">
          One notification when asks arrive for you or are held for a second look, not one per ask,
          and none while Showby is open in front of you.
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

/**
 * A one-time line above the queue offering notifications, or installing
 * first where that is needed. It sits in the flow, never over the take, and
 * goes for good once dismissed or used.
 */
export function FirstRun() {
  const [seen, setSeen] = useState(seenFirstRun);
  const installing = useInstall();
  const state = usePushState();
  const on = useMutation({ mutationFn: turnOn, onSuccess: () => done() });
  const done = () => {
    try {
      localStorage.setItem(FIRST_RUN_KEY, "done");
    } catch {
      // It comes back next time; no harm.
    }
    setSeen(true);
  };
  useEffect(() => {
    if (state.data === "on") setSeen(true);
  }, [state.data]);

  if (seen || !state.data) return null;
  let body: React.ReactNode = null;
  if (state.data === "off") {
    body = (
      <>
        <span>Get one notification when asks arrive, instead of checking.</span>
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
  } else if (state.data === "install-first" && installing === "ios-steps") {
    body = (
      <span>
        To be notified when asks arrive, install Showby: tap Share, then Add to Home Screen.
      </span>
    );
  } else if (installing === "prompt") {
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
  if (!body) return null;
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-1.5 text-xs text-dim md:px-6"
    >
      {body}
      <button type="button" className="ml-auto hover:text-foreground" onClick={done}>
        Dismiss
      </button>
    </p>
  );
}
