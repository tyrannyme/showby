import type { PushLogEntry } from "@showby/protocol";

const KIND: Record<PushLogEntry["kind"], string> = {
  queue: "asks waiting",
  held: "held asks",
  quick: "quick asks",
  opinion: "friends' views",
  test: "test",
};

/** One plain line for a log entry, such as "04:16:04  sent  asks waiting to Phone (#1), try 1: fcm.googleapis.com said 201 in 312 ms". */
export function logLine(entry: PushLogEntry): string {
  const at = entry.at.replace("T", " ").replace(/\.\d+Z$/, "Z");
  // A kind from a newer server reads as the server named it.
  const kind = Object.hasOwn(KIND, entry.kind) ? KIND[entry.kind] : String(entry.kind);
  const to = entry.device ? ` to ${entry.device.label || "a device"} (#${entry.device.id})` : "";
  const tried = entry.attempt !== undefined && entry.attempt > 1 ? `, try ${entry.attempt}` : "";
  const next = entry.next ? `${entry.next.slice(11, 19)}Z` : "";
  switch (entry.outcome) {
    case "sent":
      return `${at}  sent ${kind}${to}${tried}: ${answer(entry)}`;
    case "failed": {
      const again = next ? `; trying again at ${next}` : entry.kind === "test" ? "" : "; giving up";
      return `${at}  NOT sent ${kind}${to}${tried}: ${answer(entry)}${again}`;
    }
    case "looking":
      return `${at}  not sent ${kind}${tried}: Showby was open and in use on ${entry.viewer || "a signed-in device"}`;
    case "gap":
      return `${at}  not yet ${kind}: inside the gap since the last one; goes at ${next}`;
    case "nothing":
      return entry.kind === "opinion"
        ? `${at}  not sent ${kind}${tried}: the asks were answered or the links ended before it went`
        : `${at}  not sent ${kind}${tried}: the asks it was about were answered or left before it went`;
    case "no_devices":
      return `${at}  not sent ${kind}: no device is told about these; turn notifications on from the page`;
    case "off":
      return entry.kind === "held"
        ? `${at}  not sent ${kind}: held asks do not notify ("showby notify held on")`
        : `${at}  not sent ${kind}: notifications are off ("showby notify on")`;
  }
}

function answer(entry: PushLogEntry): string {
  const who = entry.service || "the push service";
  const took = entry.ms !== undefined ? ` in ${entry.ms} ms` : "";
  if (entry.status) return `${who} said ${entry.status}${took}`;
  if (entry.error) return `${who}: ${entry.error}`;
  return `${who} took it${took}`;
}
