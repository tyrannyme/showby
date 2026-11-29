// Turning notifications on and off for this device (N1): the browser's
// permission, its push subscription, and telling the server. With `?mock`
// the browser's half is pretended, so the flow runs on sample data anywhere.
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

/** The id the server gave this device's subscription, to mark it in the list. */
export function thisDeviceId(): number | undefined {
  try {
    const id = Number(localStorage.getItem(DEVICE_KEY));
    return id > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

function rememberDevice(id: number | null) {
  try {
    if (id === null) localStorage.removeItem(DEVICE_KEY);
    else localStorage.setItem(DEVICE_KEY, String(id));
  } catch {
    // Storage is off; the list just cannot say which one is this.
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
      rememberDevice(device.id);
      return device;
    }
    const registration = await within(
      navigator.serviceWorker.ready,
      10_000,
      "The page's service worker did not start.",
    );
    const key = base64UrlToBytes((await client.pushKey()).publicKey);
    let current = await registration.pushManager.getSubscription();
    // A subscription made for another key (the server's changed) cannot be used.
    const old = current?.options.applicationServerKey;
    if (current && old && !sameBytes(old, key)) {
      await current.unsubscribe();
      current = null;
    }
    current ??= await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key,
    });
    const device = await client.subscribePush(subscriptionInput(current.toJSON(), label()));
    rememberDevice(device.id);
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
