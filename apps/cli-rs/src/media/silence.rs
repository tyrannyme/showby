// A sound nobody could hear is refused before it goes up: the person would play it, see a flat
// line and have to say so. Its peak is read from the samples of a plain PCM WAV here, and from
// any other sound by ffmpeg's volumedetect when ffmpeg is installed. Without a way to read it,
// on a decoder error or after a few seconds, the sound goes through unchecked.
use super::{
    Probed,
    poster::{run, which},
};
use crate::args::to_fixed;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

/// The loudest a silent sound gets, in dB below full scale. Digital silence reads -91 dB in
/// ffmpeg (-inf in a WAV), encoder and dither noise stays under -70, and a sound made to be heard,
/// even a quiet one, peaks well above -60, a thousandth of full scale.
pub const SILENT_DB: f64 = -60.;
const TIMEOUT: Duration = Duration::from_secs(10);

/// The peak of a plain PCM WAV (8, 16, 24 or 32-bit integers, or 32-bit floats) in dB below full
/// scale, or None for one it cannot read.
pub fn wav_peak(path: &Path) -> Option<f64> {
    let mut file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let mut head = [0u8; 12];
    file.read_exact(&mut head).ok()?;
    if &head[0..4] != b"RIFF" || &head[8..12] != b"WAVE" {
        return None;
    }
    let u16le = |b: &[u8], at: usize| u16::from_le_bytes([b[at], b[at + 1]]);
    let mut format: Option<(u16, u16)> = None;
    let mut at = 12u64;
    while at + 8 <= size {
        let mut chunk = [0u8; 8];
        file.seek(SeekFrom::Start(at)).ok()?;
        file.read_exact(&mut chunk).ok()?;
        let len = u64::from(u32::from_le_bytes(chunk[4..8].try_into().ok()?));
        if &chunk[0..4] == b"fmt " && len >= 16 {
            let mut fmt = vec![0u8; len.min(40) as usize];
            file.read_exact(&mut fmt).ok()?;
            let code = u16le(&fmt, 0);
            // WAVE_FORMAT_EXTENSIBLE names its format in the first two bytes of its subformat.
            let code = if code == 0xfffe && fmt.len() >= 26 {
                u16le(&fmt, 24)
            } else {
                code
            };
            format = Some((code, u16le(&fmt, 14)));
        } else if &chunk[0..4] == b"data"
            && let Some((code, bits)) = format
        {
            if !((code == 1 && matches!(bits, 8 | 16 | 24 | 32)) || (code == 3 && bits == 32)) {
                return None;
            }
            let width = usize::from(bits / 8);
            let end = size.min(at + 8 + len);
            let mut left = end - (at + 8);
            let mut peak = 0f64;
            let mut buf = vec![0u8; width * 65536];
            while left > 0 {
                let n = (buf.len() as u64).min(left) as usize;
                file.read_exact(&mut buf[..n]).ok()?;
                left -= n as u64;
                for s in buf[..n].chunks_exact(width) {
                    let v = match (code, bits) {
                        (3, _) => f64::from(f32::from_le_bytes(s.try_into().ok()?)),
                        (_, 8) => (f64::from(s[0]) - 128.) / 128.,
                        (_, 16) => f64::from(i16::from_le_bytes([s[0], s[1]])) / 32768.,
                        (_, 24) => {
                            f64::from(i32::from_le_bytes([0, s[0], s[1], s[2]]) >> 8) / 8388608.
                        }
                        _ => f64::from(i32::from_le_bytes(s.try_into().ok()?)) / 2147483648.,
                    };
                    peak = peak.max(v.abs());
                }
            }
            return Some(20. * peak.log10());
        }
        at += 8 + len + len % 2;
    }
    None
}

/// The peak ffmpeg's volumedetect reads from the first sound track, or None.
pub fn decoded_peak(path: &Path, ffmpeg: Option<PathBuf>) -> Option<f64> {
    let mut command = Command::new(ffmpeg?);
    command
        .args(["-hide_banner", "-nostats", "-nostdin", "-i"])
        .arg(path)
        .args(["-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"]);
    let said = String::from_utf8_lossy(&run(command, TIMEOUT, true)?).into_owned();
    let found = said
        .rmatch_indices("max_volume: ")
        .find_map(|(at, _)| said[at + 12..].split_once(" dB").map(|(n, _)| n))?;
    if found == "-inf" {
        return Some(f64::NEG_INFINITY);
    }
    found.parse().ok().filter(|n: &f64| n.is_finite())
}

/// What refuses every sound among `paths` whose peak is below SILENT_DB, naming each, or None.
pub fn silent_sounds(paths: &[PathBuf], probes: &[Probed]) -> Option<String> {
    let mut silent = vec![];
    for (path, probed) in paths.iter().zip(probes) {
        let Some(mime) = probed.mime.as_deref().filter(|m| m.starts_with("audio/")) else {
            continue;
        };
        let peak = if mime == "audio/wav" {
            wav_peak(path)
        } else {
            None
        }
        .or_else(|| decoded_peak(path, which("ffmpeg")));
        let Some(peak) = peak.filter(|&p| p < SILENT_DB) else {
            continue;
        };
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        silent.push(if peak == f64::NEG_INFINITY {
            format!("{name} is silent: every sample in it is zero.")
        } else {
            format!(
                "{name} is silent: nothing in it is louder than {} dB.",
                to_fixed(peak, 1)
            )
        });
    }
    if silent.is_empty() {
        return None;
    }
    silent.push(
        if silent.len() == 1 {
            "Render it again and play it before you send it."
        } else {
            "Render them again and play them before you send them."
        }
        .into(),
    );
    Some(silent.join("\n"))
}
