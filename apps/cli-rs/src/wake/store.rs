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

fn entries(path: &Path) -> Vec<String> {
    let mut names = fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|s| s.ends_with(".json"))
        .collect::<Vec<_>>();
    names.sort();
    names
}

pub fn recover() -> Result {
    let running = dir().join("running");
    for name in entries(&running) {
        if let Some((pid, file)) = name.split_once('~')
            && pid.parse::<u32>().is_ok()
        {
            fs::rename(running.join(&name), dir().join(file))?;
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
