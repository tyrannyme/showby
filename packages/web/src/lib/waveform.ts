// A sound's waveform: the loudest and quietest sample in each slice, across
// every channel. Pure, so it is tested without decoding anything.

export interface Peak {
  min: number;
  max: number;
}

export function peaks(channels: ArrayLike<number>[], buckets: number): Peak[] {
  const length = channels[0]?.length ?? 0;
  if (length === 0 || buckets <= 0) return [];
  const size = length / buckets;
  const out: Peak[] = [];
  for (let bucket = 0; bucket < buckets; bucket++) {
    const start = Math.floor(bucket * size);
    const end = Math.max(start + 1, Math.floor((bucket + 1) * size));
    let min = 0;
    let max = 0;
    for (const channel of channels) {
      for (let i = start; i < end && i < length; i++) {
        const value = channel[i]!;
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }
    out.push({ min, max });
  }
  return out;
}
