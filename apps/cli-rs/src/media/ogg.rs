// Ogg: the first page names the codec; the last page of that stream holds its granule position,
// which is a sample count (or, for Theora, a frame count).
use super::bytes::{Reader, View};

/// Big enough to hold the start of the last page: a page is at most 65307 bytes.
const TAIL: f64 = 65536. + 512.;

enum Codec {
    Opus { pre_skip: f64 },
    Vorbis { rate: f64 },
    Flac { rate: f64 },
    Theora { fps: f64, shift: u32 },
    Unknown,
}

fn first_page(v: &View) -> Option<Option<(u32, Codec)>> {
    if !v.is(0., b"OggS") || v.u8(4.)? != 0 {
        return Some(None);
    }
    let serial = v.u32(14., true)?;
    let p = 27. + f64::from(v.u8(26.)?);
    let codec = if v.is(p, b"OpusHead") {
        Codec::Opus {
            pre_skip: v.u16(p + 10., true)?.into(),
        }
    } else if v.is(p, b"\x01vorbis") {
        Codec::Vorbis {
            rate: v.u32(p + 12., true)?.into(),
        }
    } else if v.is(p, b"\x7fFLAC") {
        let si = p + 17.;
        let rate = (v.u8(si + 10.)? << 12) | (v.u8(si + 11.)? << 4) | (v.u8(si + 12.)? >> 4);
        Codec::Flac { rate: rate.into() }
    } else if v.is(p, b"\x80theora") {
        let num = f64::from(v.u32(p + 22., false)?);
        let den = f64::from(v.u32(p + 26., false)?);
        let shift = ((v.u8(p + 40.)? & 0x03) << 3) | (v.u8(p + 41.)? >> 5);
        Codec::Theora {
            fps: if den != 0. { num / den } else { 0. },
            shift,
        }
    } else {
        Codec::Unknown
    };
    Some(Some((serial, codec)))
}

/// The type the first page implies.
pub fn mime(head: &View) -> &'static str {
    match first_page(head).flatten() {
        Some((_, Codec::Theora { .. })) => "video/ogg",
        Some((_, Codec::Opus { .. } | Codec::Vorbis { .. } | Codec::Flac { .. })) => "audio/ogg",
        _ => "application/ogg",
    }
}

pub fn duration(r: &mut Reader, head: &View) -> Option<f64> {
    let (serial, codec) = first_page(head)??;
    if matches!(codec, Codec::Unknown) {
        return None;
    }
    let start = (r.size - TAIL).max(0.);
    let tail = r.read(start, r.size - start);
    let mut granule = -1.;
    let mut o = tail.len() - 27.;
    while o >= 0. {
        if tail.is(o, b"OggS")
            && tail.u8(o + 4.)? == 0
            && tail.u32(o + 14., true)? == serial
            && !(tail.u32(o + 6., false)? == u32::MAX && tail.u32(o + 10., false)? == u32::MAX)
        {
            granule = tail.u64(o + 6., true)?;
            break;
        }
        o -= 1.;
    }
    if granule < 0. {
        return None;
    }
    match codec {
        Codec::Opus { pre_skip } => Some((granule - pre_skip).max(0.) / 48000.),
        Codec::Vorbis { rate } | Codec::Flac { rate } => (rate != 0.).then(|| granule / rate),
        Codec::Theora { fps, shift } => {
            let step = 2f64.powi(shift as i32);
            let frames = (granule / step).floor() + granule % step;
            (fps != 0.).then(|| frames / fps)
        }
        Codec::Unknown => None,
    }
}
