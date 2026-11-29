// Turning notifications on and off for this device (N1): the browser's
// permission, its push subscription, and telling the server. With `?mock`
// the browser's half is pretended, so the flow runs on sample data anywhere.
// What the browser holds and what the server has are kept the same by the
// rules in push-sync.ts, checked once per load and after turning on.
import { ShowbyError, type PushDevice } from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { client, mock } from "./client.ts";
import { queryClient } from "./data.ts";
import {
  base64UrlToBytes,
  deviceLabel,
  pushState,
  sameBytes,
  subscriptionInput,
  type PushFacts,
  type PushState,
} from "./device.ts";
import { syncPlan, turnOnPlan, type ServerRecord } from "./push-sync.ts";
import { isIosDevice, isStandalone } from "./pwa.ts";

export const pushKeys = {
  status: ["push", "status"] as const,
  devices: ["push", "devices"] as const,
};

/** The pretend browser of `?mock`. */
const pretend: { permission: NotificationPermission; endpoint: string | null } = {
  permission: "default",
  endpoint: null,
};

// The sample data has its own, so it never marks a real device.
const DEVICE_KEY = mock ? "showby.mock.pushDevice" : "showby.pushDevice";
/** The endpoint this page last registered, to compare with what the browser holds. */
const ENDPOINT_KEY = mock ? "showby.mock.pushEndpoint" : "showby.pushEndpoint";
/** Set when the server found this device's subscription gone, until it is turned on again. */
const LOST_KEY = mock ? "showby.mock.pushLost" : "showby.pushLost";

/** The id the server gave this device's subscription, to mark it in the list. */
export function thisDeviceId(): number | undefined {
  try {
    const id = Number(localStorage.getItem(DEVICE_KEY));
    return id > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

function rememberDevice(device: { id: number; endpoint: string } | null) {
  try {
    if (device === null) {
      localStorage.removeItem(DEVICE_KEY);
      localStorage.removeItem(ENDPOINT_KEY);
    } else {
      localStorage.setItem(DEVICE_KEY, String(device.id));
      localStorage.setItem(ENDPOINT_KEY, device.endpoint);
    }
  } catch {
    // Storage is off; the list just cannot say which one is this.
  }
}

function sentEndpoint(): string | null {
  try {
    return localStorage.getItem(ENDPOINT_KEY);
  } catch {
    return null;
  }
}

/** True when notifications stopped reaching this device and it should offer to turn them on again. */
export function pushLost(): boolean {
  try {
    return localStorage.getItem(LOST_KEY) === "1";
  } catch {
    return false;
  }
}

/** Forget that notifications were lost here: turned on again, off, or dismissed. */
export function forgetLost() {
  try {
    localStorage.removeItem(LOST_KEY);
  } catch {
    // Nothing kept.
  }
}

function markLost() {
  try {
    localStorage.setItem(LOST_KEY, "1");
  } catch {
    // The page just says "off" without the reason.
  }
}

export function label(): string {
  return deviceLabel(navigator.userAgent, navigator.maxTouchPoints);
}

async function subscription(): Promise<PushSubscription | null> {
  if (!isSecureContext || !("serviceWorker" in navigator) || typeof PushManager === "undefined") {
    return null;
  }
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** The server's record of the device this page registered. */
async function serverRecord(): Promise<ServerRecord> {
  const mine = thisDeviceId();
  if (mine === undefined) return "unknown";
  try {
    const device = (await client.listPushDevices()).devices.find((each) => each.id === mine);
    if (!device) return "absent";
    return device.failed ? "gone" : "live";
  } catch {
    return "unknown";
  }
}

/** Register a subscription and remember it as this page's. */
async function register(held: PushSubscription): Promise<PushDevice> {
  const device = await client.subscribePush(subscriptionInput(held.toJSON(), label()));
  rememberDevice({ id: device.id, endpoint: held.endpoint });
  return device;
}

/**
 * Make what the server has match what the browser holds (push-sync.ts). Quiet:
 * a failure leaves things as they were, for the next load to try again.
 */
async function sync(): Promise<void> {
  const held = await subscription().catch(() => null);
  const sent = sentEndpoint();
  if (!held && !sent) return;
  const plan = syncPlan({
    held: held?.endpoint ?? null,
    sent,
    server: held && held.endpoint === sent ? await serverRecord() : "unknown",
  });
  if (plan.drop) {
    await held?.unsubscribe().catch(() => false);
    rememberDevice(null);
    markLost();
  }
  if (plan.register && held) await register(held);
  if (plan.forget) {
    await client.unsubscribePush({ endpoint: plan.forget }).catch(() => undefined);
    if (!plan.register && !plan.drop) rememberDevice(null);
  }
}

/** Once per load, before the page says whether notifications are on. */
let synced: Promise<void> | undefined;
function syncOnce(): Promise<void> {
  synced ??= sync().catch(() => undefined);
  return synced;
}

async function facts(): Promise<PushFacts> {
  if (mock) {
    return {
      secure: true,
      serviceWorker: true,
      pushManager: true,
      notification: true,
      ios: false,
      standalone: true,
      permission: pretend.permission,
      subscribed: pretend.endpoint !== null,
    };
  }
  if (isSecureContext && typeof Notification !== "undefined") await syncOnce();
  return {
    secure: isSecureContext,
    serviceWorker: "serviceWorker" in navigator,
    pushManager: typeof PushManager !== "undefined",
    notification: typeof Notification !== "undefined",
    ios: isIosDevice(),
    standalone: isStandalone(),
    permission: typeof Notification === "undefined" ? "default" : Notification.permission,
    subscribed: (await subscription().catch(() => null)) !== null,
  };
}

async function endpoint(): Promise<string | null> {
  if (mock) return pretend.endpoint;
  return (await subscription())?.endpoint ?? null;
}

/** Where notifications stand on this device. */
export function usePushState() {
  return useQuery({
    queryKey: pushKeys.status,
    queryFn: async (): Promise<PushState> => pushState(await facts()),
    staleTime: 0,
  });
}

function refresh() {
  void queryClient.invalidateQueries({ queryKey: ["push"] });
}

function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(
        () =>
          reject(
            new ShowbyError("unreachable", message, { hint: "Reload the page and try again." }),
          ),
        ms,
      ),
    ),
  ]);
}

/**
 * Ask for permission, subscribe with the server's key, and tell the server.
 * Call it straight from a tap: browsers allow the permission prompt only then.
 */
export async function turnOn(): Promise<PushDevice> {
  try {
    const permission = mock
      ? (pretend.permission = "granted")
      : await Notification.requestPermission();
    if (permission !== "granted") {
      throw new ShowbyError(
        "forbidden",
        permission === "denied"
          ? "Notifications are blocked for this site."
          : "Notifications were not allowed.",
        { hint: "Tap the button again to be asked once more." },
      );
    }
    if (mock) {
      pretend.endpoint = `https://push.example/mock/${Math.random().toString(36).slice(2)}`;
      const device = await client.subscribePush({
        endpoint: pretend.endpoint,
        keys: { p256dh: "mock", auth: "mock" },
        label: label(),
      });
      rememberDevice({ id: device.id, endpoint: pretend.endpoint });
      forgetLost();
      return device;
    }
    const registration = await within(
      navigator.serviceWorker.ready,
      10_000,
      "The page's service worker did not start.",
    );
    const key = base64UrlToBytes((await client.pushKey()).publicKey);
    let current = await registration.pushManager.getSubscription();
    // One made for another key (the server's changed), or one the server
    // already found gone, cannot be used; anything else is registered as it is.
    const old = current?.options.applicationServerKey;
    const plan = turnOnPlan(
      current ? { endpoint: current.endpoint, keyMatches: !old || sameBytes(old, key) } : null,
      current !== null && current.endpoint === sentEndpoint() && (await serverRecord()) === "gone",
    );
    if (current && plan.unsubscribe) await current.unsubscribe();
    if (!current || plan.subscribe) {
      current = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      });
    }
    let device = await register(current);
    // What the browser holds when the flow ends is what the server has.
    const held = await registration.pushManager.getSubscription();
    if (held && held.endpoint !== current.endpoint) {
      device = await register(held);
      await client.unsubscribePush({ endpoint: current.endpoint }).catch(() => undefined);
    }
    forgetLost();
    return device;
  } finally {
    refresh();
  }
}

/** Stop notifications to this device, on the server and in the browser. */
export async function turnOff(): Promise<void> {
  try {
    const target = await endpoint();
    if (target) await client.unsubscribePush({ endpoint: target });
    if (mock) pretend.endpoint = null;
    else await (await subscription())?.unsubscribe();
    rememberDevice(null);
    forgetLost();
  } finally {
    refresh();
  }
}

/** Ask the server to send this device a test notification. */
export async function sendTest(): Promise<boolean> {
  const target = await endpoint();
  if (!target) {
    throw new ShowbyError("not_found", "Notifications are not on for this device.", {
      hint: "Turn them on first.",
    });
  }
  const { sent } = await client.testPush({ endpoint: target });
  refresh();
  return sent;
}

/** This person's devices, as the server knows them. */
export function usePushDevices(enabled: boolean) {
  return useQuery({
    queryKey: pushKeys.devices,
    queryFn: async () => (await client.listPushDevices()).devices,
    enabled,
  });
}
