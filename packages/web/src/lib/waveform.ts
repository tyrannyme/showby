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

/**
 * Decoded at this rate: a waveform 2000 slices wide needs no more, and it holds
 * a minute of stereo in under 4 MB of samples instead of over 20.
 */
export const WAVEFORM_RATE = 8000;
/** Longer sounds play without a waveform: ten minutes decodes to under 40 MB. */
export const WAVEFORM_MAX_SECONDS = 10 * 60;
/** When the length is not known: a few minutes of compressed sound or a short WAV. */
export const WAVEFORM_MAX_BYTES = 16 * 1024 * 1024;

/** Whether a sound is short enough to fetch again and decode for its waveform. */
export function drawsWaveform(file: { size: number; duration?: number }): boolean {
  if (file.duration !== undefined) return file.duration <= WAVEFORM_MAX_SECONDS;
  return file.size <= WAVEFORM_MAX_BYTES;
}

export async function loadWaveform(
  url: string,
  audio: EventTarget & { readonly duration: number },
  signal: AbortSignal,
  decode = (data: ArrayBuffer) =>
    new OfflineAudioContext(1, 1, WAVEFORM_RATE).decodeAudioData(data),
  request: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<Peak[] | null> {
  // Listen to the player itself. Reporting the length to the queue may take
  // longer than reading the entire sound, or the report may never arrive.
  const tooLong = new AbortController();
  const check = () => {
    if (audio.duration > WAVEFORM_MAX_SECONDS) tooLong.abort();
  };
  const reading = AbortSignal.any([signal, tooLong.signal]);
  audio.addEventListener("loadedmetadata", check);
  audio.addEventListener("durationchange", check);
  try {
    check();
    if (tooLong.signal.aborted) return null;
    const data = await (await request(url, { signal: reading })).arrayBuffer();
    // The length may have changed before the event arrived. Decoding cannot be cancelled.
    check();
    reading.throwIfAborted();
    const decoded = await decode(data);
    reading.throwIfAborted();
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) =>
      decoded.getChannelData(i),
    );
    return peaks(channels, 2000);
  } catch (error) {
    if (tooLong.signal.aborted) return null;
    throw error;
  } finally {
    audio.removeEventListener("loadedmetadata", check);
    audio.removeEventListener("durationchange", check);
  }
}
