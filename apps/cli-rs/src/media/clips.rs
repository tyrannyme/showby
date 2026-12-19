// Clips made ready for a phone before they are uploaded: an MP4 or MOV whose index (moov) sits
// at the end is rewritten with it at the front, losslessly, and a clip whose bitrate is far
// above what a phone needs is named with the ffmpeg line that makes a lighter one.
use super::{Probed, faststart::Faststart};
use crate::{Result, args::to_fixed};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

/// Containers whose index may sit after the media.
const ISO: [&str; 3] = ["video/mp4", "video/quicktime", "audio/mp4"];

/// A name without its last extension, as `name.replace(/\.[^.]+$/, "")`.
pub fn stem(name: &str) -> &str {
    match name.rfind('.') {
        Some(dot) if dot + 1 < name.len() => &name[..dot],
        _ => name,
    }
}

/// What a phone plays without stalling, by the video's short side: the ceiling in Mbit/s, and
/// the video bitrate to suggest instead.
fn phone_rate(width: f64, height: f64) -> (u32, &'static str) {
    let side = width.min(height);
    if side <= 480. {
        (2, "1M")
    } else if side <= 720. {
        (3, "2M")
    } else if side <= 1080. {
        (6, "4M")
    } else {
        (12, "8M")
    }
}

/// The warning for a clip heavier than a phone needs, or None.
pub fn bitrate_warning(name: &str, bytes: u64, probed: &Probed) -> Option<String> {
    let (width, height) = probed.size?;
    let duration = probed.duration?;
    if !probed.mime.as_deref()?.starts_with("video/") {
        return None;
    }
    let mbits = bytes as f64 * 8. / duration / 1e6;
    let (limit, target) = phone_rate(width, height);
    if mbits <= f64::from(limit) {
        return None;
    }
    let stem = stem(name);
    Some(format!(
        "warning: {name} is {} Mbit/s for {width}×{height} video, over the {limit} Mbit/s a phone needs, so it may stall while it plays. It is sent as it is. Next time encode it lighter, such as:\n  ffmpeg -i {name} -c:v libopenh264 -b:v {target} -pix_fmt yuv420p -movflags +faststart {stem}-phone.mp4   (or -c:v libx264)",
        to_fixed(mbits, 1)
    ))
}

/// The folders of the copies made, removed when dropped.
pub struct Copies(Vec<PathBuf>);

impl Drop for Copies {
    fn drop(&mut self) {
        for dir in &self.0 {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

fn temp_dir() -> io::Result<PathBuf> {
    const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let base = std::env::temp_dir();
    let mut seed = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos() as u64)
        ^ u64::from(std::process::id()) << 32;
    loop {
        let suffix: String = (0..6)
            .map(|_| {
                seed = seed
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                char::from(CHARS[(seed >> 33) as usize % CHARS.len()])
            })
            .collect();
        let dir = base.join(format!("showby-clip-{suffix}"));
        match fs::create_dir(&dir) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            other => return other.map(|()| dir),
        }
    }
}

fn copy_range(from: &mut File, to: &mut impl Write, start: u64, end: u64) -> io::Result<()> {
    from.seek(SeekFrom::Start(start))?;
    io::copy(&mut from.take(end.saturating_sub(start)), to)?;
    Ok(())
}

/// The paths to upload: each MP4, MOV or M4A whose index comes after its media is copied to a
/// temporary file of the same name with the index moved to the front. The copies go when the
/// returned `Copies` is dropped.
pub fn ready_clips(paths: &[PathBuf], probes: &[Probed]) -> Result<(Vec<PathBuf>, Copies)> {
    let mut copies = Copies(vec![]);
    let mut out = vec![];
    for (path, probed) in paths.iter().zip(probes) {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        if !probed.mime.as_deref().is_some_and(|m| ISO.contains(&m)) {
            out.push(path.clone());
            continue;
        }
        match super::faststart(path) {
            Faststart::Fast => out.push(path.clone()),
            Faststart::Stuck(reason) => {
                let fast = match name.rfind('.') {
                    Some(dot) if dot + 1 < name.len() => {
                        format!("{}-fast{}", &name[..dot], &name[dot..])
                    }
                    _ => format!("{name}-fast"),
                };
                eprintln!(
                    "warning: {name} keeps its index (moov) at the end, so a phone must fetch the end before it plays, and it cannot be moved here: {reason}. Next time write it with the index first, such as:\n  ffmpeg -i {name} -c copy -movflags +faststart {fast}"
                );
                out.push(path.clone());
            }
            Faststart::Plan(plan) => {
                let dir = temp_dir()?;
                copies.0.push(dir.clone());
                let copy = dir.join(Path::new(&*name));
                let mut source = File::open(path)?;
                let end = source.metadata()?.len();
                let mut writer = io::BufWriter::new(File::create(&copy)?);
                copy_range(&mut source, &mut writer, 0, plan.at)?;
                writer.write_all(&plan.moov)?;
                copy_range(&mut source, &mut writer, plan.at, plan.moov_start)?;
                copy_range(&mut source, &mut writer, plan.moov_end, end)?;
                writer.flush()?;
                eprintln!(
                    "Moved the index (moov) of {name} to the front, so it plays while it loads; nothing was re-encoded."
                );
                out.push(copy);
            }
        }
    }
    Ok((out, copies))
}
