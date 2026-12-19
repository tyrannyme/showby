use crate::{Args, Exit, Result, Value, api::Client, json, list, text};
use chrono::{DateTime, SecondsFormat, Utc};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    time::SystemTime,
};

pub fn var(name: &str) -> Option<String> {
    env::var(name).ok().filter(|s| !s.is_empty())
}

pub fn home() -> PathBuf {
    if let Some(path) = var("SHOWBY_HOME") {
        return absolute(&path);
    }
    let base = var("HOME")
        .or_else(|| var("USERPROFILE"))
        .map(PathBuf::from)
        .or_else(env::home_dir)
        .unwrap_or_default();
    let data = if cfg!(windows) {
        var("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| base.join("AppData/Local"))
    } else if cfg!(target_os = "macos") {
        base.join("Library/Application Support")
    } else {
        var("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| base.join(".local/share"))
    };
    data.join("showby")
}

/// A file's text as the CLI reads it: bad UTF-8 becomes U+FFFD, and a byte order mark stays.
pub fn read_text(path: &Path) -> std::io::Result<String> {
    Ok(String::from_utf8_lossy(&fs::read(path)?).into_owned())
}

pub fn absolute(path: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for part in env::current_dir()
        .unwrap_or_default()
        .join(path)
        .components()
    {
        if part == std::path::Component::ParentDir {
            out.pop();
        } else {
            out.push(part);
        }
    }
    out
}

pub fn date(ms: i64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms)
        .unwrap()
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}
pub fn now() -> i64 {
    DateTime::<Utc>::from(SystemTime::now()).timestamp_millis()
}
pub fn millis(v: &Value) -> i64 {
    text(v)
        .parse::<DateTime<Utc>>()
        .map_or(0, |d| d.timestamp_millis())
}

pub fn load(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

// Replace atomically, including when tightening permissions on an older file.
pub fn save(path: &Path, value: &Value) -> Result {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    fs::create_dir_all(path.parent().unwrap())?;
    let tmp = path.with_extension(format!(
        "{}.{}.{}.tmp",
        std::process::id(),
        now(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    let result = writeln!(file, "{value:#}").and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    Ok(result?)
}

fn normalize(url: &str) -> String {
    url.trim().trim_end_matches('/').to_string()
}

pub fn server() -> String {
    let saved = load(&home().join("login.json")).unwrap_or_default();
    normalize(
        var("SHOWBY_URL")
            .as_deref()
            .or(saved["url"].as_str())
            .unwrap_or("http://127.0.0.1:4747"),
    )
}

pub fn token_for(url: &str, selected: &str) -> Option<String> {
    if let Some(token) = var("SHOWBY_TOKEN")
        && selected == url
    {
        return Some(token);
    }
    let saved = load(&home().join("login.json"))?;
    if normalize(saved["url"].as_str()?) != url {
        return None;
    }
    saved["token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(String::from)
}

pub fn login(args: &Args) -> Result {
    let raw = args.first();
    if !raw.starts_with("http://") && !raw.starts_with("https://") {
        return Err(Exit::error(
            "showby login needs the Showby address, such as: showby login https://showby.example.com --token sby_…",
        ));
    }
    let url = normalize(raw);
    let mut value = json!({"url":url});
    if let Some(token) = args.get("token") {
        value["token"] = json!(token);
    }
    let path = home().join("login.json");
    save(&path, &value)?;
    println!("saved the login for {url} in {}", path.display());
    let client = Client::new(url, args.get("token").map(String::from));
    match client.empty("me") {
        Err(error) => eprintln!(
            "warning: the login is saved, but checking it failed: {}",
            error.message
        ),
        Ok(me) => {
            let host = if me["host"] == "cloudflare" {
                "on Cloudflare"
            } else {
                "served by the showby command"
            };
            let mut scopes = list(&me["scopes"])
                .iter()
                .map(text)
                .collect::<Vec<_>>()
                .join(", ");
            if scopes.is_empty() {
                scopes.push_str("(none)");
            }
            let mut may = format!("this token has the scopes {scopes}");
            let limits = ["project", "lane"]
                .iter()
                .filter_map(|&key| me[key].as_str().map(|s| format!("{key}s matching \"{s}\"")))
                .collect::<Vec<_>>();
            if !limits.is_empty() {
                may.push_str(&format!(", limited to {}", limits.join(" and ")));
            }
            if me["open"] == true {
                may = "it is in open mode, so every request may do everything".into();
            }
            println!("checked: Showby answers there, {host}; {may}");
        }
    }
    Ok(())
}

/// The project alone, from --project, SHOWBY_PROJECT or the checkout.
pub fn project(args: &Args) -> Result<String> {
    Ok(text(&location(args)?["project"]).into())
}

pub fn location(args: &Args) -> Result<Value> {
    let chosen = |key: &str, name: &str| {
        args.get(key)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| (s.to_owned(), format!("--{key}")))
            .or_else(|| {
                var(name)
                    .map(|s| (s.trim().to_owned(), name.to_owned()))
                    .filter(|(s, _)| !s.is_empty())
            })
    };
    let project = chosen("project", "SHOWBY_PROJECT");
    let lane = chosen("lane", "SHOWBY_LANE");
    let cwd = env::current_dir()?;
    let git = if project.is_none() || lane.is_none() {
        checkout(&cwd)
    } else {
        None
    };
    let clean = |s: &str| {
        let mut n = 0;
        s.replace(['/', '*'], "-")
            .trim()
            .chars()
            .take_while(|c| {
                n += c.len_utf16();
                n <= 100
            })
            .collect::<String>()
    };
    let project = if let Some((s, source)) = project {
        if s.contains(['/', '*']) || s.encode_utf16().count() > 100 {
            return Err(Exit::error(format!(
                "{source} is \"{s}\", which is not a project name. A project name has 1 to 100 characters and no \"/\" or \"*\"; try \"{}\".",
                clean(&s)
            )));
        }
        s
    } else {
        let name = clean(&git.as_ref().map_or_else(|| basename(&cwd), |g| g.0.clone()));
        if name.is_empty() {
            "default".into()
        } else {
            name
        }
    };
    let lane = lane
        .map(|p| p.0)
        .or_else(|| git?.1)
        .unwrap_or_else(|| "main".into());
    Ok(json!({"project":project,"lane":lane}))
}

fn basename(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

fn checkout(cwd: &Path) -> Option<(String, Option<String>)> {
    let dir = cwd.ancestors().find(|p| p.join(".git").exists())?;
    let mut git = dir.join(".git");
    let mut project = basename(dir);
    if git.is_file() {
        let file = fs::read_to_string(&git).ok()?;
        git = dir.join(file.lines().find_map(|s| s.strip_prefix("gitdir:"))?.trim());
        if let Ok(common) = fs::read_to_string(git.join("commondir")) {
            let path = git.join(common.trim()).canonicalize().ok()?;
            let name = basename(&path);
            project = if name == ".git" {
                basename(path.parent()?)
            } else {
                name.trim_end_matches(".git").into()
            };
        }
    }
    let contents = fs::read_to_string(git.join("HEAD")).ok()?;
    let head = contents.trim();
    if head.is_empty() {
        return None;
    }
    let branch = if head == "ref: refs/heads/.invalid" {
        let run = |flags: &[&str]| {
            let output = Command::new("git")
                .args(flags)
                .current_dir(dir)
                .output()
                .ok()?;
            output
                .status
                .success()
                .then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
                .filter(|s| !s.is_empty())
        };
        run(&["symbolic-ref", "-q", "--short", "HEAD"])
            .or_else(|| run(&["rev-parse", "--short=7", "HEAD"]))
    } else if head.len() >= 7
        && head
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        Some(head[..7].into())
    } else {
        head.strip_prefix("ref:")
            .and_then(|s| s.trim().strip_prefix("refs/heads/"))
            .map(String::from)
    };
    Some((project, branch))
}

pub fn open() -> Result {
    use std::process::Stdio;
    let url = Client::connect()?.url;
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = Command::new("xdg-open");
    #[cfg(windows)]
    let mut cmd = Command::new("rundll32.exe");
    #[cfg(windows)]
    cmd.arg("url.dll,FileProtocolHandler");
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    // A browser can outlive the CLI.
    let _opener = cmd
        .arg(&url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| {
            let reason = if e.kind() == std::io::ErrorKind::NotFound {
                format!(
                    "Executable not found in $PATH: \"{}\"",
                    cmd.get_program().to_string_lossy()
                )
            } else {
                e.to_string()
            };
            Exit::error(format!(
                "showby open failed: Could not open a browser ({reason}). Open {url} yourself."
            ))
        })?;
    println!("opened {url}");
    Ok(())
}
