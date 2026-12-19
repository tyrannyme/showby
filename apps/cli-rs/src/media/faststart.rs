// Faststart: an MP4 or MOV whose index (moov) comes after its media (mdat) cannot play until a
// browser has fetched or sought to the end, so a phone stalls. Moving moov to the front, and
// shifting the chunk offsets inside it by its size, is what `ffmpeg -movflags +faststart` does:
// the media bytes are copied as they are, with no re-encode.
use super::bytes::Reader;

/// Top-level boxes read at most. A real file has a handful.
const MAX_TOP: usize = 1024;
/// A moov bigger than this is not read into memory. Hours of video keep it under a few MB.
const MAX_MOOV: f64 = 64. * 1024. * 1024.;
/// Boxes on the way down from moov to the chunk offset tables.
const CONTAINERS: [&[u8]; 5] = [b"moov", b"trak", b"mdia", b"minf", b"stbl"];

struct Top {
    kind: [u8; 4],
    offset: f64,
    size: f64,
}

/// How to rewrite the file: its bytes before `at` (the first mdat), then `moov`, the index with
/// its offsets shifted, then the bytes from `at` to `moov_start`, then those from `moov_end` on.
pub struct Plan {
    pub at: u64,
    pub moov: Vec<u8>,
    pub moov_start: u64,
    pub moov_end: u64,
}

pub enum Faststart {
    Fast,
    Plan(Plan),
    Stuck(&'static str),
}

fn top_boxes(r: &mut Reader) -> Option<Vec<Top>> {
    let mut boxes = vec![];
    let mut offset = 0.;
    while offset + 8. <= r.size {
        if boxes.len() >= MAX_TOP {
            return None;
        }
        let h = r.read_least(offset, 16., 8.);
        if h.len() < 8. {
            return None;
        }
        let mut size = f64::from(h.u32(0., false)?);
        if size == 1. {
            if h.len() < 16. {
                return None;
            }
            size = h.u64(8., false)?;
        } else if size == 0. {
            size = r.size - offset;
        }
        if size < 8. || offset + size > r.size {
            return None;
        }
        boxes.push(Top {
            kind: h.0[4..8].try_into().ok()?,
            offset,
            size,
        });
        offset += size;
    }
    Some(boxes)
}

fn get(moov: &[u8], o: f64) -> Result<f64, &'static str> {
    let o = o as usize;
    let b = moov.get(o..o + 4).ok_or("malformed")?;
    Ok(f64::from(u32::from_be_bytes(b.try_into().unwrap())))
}

fn set(moov: &mut [u8], o: f64, value: f64) {
    let o = o as usize;
    moov[o..o + 4].copy_from_slice(&(value as u32).to_be_bytes());
}

/// Adds `delta` to every chunk offset in [low, high). False when one no longer fits in stco.
fn walk(
    moov: &mut [u8],
    start: f64,
    end: f64,
    delta: f64,
    low: f64,
    high: f64,
) -> Result<bool, &'static str> {
    let mut o = start;
    while o + 8. <= end {
        let mut size = get(moov, o)?;
        let mut header = 8.;
        if size == 1. {
            size = get(moov, o + 8.)? * 2f64.powi(32) + get(moov, o + 12.)?;
            header = 16.;
        } else if size == 0. {
            size = end - o;
        }
        if size < header || o + size > end {
            return Err("malformed");
        }
        let kind = &moov[o as usize + 4..o as usize + 8];
        let body = o + header;
        // A compressed moov (old QuickTime) cannot be patched without inflating it.
        if kind == b"cmov" {
            return Err("compressed");
        }
        if CONTAINERS.contains(&kind) {
            if !walk(moov, body, o + size, delta, low, high)? {
                return Ok(false);
            }
        } else if kind == b"stco" || kind == b"co64" {
            // Version and flags, the entry count, then the offsets.
            let count = get(moov, body + 4.)?;
            let wide = kind == b"co64";
            let step = if wide { 8. } else { 4. };
            if body + 8. + count * step > o + size {
                return Err("malformed");
            }
            let mut e = body + 8.;
            for _ in 0..count as u64 {
                let value = if wide {
                    get(moov, e)? * 2f64.powi(32) + get(moov, e + 4.)?
                } else {
                    get(moov, e)?
                };
                if value >= low && value < high {
                    let moved = value + delta;
                    if wide {
                        set(moov, e, (moved / 2f64.powi(32)).floor());
                        set(moov, e + 4., moved % 2f64.powi(32));
                    } else if moved > f64::from(u32::MAX) {
                        return Ok(false);
                    } else {
                        set(moov, e, moved);
                    }
                }
                e += step;
            }
        }
        o += size;
    }
    Ok(true)
}

/// Whether an MP4 or MOV's moov comes after its first mdat, and how to move it to the front.
pub fn faststart(r: &mut Reader) -> Faststart {
    let Some(boxes) = top_boxes(r) else {
        return Faststart::Fast;
    };
    let find = |kind: &[u8]| boxes.iter().position(|b| b.kind == kind);
    let (Some(moov_at), Some(mdat_at)) = (find(b"moov"), find(b"mdat")) else {
        return Faststart::Fast;
    };
    if moov_at < mdat_at {
        return Faststart::Fast;
    }
    let (moov_box, mdat) = (&boxes[moov_at], &boxes[mdat_at]);
    if boxes.iter().any(|b| &b.kind == b"moof") {
        return Faststart::Stuck("it is fragmented (moof boxes)");
    }
    if moov_box.size > MAX_MOOV {
        return Faststart::Stuck("its moov is too big to move");
    }
    let mut moov = r.read(moov_box.offset, moov_box.size).0;
    if moov.len() as f64 != moov_box.size {
        return Faststart::Stuck("its moov could not be read");
    }
    // Everything from the first mdat up to moov moves later by moov's size; the rest stays put.
    let len = moov.len() as f64;
    match walk(
        &mut moov,
        0.,
        len,
        moov_box.size,
        mdat.offset,
        moov_box.offset,
    ) {
        Ok(true) => (),
        Ok(false) => return Faststart::Stuck("its offsets would pass 4 GB in a 32-bit table"),
        Err("compressed") => return Faststart::Stuck("its moov is compressed"),
        Err(_) => return Faststart::Stuck("its moov is malformed"),
    }
    Faststart::Plan(Plan {
        at: mdat.offset as u64,
        moov,
        moov_start: moov_box.offset as u64,
        moov_end: (moov_box.offset + moov_box.size) as u64,
    })
}
