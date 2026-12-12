// Numbers as the page shows them, in a mono face.

/** 65 -> "1:05", 3725 -> "1:02:05". */
export function clock(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** A playhead with tenths: 3.24 -> "0:03.2". */
export function playhead(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const whole = Math.floor(safe);
  return `${clock(whole)}.${Math.floor((safe - whole) * 10)}`;
}

/** A rough time for what waits. */
export function rough(seconds: number): string {
  if (seconds <= 0) return "nothing";
  if (seconds < 60) return "under a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min`;
  const hours = Math.round((seconds / 3600) * 2) / 2;
  return `about ${hours} h`;
}

/** "3 min ago", "in 20 min", or a date for anything older than a day. */
export function relative(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const diff = Math.round((then - now) / 1000);
  const abs = Math.abs(diff);
  const say = (n: number, unit: string) => (diff < 0 ? `${n} ${unit} ago` : `in ${n} ${unit}`);
  if (abs < 45) return "just now";
  if (abs < 3600) return say(Math.round(abs / 60), "min");
  if (abs < 86400) return say(Math.round(abs / 3600), "h");
  return `${new Date(then).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function bytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
