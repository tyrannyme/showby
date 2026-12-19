// The media probe: a file's type from its first bytes, and for clips and sounds its length in
// seconds, parsed from the container, as the reference's core probe does. It reads a head
// chunk and then seeks, through a Reader that keeps what it read.
mod audio;
mod bytes;
mod clips;
mod ebml;
mod faststart;
mod mp4;
mod mpeg;
mod ogg;
mod png;
mod poster;
mod silence;

pub use clips::{bitrate_warning, ready_clips, stem};
pub use png::fully_transparent;
pub use poster::make_poster;
pub use silence::silent_sounds;

use bytes::{Reader, View};
use std::{fs::File, path::Path};

/// The first read. Most containers keep everything the probe needs inside it.
const HEAD: f64 = 65536.;

/// A longer length is a corrupt header, not a real file: it is treated as unknown.
const MAX_SECONDS: f64 = 7. * 24. * 60. * 60.;

const BY_EXTENSION: [(&str, &str); 38] = [
    ("mp4", "video/mp4"),
    ("m4v", "video/mp4"),
    ("mov", "video/quicktime"),
    ("m4a", "audio/mp4"),
    ("webm", "video/webm"),
    ("mkv", "video/x-matroska"),
    ("mka", "audio/x-matroska"),
    ("wav", "audio/wav"),
    ("mp3", "audio/mpeg"),
    ("ogg", "audio/ogg"),
    ("oga", "audio/ogg"),
    ("opus", "audio/ogg"),
    ("ogv", "video/ogg"),
    ("flac", "audio/flac"),
    ("aac", "audio/aac"),
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("avif", "image/avif"),
    ("svg", "image/svg+xml"),
    ("ico", "image/x-icon"),
    ("bmp", "image/bmp"),
    ("html", "text/html"),
    ("htm", "text/html"),
    ("pdf", "application/pdf"),
    ("glb", "model/gltf-binary"),
    ("gltf", "model/gltf+json"),
    ("json", "application/json"),
    ("txt", "text/plain"),
    ("md", "text/markdown"),
    ("csv", "text/csv"),
    ("css", "text/css"),
    ("js", "text/javascript"),
    ("mjs", "text/javascript"),
    ("zip", "application/zip"),
    ("wasm", "application/wasm"),
];

/// The type for a file name's extension, or None.
fn mime_from_name(name: &str) -> Option<&'static str> {
    let (_, ext) = name.rsplit_once('.')?;
    if ext.contains('/') {
        return None;
    }
    let ext = ext.to_lowercase();
    BY_EXTENSION
        .iter()
        .find(|(e, _)| *e == ext)
        .map(|(_, m)| *m)
}

/// Which video codecs a browser plays, by the name their container gives them: an MP4 sample
/// entry or a Matroska CodecID. A codec not listed is not known here, and is let through.
pub fn video_codec(video: &str) -> Option<(&'static str, bool)> {
    const H264: (&str, bool) = ("H.264", true);
    const PART2: (&str, bool) = ("MPEG-4 Part 2", false);
    // Chrome plays HEVC only where the device decodes it in hardware, and Firefox mostly not.
    const HEVC: (&str, bool) = ("HEVC (H.265)", false);
    const PRORES: (&str, bool) = ("ProRes", false);
    const MJPEG: (&str, bool) = ("Motion JPEG", false);
    Some(match video {
        "avc1" | "avc3" | "V_MPEG4/ISO/AVC" => H264,
        "vp09" | "V_VP9" => ("VP9", true),
        "vp08" | "V_VP8" => ("VP8", true),
        "av01" | "V_AV1" => ("AV1", true),
        "mp4v" | "V_MPEG4/ISO/ASP" | "V_MPEG4/ISO/SP" | "V_MPEG4/ISO/AP" => PART2,
        "hvc1" | "hev1" | "V_MPEGH/ISO/HEVC" => HEVC,
        "apch" | "apcn" | "apcs" | "apco" | "ap4h" | "ap4x" | "V_PRORES" => PRORES,
        "mjpa" | "mjpb" | "jpeg" | "V_MJPEG" => MJPEG,
        "V_MPEG2" => ("MPEG-2", false),
        "V_THEORA" => ("Theora", false),
        _ => return None,
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Mp4,
    Wav,
    Mp3,
    Aac,
    Flac,
    Ogg,
    Gif,
    Ebml,
    Still,
    Text,
    None,
}

struct Sniffed {
    kind: Kind,
    mime: Option<String>,
    /// Where the audio starts, after any ID3 tag.
    start: f64,
}

/// The size of an ID3v2 tag at the start, or 0.
fn id3_size(v: &View) -> f64 {
    let byte = |o: f64| v.u8(o).unwrap_or(0);
    if !v.is(0., b"ID3") || 10. > v.len() {
        return 0.;
    }
    let size = (byte(6.) << 21) | (byte(7.) << 14) | (byte(8.) << 7) | byte(9.);
    10. + f64::from(size) + if byte(5.) & 0x10 != 0 { 10. } else { 0. }
}

/// Whitespace as JavaScript's `\s` and `trim` know it, within Latin-1.
fn js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}')
}

fn sniff_text(v: &View) -> Option<&'static str> {
    let o = if v.is(0., b"\xef\xbb\xbf") { 3 } else { 0 };
    let end = v.0.len().min(o + 4096);
    let text: String = v.0.get(o..end)?.iter().map(|&b| char::from(b)).collect();
    let text = text.trim_start_matches(js_space).to_lowercase();
    if !text.starts_with('<') {
        return None;
    }
    // Where `<name` is followed by whitespace or `>`.
    let tag = |name: &str| {
        text.match_indices(name)
            .any(|(i, _)| text[i + name.len()..].starts_with(|c: char| c == '>' || js_space(c)))
    };
    let html_at_start = text
        .strip_prefix("<html")
        .is_some_and(|rest| rest.starts_with(|c: char| c == '>' || js_space(c)));
    if text.starts_with("<!doctype html") || html_at_start {
        return Some("text/html");
    }
    if tag("<svg") && !tag("<html") {
        return Some("image/svg+xml");
    }
    if tag("<html") || tag("<head") || tag("<body") {
        return Some("text/html");
    }
    None
}

fn sniff(r: &mut Reader, head: &View) -> Sniffed {
    let at = |mime: &str, kind: Kind| Sniffed {
        kind,
        mime: Some(mime.into()),
        start: 0.,
    };
    let none = Sniffed {
        kind: Kind::None,
        mime: None,
        start: 0.,
    };
    if head.len() < 4. {
        return none;
    }
    if let Some(ftyp) = mp4::mime(head) {
        let kind = if ftyp.starts_with("image/") {
            Kind::Still
        } else {
            Kind::Mp4
        };
        return at(ftyp, kind);
    }
    if ebml::is_ebml(head) {
        return Sniffed {
            kind: Kind::Ebml,
            mime: None,
            start: 0.,
        };
    }
    let is = |o: f64, s: &[u8]| head.is(o, s);
    if (is(0., b"RIFF") || is(0., b"RF64")) && is(8., b"WAVE") {
        return at("audio/wav", Kind::Wav);
    }
    if is(0., b"RIFF") && is(8., b"WEBP") {
        return at("image/webp", Kind::Still);
    }
    if is(0., b"OggS") {
        return at(ogg::mime(head), Kind::Ogg);
    }
    if is(0., b"fLaC") {
        return at("audio/flac", Kind::Flac);
    }
    for (magic, mime, kind) in [
        (&b"\x89PNG\r\n\x1a\n"[..], "image/png", Kind::Still),
        (b"\xff\xd8\xff", "image/jpeg", Kind::Still),
        (b"GIF87a", "image/gif", Kind::Gif),
        (b"GIF89a", "image/gif", Kind::Gif),
        (b"%PDF-", "application/pdf", Kind::Still),
        (b"glTF", "model/gltf-binary", Kind::Still),
        (b"\0asm", "application/wasm", Kind::Still),
    ] {
        if is(0., magic) {
            return at(mime, kind);
        }
    }

    // Audio after an ID3 tag, or bare frames. The tag may be larger than the head.
    let tag = id3_size(head);
    let audio = if tag != 0. {
        r.read(tag, 64.)
    } else {
        head.clone()
    };
    let after = |mime: &str, kind: Kind| Sniffed {
        kind,
        mime: Some(mime.into()),
        start: tag,
    };
    if tag != 0. && audio.is(0., b"fLaC") {
        return after("audio/flac", Kind::Flac);
    }
    if mpeg::adts_frame(&audio, 0.).is_some() {
        return after("audio/aac", Kind::Aac);
    }
    if tag != 0. || mpeg::frame_checked(head, 0., r.size).is_some() {
        return after("audio/mpeg", Kind::Mp3);
    }
    if mp4::bare_mov(head) == Some(true) {
        return at("video/quicktime", Kind::Mp4);
    }
    if let Some(text) = sniff_text(head) {
        return at(text, Kind::Text);
    }
    none
}

/// A picture's pixels from its header: PNG, GIF, WebP, or a JPEG's frame within the first read.
fn still_size(v: &View, mime: Option<&str>) -> Option<(f64, f64)> {
    let pair = |w: u32, h: u32| Some((f64::from(w), f64::from(h)));
    match mime? {
        "image/png" => pair(v.u32(16., false)?, v.u32(20., false)?),
        "image/gif" => pair(v.u16(6., true)?, v.u16(8., true)?),
        "image/webp" if v.is(12., b"VP8X") => {
            let u24 = |o: f64| Some(v.u8(o)? | (v.u8(o + 1.)? << 8) | (v.u8(o + 2.)? << 16));
            pair(u24(24.)? + 1, u24(27.)? + 1)
        }
        "image/webp" if v.is(12., b"VP8L") => {
            let bits = v.u32(21., true)?;
            pair((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
        }
        "image/webp" if v.is(12., b"VP8 ") => {
            pair(v.u16(26., true)? & 0x3fff, v.u16(28., true)? & 0x3fff)
        }
        "image/jpeg" => {
            let mut o = 2.;
            while o + 9. < v.len() {
                let marker = v.u8(o + 1.)?;
                // Start of frame: any SOFn but DHT (C4), JPG (C8) and DAC (CC).
                if (0xc0..=0xcf).contains(&marker) && ![0xc4, 0xc8, 0xcc].contains(&marker) {
                    return pair(v.u16(o + 7., false)?, v.u16(o + 5., false)?);
                }
                o += 2. + f64::from(v.u16(o + 2., false)?);
            }
            None
        }
        _ => None,
    }
}

fn duration(r: &mut Reader, head: &View, s: &Sniffed) -> Option<f64> {
    match s.kind {
        Kind::Mp4 => mp4::duration(r),
        Kind::Wav => audio::wav_duration(r),
        Kind::Mp3 => mpeg::mp3_duration(r, s.start),
        Kind::Aac => mpeg::adts_duration(r, s.start),
        Kind::Flac => audio::flac_duration(r, s.start),
        Kind::Ogg => ogg::duration(r, head),
        Kind::Gif => audio::gif_duration(r),
        _ => None,
    }
}

/// What a probe found. `video` is the first video track's codec as its container names it: an
/// MP4 sample entry (`avc1`, `mp4v`) or a Matroska CodecID (`V_VP9`). `size` is the video's
/// display size, where the container says it (MP4 and MOV), or a picture's pixels.
#[derive(Default)]
pub struct Probed {
    pub mime: Option<String>,
    pub duration: Option<f64>,
    pub video: Option<String>,
    pub size: Option<(f64, f64)>,
}

/// The type from the bytes (falling back to the name), and the length when the format has one.
pub fn probe(path: &Path) -> Probed {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let by_name = mime_from_name(&name);
    let mut out = Probed::default();
    if let Ok(file) = File::open(path)
        && let Ok(meta) = file.metadata()
    {
        let r = &mut Reader::new(&file, meta.len());
        let head = r.read(0., HEAD);
        let s = sniff(r, &head);
        out.mime = s.mime.clone();
        if matches!(s.kind, Kind::Still | Kind::Gif) {
            out.size = still_size(&head, out.mime.as_deref());
        }
        if s.kind == Kind::Ebml {
            let (mime, seconds, video) = ebml::matroska(r, &head);
            out.mime = Some(mime);
            out.duration = seconds;
            out.video = video;
        } else {
            // An mp4 with a generic brand may still be a sound: trust an .m4a name.
            if out.mime.as_deref() == Some("video/mp4") && by_name == Some("audio/mp4") {
                out.mime = by_name.map(String::from);
            }
            out.duration = duration(r, &head, &s);
            if s.kind == Kind::Mp4
                && let Some(track) = mp4::video_track(r)
            {
                out.video = Some(track.codec);
                if track.size.is_some() {
                    out.size = track.size;
                }
            }
        }
    }
    if out.mime.is_none() {
        out.mime = by_name.map(String::from);
    }
    out.size = out.size.filter(|&(w, h)| w > 0. && h > 0.);
    out.duration = out.duration.filter(|&d| d > 0. && d <= MAX_SECONDS);
    out
}

/// Reads a faststart plan for an MP4, MOV or M4A on disk.
fn faststart(path: &Path) -> faststart::Faststart {
    match File::open(path).and_then(|f| f.metadata().map(|m| (f, m.len()))) {
        Ok((file, size)) => faststart::faststart(&mut Reader::new(&file, size)),
        Err(_) => faststart::Faststart::Fast,
    }
}
