// ISO base media (mp4, mov, m4a): the length is in moov/mvhd. moov may sit after a large mdat,
// so top-level boxes are walked by reading only their headers.
use super::bytes::{Reader, View};

/// The type for an ftyp box at the start of the file, or None.
pub fn mime(head: &View) -> Option<&'static str> {
    if !head.is(4., b"ftyp") {
        return None;
    }
    let size = head.len().min(f64::from(head.u32(0., false)?));
    let mut brands = vec![];
    let mut o = 8.;
    while o + 4. <= size {
        brands.push(head.ascii(o, 4.)?);
        o += if o == 8. { 8. } else { 4. };
    }
    let major = brands.first().map_or("", String::as_str);
    Some(
        if major == "avif" || major == "avis" || brands.iter().any(|b| b == "avif") {
            "image/avif"
        } else if ["heic", "heix", "mif1", "msf1"].contains(&major) {
            "image/heic"
        } else if major == "qt  " {
            "video/quicktime"
        } else if ["M4A ", "M4B ", "M4P ", "F4A ", "F4B "].contains(&major) {
            "audio/mp4"
        } else {
            "video/mp4"
        },
    )
}

/// QuickTime files from old tools may start with a box other than ftyp.
pub fn bare_mov(head: &View) -> Option<bool> {
    let named = [b"moov", b"mdat", b"wide", b"pnot"]
        .iter()
        .any(|t| head.is(4., *t));
    Some(named && head.u32(0., false)? >= 8)
}

/// Box headers one probe reads at most.
const MAX_BOXES: u32 = 64;

#[derive(Clone, Copy)]
struct Box {
    offset: f64,
    header: f64,
    size: f64,
}

impl Box {
    fn inside(self) -> (f64, f64) {
        (self.offset + self.header, self.offset + self.size)
    }
}

/// The box of `kind` among those from `start` to `end`. None inside means the box is missing,
/// and an outer None that a read ran past the end of what was read.
fn find(
    r: &mut Reader,
    budget: &mut u32,
    start: f64,
    end: f64,
    kind: &[u8],
) -> Option<Option<Box>> {
    let mut offset = start;
    while *budget > 0 && offset + 8. <= end {
        let h = r.read(offset, 16.);
        if h.len() < 8. {
            return Some(None);
        }
        let mut size = f64::from(h.u32(0., false)?);
        let mut header = 8.;
        if size == 1. {
            if h.len() < 16. {
                return Some(None);
            }
            size = h.u64(8., false)?;
            header = 16.;
        } else if size == 0. {
            size = end - offset;
        }
        if size < header {
            return Some(None);
        }
        if h.is(4., kind) {
            return Some(Some(Box {
                offset,
                header,
                size: size.min(end - offset),
            }));
        }
        offset += size;
        *budget -= 1;
    }
    Some(None)
}

pub struct Track {
    pub codec: String,
    pub size: Option<(f64, f64)>,
}

/// The first video track: its sample entry type (avc1, hvc1, vp09, av01, mp4v…), from
/// moov/trak/mdia/minf/stbl/stsd, and its display size, from the track header (tkhd).
pub fn video_track(r: &mut Reader) -> Option<Track> {
    let budget = &mut { MAX_BOXES };
    let moov = find(r, budget, 0., r.size, b"moov")??;
    let end = moov.offset + moov.size;
    let mut at = moov.offset + moov.header;
    while at < end {
        let trak = find(r, budget, at, end, b"trak")??;
        at = trak.offset + trak.size;
        let (s, e) = trak.inside();
        let Some(mdia) = find(r, budget, s, e, b"mdia")? else {
            continue;
        };
        let (s, e) = mdia.inside();
        let Some(hdlr) = find(r, budget, s, e, b"hdlr")? else {
            continue;
        };
        // version and flags, pre_defined, then the handler type.
        if !r.read(hdlr.offset + hdlr.header + 8., 4.).is(0., b"vide") {
            continue;
        }
        let mut stsd = None;
        if let Some(minf) = find(r, budget, s, e, b"minf")? {
            let (s, e) = minf.inside();
            if let Some(stbl) = find(r, budget, s, e, b"stbl")? {
                let (s, e) = stbl.inside();
                stsd = find(r, budget, s, e, b"stsd")?;
            }
        }
        let stsd = stsd?;
        // version and flags, the entry count, then the first entry's size and type.
        let entry = r.read(stsd.offset + stsd.header + 8., 8.);
        if entry.len() != 8. {
            return None;
        }
        let mut track = Track {
            codec: entry.ascii(4., 4.)?,
            size: None,
        };
        let (s, e) = trak.inside();
        if let Some(tkhd) = find(r, budget, s, e, b"tkhd")? {
            // After the times, ids, layer, volume and matrix: width and height in 16.16 fixed point.
            let h = r.read(tkhd.offset + tkhd.header, 96.);
            let at = if h.len() > 0. && h.u8(0.)? == 1 {
                88.
            } else {
                76.
            };
            if h.len() >= at + 8. {
                let width = (f64::from(h.u32(at, false)?) / 65536.).round();
                let height = (f64::from(h.u32(at + 4., false)?) / 65536.).round();
                if width > 0. && height > 0. {
                    track.size = Some((width, height));
                }
            }
        }
        return Some(track);
    }
    None
}

pub fn duration(r: &mut Reader) -> Option<f64> {
    // Past the budget the length is unknown, as for a file with no moov.
    let budget = &mut { MAX_BOXES };
    let moov = find(r, budget, 0., r.size, b"moov")??;
    let (start, end) = moov.inside();
    let mvhd = find(r, budget, start, end, b"mvhd")??;
    let v = r.read(mvhd.offset + mvhd.header, 32.);
    let long = v.u8(0.)? == 1;
    let timescale = f64::from(v.u32(if long { 20. } else { 12. }, false)?);
    let mut duration = if long {
        v.u64(24., false)?
    } else {
        f64::from(v.u32(16., false)?)
    };
    let unknown = if long {
        v.u32(24., false)? == u32::MAX && v.u32(28., false)? == u32::MAX
    } else {
        duration == f64::from(u32::MAX)
    };
    if unknown || duration == 0. {
        // A fragmented file may carry its length in moov/mvex/mehd instead.
        duration = 0.;
        if let Some(mvex) = find(r, budget, start, end, b"mvex")? {
            let (s, e) = mvex.inside();
            if let Some(mehd) = find(r, budget, s, e, b"mehd")? {
                let m = r.read(mehd.offset + mehd.header, 12.);
                duration = if m.u8(0.)? == 1 {
                    m.u64(4., false)?
                } else {
                    f64::from(m.u32(4., false)?)
                };
            }
        }
    }
    (timescale > 0. && duration > 0.).then(|| duration / timescale)
}
