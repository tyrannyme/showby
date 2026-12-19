// Matroska and WebM: the length is Segment/Info/Duration in TimecodeScale units. Segment
// children are walked by header until the first Cluster; when Info is not among them, the
// SeekHead says where it is.
use super::bytes::{Reader, View};
use std::collections::HashMap;

const EBML: f64 = 0x1a45dfa3 as f64;
const DOC_TYPE: f64 = 0x4282 as f64;
const SEGMENT: f64 = 0x18538067 as f64;
const SEEK_HEAD: f64 = 0x114d9b74 as f64;
const SEEK: f64 = 0x4dbb as f64;
const SEEK_ID: f64 = 0x53ab as f64;
const SEEK_POSITION: f64 = 0x53ac as f64;
const INFO: f64 = 0x1549a966 as f64;
const TIMECODE_SCALE: f64 = 0x2ad7b1 as f64;
const DURATION: f64 = 0x4489 as f64;
const TRACKS: f64 = 0x1654ae6b as f64;
const TRACK_ENTRY: f64 = 0xae as f64;
const TRACK_TYPE: f64 = 0x83 as f64;
const CODEC_ID: f64 = 0x86 as f64;
const CLUSTER: f64 = 0x1f43b675 as f64;

/// Elements whose bodies are read whole are capped at this many bytes.
const MAX_BODY: f64 = 65536.;

#[derive(Clone, Copy)]
struct Element {
    id: f64,
    /// Bytes taken by the id and the size.
    header: f64,
    /// Body size, or -1 when unknown.
    size: f64,
}

fn vint(v: &View, o: f64, keep_marker: bool) -> Option<(f64, f64)> {
    let first = v.u8(o)?;
    let mut length = 1;
    while length <= 8 && first & (0x80 >> (length - 1)) == 0 {
        length += 1;
    }
    if length > 8 {
        return None;
    }
    let mut value = f64::from(if keep_marker {
        first
    } else {
        first & (0xff >> length)
    });
    let mut ones = value == f64::from(0xffu32 >> length);
    for i in 1..length {
        let b = v.u8(o + f64::from(i))?;
        if b != 0xff {
            ones = false;
        }
        value = value * 256. + f64::from(b);
    }
    Some((
        if !keep_marker && ones { -1. } else { value },
        f64::from(length),
    ))
}

fn element(v: &View, o: f64) -> Option<Element> {
    let (id, n) = vint(v, o, true)?;
    let (size, m) = vint(v, o + n, false)?;
    Some(Element {
        id,
        header: n + m,
        size,
    })
}

fn uint(v: &View) -> f64 {
    v.0.iter().fold(0., |x, &b| x * 256. + f64::from(b))
}

fn text(v: &View) -> String {
    let s: String = v.0.iter().map(|&b| char::from(b)).collect();
    s.trim_end_matches('\0').into()
}

/// Visits the children of a body held in memory. None at a short read, or when a visit is.
fn children(v: &View, visit: &mut dyn FnMut(Element, View) -> Option<()>) -> Option<()> {
    let mut o = 0.;
    while o < v.len() {
        let e = element(v, o)?;
        let size = if e.size < 0. {
            v.len() - o - e.header
        } else {
            e.size
        };
        visit(e, v.sub(o + e.header, size))?;
        o += e.header + size;
    }
    Some(())
}

#[derive(Default)]
struct Matroska {
    doc_type: Option<String>,
    has_video: Option<bool>,
    /// The first video track's CodecID, such as V_VP9.
    video: Option<String>,
    duration: Option<f64>,
}

/// Fills `out` as it goes, so a malformed file still yields what came before.
fn read(r: &mut Reader, head: &View, out: &mut Matroska) -> Option<()> {
    let header = element(head, 0.)?;
    if header.id != EBML || header.size < 0. {
        return Some(());
    }
    let _ = children(&head.sub(header.header, header.size), &mut |e, body| {
        if e.id == DOC_TYPE {
            out.doc_type = Some(text(&body));
        }
        Some(())
    });

    let seg_at = header.header + header.size;
    let seg = element(&r.read(seg_at, 16.), 0.)?;
    if seg.id != SEGMENT {
        return Some(());
    }
    let seg_data = seg_at + seg.header;
    let seg_end = if seg.size < 0. {
        r.size
    } else {
        r.size.min(seg_data + seg.size)
    };

    let mut info: Option<View> = None;
    let mut tracks: Option<View> = None;
    let mut seeks = HashMap::<u64, f64>::new();
    let mut pos = seg_data;
    let mut i = 0;
    while i < 64 && pos < seg_end {
        let e = element(&r.read(pos, 16.), 0.)?;
        if e.id == CLUSTER || e.size < 0. {
            break;
        }
        if e.id == INFO {
            info = Some(r.read(pos + e.header, e.size.min(MAX_BODY)));
        } else if e.id == TRACKS {
            tracks = Some(r.read(pos + e.header, e.size.min(MAX_BODY)));
        } else if e.id == SEEK_HEAD {
            let body = r.read(pos + e.header, e.size.min(MAX_BODY));
            let _ = children(&body, &mut |seek, s| {
                if seek.id != SEEK {
                    return Some(());
                }
                let mut id = 0.;
                let mut at = -1.;
                let _ = children(&s, &mut |f, b| {
                    if f.id == SEEK_ID {
                        id = uint(&b);
                    }
                    if f.id == SEEK_POSITION {
                        at = uint(&b);
                    }
                    Some(())
                });
                if id != 0. && at >= 0. {
                    seeks.insert(id.to_bits(), at);
                }
                Some(())
            });
        }
        if info.is_some() && tracks.is_some() {
            break;
        }
        pos += e.header + e.size;
        i += 1;
    }

    // None when a read failed, Some(None) when the SeekHead does not name it.
    let mut fetch = |id: f64| -> Option<Option<View>> {
        let Some(&at) = seeks.get(&id.to_bits()) else {
            return Some(None);
        };
        let e = element(&r.read(seg_data + at, 16.), 0.)?;
        if e.id != id || e.size < 0. {
            return Some(None);
        }
        Some(Some(r.read(seg_data + at + e.header, e.size.min(MAX_BODY))))
    };
    if info.is_none() {
        info = fetch(INFO)?;
    }
    if tracks.is_none() {
        tracks = fetch(TRACKS).flatten();
    }

    if let Some(tracks) = &tracks {
        let mut video = false;
        let _ = children(tracks, &mut |entry, body| {
            if entry.id != TRACK_ENTRY {
                return Some(());
            }
            let mut is_video = false;
            let mut codec = None;
            children(&body, &mut |f, b| {
                if f.id == TRACK_TYPE && uint(&b) == 1. {
                    is_video = true;
                }
                if f.id == CODEC_ID {
                    codec = Some(text(&b));
                }
                Some(())
            })?;
            if is_video {
                video = true;
            }
            if is_video && codec.is_some() && out.video.is_none() {
                out.video = codec;
            }
            Some(())
        });
        out.has_video = Some(video);
    }

    if let Some(info) = &info {
        let mut scale = 1_000_000.;
        let mut duration = None;
        let _ = children(info, &mut |f, b| {
            if f.id == TIMECODE_SCALE {
                scale = uint(&b);
            }
            if f.id == DURATION {
                duration = Some(if b.len() == 4. {
                    b.f32(0.)?
                } else {
                    b.f64(0.)?
                });
            }
            Some(())
        });
        if let Some(d) = duration.filter(|&d| d > 0.) {
            out.duration = Some(d * scale / 1e9);
        }
    }
    Some(())
}

pub fn is_ebml(head: &View) -> bool {
    head.len() >= 4. && head.u32(0., false) == Some(0x1a45dfa3)
}

pub fn matroska(r: &mut Reader, head: &View) -> (String, Option<f64>, Option<String>) {
    let mut m = Matroska::default();
    let _ = read(r, head, &mut m);
    let kind = if m.has_video == Some(false) {
        "audio"
    } else {
        "video"
    };
    let mime = if m.doc_type.as_deref() == Some("webm") {
        format!("{kind}/webm")
    } else {
        format!("{kind}/x-matroska")
    };
    (mime, m.duration, m.video)
}
