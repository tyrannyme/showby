use crate::ask::digest_bytes;
use crate::{Result, Value, config, json, text};
use std::{
    fs::{self, File},
    path::{Path, PathBuf},
    process,
};

pub fn dir() -> PathBuf {
    config::home().join("wakes")
}

pub fn key(url: &str, id: i64) -> String {
    format!("{}-{id}", &digest_bytes(url.as_bytes())[..12])
}

fn asker_path(server: &str, id: i64) -> PathBuf {
    dir().join("askers").join(key(server, id))
}

fn digest(s: &str) -> String {
    digest_bytes(s.as_bytes())[..12].to_string()
}

fn readers_dir(server: &str, session: &str) -> PathBuf {
    dir()
        .join("readers")
        .join(format!("{}-{}", digest(server), digest(session)))
}

/// Remembers the session that reads an ask's answer, and that it reads the ask's lane.
pub fn remember_reader(server: &str, ask: &Value, session: &str, token: Option<&str>) -> Result {
    config::save(
        &asker_path(server, ask["id"].as_i64().unwrap_or(0)),
        &json!(session),
    )?;
    // One file per lane and token, so asks made at once never overwrite each other's.
    let mut lane = json!({"project": ask["project"], "lane": ask["lane"]});
    if let Some(token) = token {
        lane["token"] = json!(token);
    }
    let name = format!("{}.json", digest(&lane.to_string()));
    config::save(&readers_dir(server, session).join(name), &lane)
}

/// Every lane a session asked in, or was asked for in, on this machine.
pub fn reader_lanes(server: &str, session: &str) -> Vec<Value> {
    let root = readers_dir(server, session);
    entries(&root)
        .iter()
        .filter_map(|name| config::load(&root.join(name)))
        .collect()
}

/// The session that reads an ask's answer on this machine, if one is known.
pub fn reader_of(server: &str, id: i64) -> Option<String> {
    config::load(&asker_path(server, id)).and_then(|v| v.as_str().map(String::from))
}

/// A held ask's wake is keyed apart from the wake of the agent that asked.
pub fn key_of(wake: &Value) -> String {
    let key = key(
        text(&wake["server"]),
        wake["askId"].as_i64().unwrap_or_default(),
    );
    if wake["held"].is_null() {
        key
    } else {
        format!("{key}-held")
    }
}

fn rung_path(server: &str, session: &str, what: &str) -> PathBuf {
    let digest = |s: &str| digest_bytes(s.as_bytes())[..12].to_string();
    dir()
        .join("rung")
        .join(format!("{}-{}.{what}", digest(server), digest(session)))
}

/// When a session's doorbell last rang ("at"), and the asks it covers until the session reads
/// them ("asks"). Only the waker writes it.
pub fn rung_for(server: &str, session: &str) -> Value {
    config::load(&rung_path(server, session, "json"))
        .filter(|v| v["asks"].is_array())
        .unwrap_or_else(|| json!({"asks": []}))
}

pub fn set_rung(server: &str, session: &str, rung: &Value) -> Result {
    config::save(&rung_path(server, session, "json"), rung)
}

/// `showby answers` listed the session's held asks then: those it was rung for before are read.
/// A file of its own, so it never races the waker's.
pub fn set_looked(server: &str, session: &str, at: &str) -> Result {
    config::save(&rung_path(server, session, "looked"), &json!(at))
}

pub fn looked_at(server: &str, session: &str) -> String {
    config::load(&rung_path(server, session, "looked"))
        .and_then(|v| v.as_str().map(String::from))
        .unwrap_or_default()
}

// Bun holds a SQLite EXCLUSIVE transaction here. On Unix SQLite uses byte-range
// locks, so flock on the same file would let the two implementations run together.
pub fn lock() -> Result<Option<File>> {
    fs::create_dir_all(dir())?;
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir().join("waker.lock"))?;
    #[cfg(unix)]
    {
        use rustix::fs::{FlockOperation, fcntl_lock};
        match fcntl_lock(&file, FlockOperation::NonBlockingLockExclusive) {
            Err(rustix::io::Errno::AGAIN | rustix::io::Errno::ACCESS) => return Ok(None),
            Err(err) => return Err(std::io::Error::from(err).into()),
            Ok(()) => (),
        }
    }
    #[cfg(windows)]
    match file.try_lock() {
        Ok(()) => (),
        Err(std::fs::TryLockError::WouldBlock) => return Ok(None),
        Err(std::fs::TryLockError::Error(e)) => return Err(e.into()),
    }
    Ok(Some(file))
}

/// The JSON files in a folder, in the order the system lists them, as the reference reads them.
fn entries(path: &Path) -> Vec<String> {
    fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|s| s.ends_with(".json"))
        .collect()
}

pub fn hold_path(server: &str, pattern: &str) -> PathBuf {
    let digest = |s: &str| digest_bytes(s.as_bytes())[..12].to_string();
    dir()
        .join("holds")
        .join(format!("{}-{}.json", digest(server), digest(pattern)))
}

/// Every hold's wake, each a setting that makes a wake for each ask its pattern holds.
pub fn holds() -> Vec<Value> {
    let root = dir().join("holds");
    entries(&root)
        .iter()
        .filter_map(|name| config::load(&root.join(name)))
        .collect()
}

pub fn recover() -> Result {
    let running = dir().join("running");
    for name in entries(&running) {
        if let Some((pid, file)) = name.split_once('~')
            && pid.parse::<u32>().is_ok()
        {
            let _ = fs::rename(running.join(&name), dir().join(file));
        }
    }
    Ok(())
}

fn read(path: &Path) -> Option<Value> {
    let mut wake = config::load(path)?;
    let lane = wake["lane"].as_str()?.to_owned();
    wake["server"].as_str()?;
    wake["askId"].as_i64()?;
    wake["command"].as_str()?;
    wake["cwd"].as_str()?;
    if !wake["project"].is_string() {
        if let Some((p, l)) = lane.split_once('/')
            && !p.is_empty()
            && !l.is_empty()
            && p.encode_utf16().count() <= 100
            && !p.contains('*')
            && p.trim() == p
        {
            wake["project"] = json!(p);
            wake["lane"] = json!(l);
        } else {
            wake["project"] = json!("default");
        }
    }
    Some(wake)
}

pub struct Stored {
    pub key: String,
    pub wake: Value,
}

pub fn waiting() -> Vec<Stored> {
    let root = dir();
    entries(&root)
        .into_iter()
        .filter_map(|name| {
            let wake = read(&root.join(&name))?;
            Some(Stored {
                key: name.strip_suffix(".json")?.to_owned(),
                wake,
            })
        })
        .collect()
}

fn running(key: &str) -> PathBuf {
    dir()
        .join("running")
        .join(format!("{}~{key}.json", process::id()))
}

pub fn owned(key: &str) -> bool {
    running(key).exists()
        || ["", "done", "failed"]
            .iter()
            .any(|folder| dir().join(folder).join(format!("{key}.json")).exists())
}

pub struct Claim {
    pub key: String,
    pub wake: Value,
    path: PathBuf,
}

impl Claim {
    pub fn take(key: &str) -> Result<Option<Self>> {
        let path = running(key);
        fs::create_dir_all(path.parent().unwrap())?;
        match fs::rename(dir().join(format!("{key}.json")), &path) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            other => other?,
        }
        Ok(read(&path).map(|wake| Self {
            key: key.into(),
            wake,
            path,
        }))
    }

    /// Delivery can save a retry while cleanup is looking up the ask or its letter.
    pub fn for_cleanup(key: &str) -> Result<Option<Self>> {
        match Self::take(key)? {
            Some(claim) if !claim.wake["letter"].is_null() => {
                claim.settle("")?;
                Ok(None)
            }
            other => Ok(other),
        }
    }

    pub fn settle(mut self, folder: &str) -> Result {
        let root = dir().join(folder);
        fs::create_dir_all(&root)?;
        let mut dest = root.join(format!("{}.json", self.key));
        if !folder.is_empty() {
            if dest.exists() {
                dest = root.join(format!("{}~{}.json", self.key, config::now()));
            }
            self.wake.as_object_mut().unwrap().shift_remove("token");
        }
        config::save(&self.path, &self.wake)?;
        fs::rename(self.path, dest)?;
        Ok(())
    }

    pub fn drop_wake(mut self, reason: String) -> Result {
        let id = self.wake["askId"].clone();
        self.wake["droppedReason"] = json!(reason);
        self.wake["finishedAt"] = json!(config::date(config::now()));
        self.settle("dropped")?;
        eprintln!("waker: dropped the wake for ask {id}: {reason}");
        Ok(())
    }

    pub fn move_to(mut self, ask: &Value) -> Result<Option<String>> {
        let from = self.wake["askId"].clone();
        let to = ask["id"].as_i64().unwrap();
        let next = key(text(&self.wake["server"]), to);
        if owned(&next) {
            self.drop_wake(format!(
                "ask {from} was replaced by ask {to}, which has a wake of its own"
            ))?;
            return Ok(None);
        }
        if !self.wake["followed"].is_array() {
            self.wake["followed"] = json!([]);
        }
        self.wake["followed"]
            .as_array_mut()
            .unwrap()
            .push(from.clone());
        self.wake["askId"] = json!(to);
        for field in ["project", "lane"] {
            self.wake[field] = ask[field].clone();
        }
        self.key = next.clone();
        self.settle("")?;
        eprintln!("waker: ask {from} was replaced by ask {to}; its wake now waits for ask {to}");
        Ok(Some(next))
    }
}
