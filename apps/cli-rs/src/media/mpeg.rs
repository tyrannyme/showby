// MPEG audio (mp3) and ADTS (raw AAC). An mp3's length comes from a Xing, Info or VBRI header in
// its first frame, else from the bitrate and the size. ADTS frames carry no total, so the frames
// in the first read give an average to scale by.
use super::bytes::{Reader, View};

const BITRATES: [[u32; 15]; 5] = [
    [
        0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448,
    ],
    [
        0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384,
    ],
    [
        0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
    ],
    [
        0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256,
    ],
    [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
const ADTS_RATES: [u32; 13] = [
    96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

pub struct Frame {
    /// MPEG-1, rather than 2 or 2.5.
    one: bool,
    /// Kilobits per second.
    bitrate: f64,
    rate: f64,
    mono: bool,
    samples: f64,
    length: f64,
}

/// The MPEG audio frame header at `o`, or None.
fn frame(v: &View, o: f64) -> Option<Frame> {
    if o + 4. > v.len() || v.u8(o)? != 0xff {
        return None;
    }
    let b1 = v.u8(o + 1.)?;
    let b2 = v.u8(o + 2.)?;
    if b1 & 0xe0 != 0xe0 {
        return None;
    }
    // 0: 2.5, 1: reserved, 2: 2, 3: 1.
    let version = (b1 >> 3) & 3;
    let layer = [0, 3, 2, 1][((b1 >> 1) & 3) as usize];
    if version == 1 || layer == 0 {
        return None;
    }
    let table = if version == 3 {
        layer - 1
    } else if layer == 1 {
        3
    } else {
        4
    };
    let bitrate = BITRATES[table as usize]
        .get((b2 >> 4) as usize)
        .copied()
        .unwrap_or(0);
    let rates = match version {
        3 => [44100, 48000, 32000],
        2 => [22050, 24000, 16000],
        _ => [11025, 12000, 8000],
    };
    let rate = rates.get(((b2 >> 2) & 3) as usize).copied().unwrap_or(0);
    if bitrate == 0 || rate == 0 {
        return None;
    }
    let (bitrate, rate) = (f64::from(bitrate), f64::from(rate));
    let pad = f64::from((b2 >> 1) & 1);
    let samples: f64 = if layer == 1 {
        384.
    } else if layer == 3 && version != 3 {
        576.
    } else {
        1152.
    };
    let length = if layer == 1 {
        ((12. * bitrate * 1000. / rate).floor() + pad) * 4.
    } else {
        (samples / 8. * bitrate * 1000. / rate).floor() + pad
    };
    Some(Frame {
        one: version == 3,
        bitrate,
        rate,
        mono: v.u8(o + 3.)? >> 6 == 3,
        samples,
        length,
    })
}

/// A frame at `o` that is followed by another frame or by the end of `v`.
pub fn frame_checked(v: &View, o: f64, end: f64) -> Option<Frame> {
    let f = frame(v, o)?;
    let next = o + f.length;
    if next >= end || next + 4. > v.len() {
        return Some(f);
    }
    frame(v, next).map(|_| f)
}

pub fn mp3_duration(r: &mut Reader, start: f64) -> Option<f64> {
    let v = r.read_least(start, 65536., 4096.);
    let file_end = r.size - start;
    let mut o = 0.;
    let mut found = None;
    while o + 4. <= v.len() {
        found = frame_checked(&v, o, file_end);
        if found.is_some() {
            break;
        }
        o += 1.;
    }
    let f = found?;
    let side = match (f.one, f.mono) {
        (true, true) => 17.,
        (true, false) => 32.,
        (false, true) => 9.,
        (false, false) => 17.,
    };
    let x = o + 4. + side;
    if (v.is(x, b"Xing") || v.is(x, b"Info")) && v.u32(x + 4., false)? & 1 != 0 {
        let flags = v.u32(x + 4., false)?;
        let frames = f64::from(v.u32(x + 8., false)?);
        let mut samples = frames * f.samples;
        // A LAME-style tag after the fields gives the encoder delay and padding.
        let tag = x
            + 12.
            + if flags & 2 != 0 { 4. } else { 0. }
            + if flags & 4 != 0 { 100. } else { 0. }
            + if flags & 8 != 0 { 4. } else { 0. };
        if tag + 24. <= v.len() && v.ascii(tag, 4.)?.chars().all(|c| (' '..='~').contains(&c)) {
            let trim = f64::from(
                (v.u8(tag + 21.)? << 4)
                    + (v.u8(tag + 22.)? >> 4)
                    + (v.u16(tag + 22., false)? & 0xfff),
            );
            if trim < samples {
                samples -= trim;
            }
        }
        if frames > 0. {
            return Some(samples / f.rate);
        }
    }
    if v.is(o + 36., b"VBRI") {
        let frames = f64::from(v.u32(o + 36. + 14., false)?);
        if frames > 0. {
            return Some(frames * f.samples / f.rate);
        }
    }
    Some((r.size - start - o) * 8. / (f.bitrate * 1000.))
}

pub struct Adts {
    length: f64,
    rate: f64,
    samples: f64,
}

/// The ADTS frame at `o`: its byte length, sample rate and samples.
pub fn adts_frame(v: &View, o: f64) -> Option<Adts> {
    if o + 7. > v.len() || v.u8(o)? != 0xff || v.u8(o + 1.)? & 0xf6 != 0xf0 {
        return None;
    }
    let rate = *ADTS_RATES.get(((v.u8(o + 2.)? >> 2) & 0x0f) as usize)?;
    let length = ((v.u8(o + 3.)? & 3) << 11) | (v.u8(o + 4.)? << 3) | (v.u8(o + 5.)? >> 5);
    if length < 7 {
        return None;
    }
    Some(Adts {
        length: length.into(),
        rate: rate.into(),
        samples: f64::from(1024 * ((v.u8(o + 6.)? & 3) + 1)),
    })
}

pub fn adts_duration(r: &mut Reader, start: f64) -> Option<f64> {
    let v = r.read_least(start, 65536., 4096.);
    let mut o = 0.;
    let mut samples = 0.;
    let mut rate = 0.;
    let mut f = adts_frame(&v, 0.);
    while let Some(frame) = f.as_ref().filter(|f| o + f.length <= v.len()) {
        rate = frame.rate;
        samples += frame.samples;
        o += frame.length;
        f = adts_frame(&v, o);
    }
    if rate == 0. || o == 0. {
        return None;
    }
    // Exact when the first read held every frame; an estimate from their average otherwise.
    let audio = r.size - start;
    Some(samples / rate * audio / o)
}
