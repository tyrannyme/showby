// The smaller formats: WAV and FLAC sounds, and an animated GIF's length.
use super::bytes::{Reader, View};

/// WAV: the length is the data chunk's size over the fmt chunk's byte rate.
pub fn wav_duration(r: &mut Reader) -> Option<f64> {
    let mut byte_rate = None;
    let mut data = None;
    let mut pos = 12.;
    let mut i = 0;
    while i < 64 && pos + 8. <= r.size && (byte_rate.is_none() || data.is_none()) {
        let h = r.read(pos, 24.);
        let size = h.u32(4., true)?;
        if h.is(0., b"fmt ") {
            byte_rate = Some(f64::from(h.u32(16., true)?));
        }
        if h.is(0., b"data") {
            // A streamed or RF64 file may not know its data size: take the rest of the file.
            let rest = r.size - (pos + 8.);
            data = Some(if size == u32::MAX {
                rest
            } else {
                f64::from(size).min(rest)
            });
        }
        pos += 8. + f64::from(size) + f64::from(size & 1);
        i += 1;
    }
    byte_rate
        .filter(|&b| b != 0.)
        .zip(data)
        .map(|(rate, data)| data / rate)
}

/// FLAC: the length is STREAMINFO's total samples over its sample rate.
pub fn flac_duration(r: &mut Reader, start: f64) -> Option<f64> {
    let v = r.read(start, 42.);
    if !v.is(0., b"fLaC") || v.u8(4.)? & 0x7f != 0 {
        return None;
    }
    let o = 8.;
    let rate = (v.u8(o + 10.)? << 12) | (v.u8(o + 11.)? << 4) | (v.u8(o + 12.)? >> 4);
    let samples =
        f64::from(v.u8(o + 13.)? & 0x0f) * 2f64.powi(32) + f64::from(v.u32(o + 14., false)?);
    (rate > 0 && samples > 0.).then(|| samples / f64::from(rate))
}

/// GIFs larger than this get no length.
const GIF_MAX_READ: f64 = (1 << 20) as f64;

/// Animated GIF: the length is the sum of the frame delays. Frames are only found by walking
/// every block, so this reads the whole file and gives up on large ones.
pub fn gif_duration(r: &mut Reader) -> Option<f64> {
    if r.size > GIF_MAX_READ {
        return None;
    }
    let v = r.read(0., r.size);
    let packed = v.u8(10.)?;
    let mut o = 13. + table(packed);
    let mut frames = 0;
    let mut centiseconds = 0.;
    // A truncated file counts the frames read so far.
    let _ = walk(&v, &mut o, &mut frames, &mut centiseconds);
    (frames > 1).then(|| centiseconds / 100.)
}

fn table(packed: u32) -> f64 {
    if packed & 0x80 != 0 {
        3. * 2f64.powi((packed & 7) as i32 + 1)
    } else {
        0.
    }
}

fn skip_sub_blocks(v: &View, mut o: f64) -> Option<f64> {
    while o < v.len() {
        let n = v.u8(o)?;
        o += 1. + f64::from(n);
        if n == 0 {
            break;
        }
    }
    Some(o)
}

fn walk(v: &View, o: &mut f64, frames: &mut u32, centiseconds: &mut f64) -> Option<()> {
    let mut delay = 0;
    while *o < v.len() {
        let block = v.u8(*o)?;
        if block == 0x3b {
            break;
        }
        if block == 0x21 {
            if v.u8(*o + 1.)? == 0xf9 {
                delay = v.u16(*o + 4., true)?;
            }
            *o = skip_sub_blocks(v, *o + 2.)?;
        } else if block == 0x2c {
            let p = v.u8(*o + 9.)?;
            *o += 10. + table(p);
            *o = skip_sub_blocks(v, *o + 1.)?;
            *frames += 1;
            // Browsers show a delay under 2 hundredths as a tenth of a second.
            *centiseconds += f64::from(if delay < 2 { 10 } else { delay });
            delay = 0;
        } else {
            break;
        }
    }
    Some(())
}
