// A clip's still, sent beside it so the page's thumbnail never loads the clip. It is made by
// ffmpeg when ffmpeg is installed; without it, or when it cannot read the clip, the clip goes
// without one and the page shows no thumbnail.
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

/// Wide enough to lead a block of the FYI list, or a thumbnail's width when that is too heavy; a
/// narrower clip keeps its width.
const WIDTHS: [u32; 2] = [960, 320];
const TIMEOUT: Duration = Duration::from_secs(15);
/// The protocol's POSTER_MAX_BYTES.
const MAX_BYTES: usize = 256 * 1024;

/// The program on PATH, as Bun.which finds it.
pub fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
            .split(';')
            .map(String::from)
            .collect()
    } else {
        vec![String::new()]
    };
    for dir in std::env::split_paths(&path) {
        for ext in &exts {
            let candidate = dir.join(format!("{name}{ext}"));
            if executable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(unix)]
fn executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata()
        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}
#[cfg(not(unix))]
fn executable(path: &Path) -> bool {
    path.is_file()
}

pub fn make_poster(path: &Path) -> Option<Vec<u8>> {
    let ffmpeg = which("ffmpeg")?;
    // Half a second in, past a fade from black; a clip shorter than that gives its first frame.
    for at in ["0.5", "0"] {
        for width in WIDTHS {
            // One frame, scaled down, as a JPEG on stdout.
            let mut command = Command::new(&ffmpeg);
            command
                .args(["-v", "error", "-nostdin", "-ss", at, "-i"])
                .arg(path)
                .args(["-frames:v", "1", "-vf"])
                .arg(format!("scale='min({width},iw)':-1"))
                .args(["-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe", "-"]);
            let Some(still) = run(command, TIMEOUT, false).filter(|s| !s.is_empty()) else {
                break;
            };
            if still.len() <= MAX_BYTES {
                return Some(still);
            }
        }
    }
    None
}

/// What the command writes on stdout, or on stderr when `stderr` is set, if it succeeds within
/// `timeout`.
pub(super) fn run(mut command: Command, timeout: Duration, stderr: bool) -> Option<Vec<u8>> {
    let (out, err) = if stderr {
        (Stdio::null(), Stdio::piped())
    } else {
        (Stdio::piped(), Stdio::null())
    };
    let mut child = command
        .stdin(Stdio::null())
        .stdout(out)
        .stderr(err)
        .spawn()
        .ok()?;
    let mut stream: Box<dyn Read + Send> = if stderr {
        Box::new(child.stderr.take()?)
    } else {
        Box::new(child.stdout.take()?)
    };
    let reader = thread::spawn(move || {
        let mut bytes = vec![];
        stream.read_to_end(&mut bytes).map(|_| bytes)
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait().ok()? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        thread::sleep(Duration::from_millis(10));
    };
    let bytes = reader.join().ok()?.ok()?;
    status.success().then_some(bytes)
}
