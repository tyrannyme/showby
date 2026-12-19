// Only the lock holder changes wake files. Network workers report events back
// to this loop, and each command runs as an independent child.
mod commands;
mod defaults;
mod live;
mod store;

pub use defaults::{default_for, run as defaults};

use crate::{Exit, Result, Value, api::Client, config, count, json, letters, text};
use commands::Commands;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};
use store::{Claim, Stored};

static STOP: AtomicBool = AtomicBool::new(false);

/// Sets the wake run for each ask the pattern holds, and starts a waker if none runs.
pub fn set_hold(client: &Client, pattern: &str, command: &str) -> Result<PathBuf> {
    let mut hold = json!({
        "server": client.url,
        "pattern": pattern,
        "command": command,
        "cwd": std::env::current_dir()?,
        "createdAt": config::date(config::now()),
    });
    if client.token.is_some() && client.token == config::var("SHOWBY_TOKEN") {
        hold["token"] = json!(client.token);
    }
    let path = store::hold_path(&client.url, pattern);
    config::save(&path, &hold)?;
    commands::background()?;
    Ok(path)
}

pub fn remove_hold(server: &str, pattern: &str) -> bool {
    std::fs::remove_file(store::hold_path(server, pattern)).is_ok()
}

/// The patterns and commands of the hold wakes for a server.
pub fn holds_for(server: &str) -> Vec<Value> {
    store::holds()
        .into_iter()
        .filter(|h| h["server"] == server)
        .map(|h| json!({"pattern": h["pattern"], "command": h["command"]}))
        .collect()
}

pub fn add(client: &Client, ask: &Value, command: &str) -> Result<PathBuf> {
    let mut wake = json!({
        "server": client.url,
        "project": ask["project"],
        "lane": ask["lane"],
        "askId": ask["id"],
        "command": command,
        "cwd": std::env::current_dir()?,
        "createdAt": config::date(config::now()),
    });
    if client.token.is_some() && client.token == config::var("SHOWBY_TOKEN") {
        wake["token"] = json!(client.token);
    }
    let key = store::key(&client.url, ask["id"].as_i64().unwrap());
    let path = store::dir().join(format!("{key}.json"));
    config::save(&path, &wake)?;
    commands::background()?;
    Ok(path)
}

#[derive(PartialEq, Eq, Hash, Clone)]
struct Lane {
    project: String,
    lane: String,
    token: Option<String>,
}

impl Lane {
    fn of(w: &Value, login: &Option<String>) -> Self {
        Self {
            project: text(&w["project"]).into(),
            lane: text(&w["lane"]).into(),
            token: w["token"]
                .as_str()
                .map(String::from)
                .or_else(|| login.clone()),
        }
    }
    fn read(&self, server: &str, poll: bool) -> Result<Vec<Value>> {
        let client = Client::new(server.into(), self.token.clone());
        let mut query = json!({"project":self.project,"lane":self.lane});
        if poll {
            query["wait"] = json!(25);
        }
        letters::letters(client.post("inbox", query)?)
    }
    fn deliver(
        &self,
        link: &Link,
        commands: &mut Commands,
        result: Result<Vec<Value>>,
    ) -> Result<bool> {
        let letters = match result {
            Ok(found) => found,
            Err(e) => {
                let lane = format!("{}/{}", self.project, self.lane);
                let server = &link.server;
                let message = e.message.lines().next().unwrap_or_default();
                if matches!(e.kind, "forbidden" | "unauthorized") {
                    eprintln!(
                        "waker: {server} refused to show lane {lane} with the token its wake uses: {message} Ask again with --wake and a token that may use the lane, or log in with one."
                    );
                } else {
                    eprintln!("waker: could not reach {server} for lane {lane}: {message}");
                }
                return Ok(false);
            }
        };
        if !letters.is_empty() && !STOP.load(Ordering::Relaxed) {
            for stored in link.waiting() {
                let w = &stored.wake;
                if w["letter"].is_null()
                    && Self::of(w, &link.login) == *self
                    && let Some(letter) = letters.iter().find(|l| l["askId"] == w["askId"])
                {
                    commands.start(&stored.key, letter)?;
                }
            }
        }
        Ok(true)
    }
}

struct Link {
    server: String,
    login: Option<String>,
    blind: HashSet<Option<String>>,
}

impl Link {
    fn waiting(&self) -> Vec<Stored> {
        store::waiting()
            .into_iter()
            .filter(|s| s.wake["server"] == self.server)
            .collect()
    }
    fn lanes(&self) -> Vec<Lane> {
        let mut lanes = vec![];
        for stored in self.waiting() {
            if !stored.wake["letter"].is_null() {
                continue;
            }
            let lane = Lane::of(&stored.wake, &self.login);
            if !lanes.contains(&lane) {
                lanes.push(lane);
            }
        }
        lanes
    }
    fn check(&self, commands: &mut Commands) -> Result<bool> {
        let mut ok = true;
        for lane in self.lanes() {
            ok &= lane.deliver(self, commands, lane.read(&self.server, false))?;
        }
        Ok(ok)
    }
    fn tidy(&mut self) {
        for stored in self.waiting() {
            let w = &stored.wake;
            let token = Lane::of(w, &self.login).token;
            if !w["letter"].is_null() || self.blind.contains(&token) {
                continue;
            }
            let client = Client::new(self.server.clone(), token.clone());
            if let Err(e) = self.inspect(&client, stored) {
                match e.kind {
                    "forbidden" | "unauthorized" => {
                        self.blind.insert(token);
                    }
                    "not_found" => (),
                    _ => {
                        eprintln!(
                            "waker: could not look up the asks of the wakes for {}: {}",
                            self.server,
                            e.message.lines().next().unwrap_or_default()
                        );
                        break;
                    }
                }
            }
        }
    }
    fn inspect(&self, client: &Client, stored: Stored) -> Result {
        let mut key = stored.key;
        let original = stored.wake["askId"].as_i64().unwrap();
        let ask = client.follow(original, |id| store::owned(&store::key(&self.server, id)))?;
        let id = ask["id"].as_i64().unwrap();
        if ask["state"] == "withdrawn" {
            if let Some(held) = Claim::take(&key)? {
                held.drop_wake(format!("ask {id} was withdrawn"))?;
            }
            return Ok(());
        }
        if id != original {
            let Some(claim) = Claim::take(&key)? else {
                return Ok(());
            };
            let Some(next) = claim.move_to(&ask)? else {
                return Ok(());
            };
            key = next;
        }
        if matches!(text(&ask["state"]), "answered" | "returned") {
            let query = json!({"project":ask["project"],"lane":ask["lane"],"ask":id});
            if letters::letters(client.post("inbox", query)?)?.is_empty()
                && let Some(held) = Claim::take(&key)?
            {
                held.drop_wake(format!("the answer to ask {id} was already read"))?;
            }
        }
        Ok(())
    }
}

fn work(once: bool, commands: &mut Commands) -> Result {
    let mut feeds = HashMap::<String, live::Feed>::new();
    let mut scan = Instant::now();
    while !STOP.load(Ordering::Relaxed) {
        if Instant::now() >= scan {
            let waiting = store::waiting();
            let mut servers = vec![];
            for item in &waiting {
                let url = text(&item.wake["server"]);
                if !servers.contains(&url) {
                    servers.push(url);
                }
            }
            feeds.retain(|url, _| servers.contains(&url.as_str()));
            for url in servers {
                let token = config::token_for(url, &commands.selected);
                let new_link = || Link {
                    server: url.into(),
                    login: token.clone(),
                    blind: HashSet::new(),
                };
                if once {
                    let mut link = new_link();
                    link.tidy();
                    if !link.check(commands)? {
                        commands.check_failed = true;
                    }
                } else {
                    if feeds.get(url).is_some_and(|f| f.link.login != token) {
                        feeds.remove(url);
                    }
                    let feed = feeds
                        .entry(url.into())
                        .or_insert_with(|| live::Feed::new(new_link()));
                    feed.scan(commands)?;
                }
            }
            for item in store::waiting() {
                if !item.wake["letter"].is_null()
                    && config::millis(&item.wake["nextAt"]) <= config::now()
                {
                    commands.start(&item.key, &item.wake["letter"])?;
                }
            }
            if once {
                break;
            }
            scan = Instant::now() + Duration::from_secs(1);
        }
        for feed in feeds.values_mut() {
            feed.tick(commands)?;
        }
        commands.reap(false)?;
        thread::sleep(Duration::from_millis(75));
    }
    Ok(())
}

pub fn run(once: bool) -> Result {
    ctrlc::set_handler(|| STOP.store(true, Ordering::Relaxed))
        .map_err(|e| Exit::error(e.to_string()))?;
    if !once {
        eprintln!(
            "waker: following stored wakes in {}",
            store::dir().display()
        );
    }
    let mut commands = Commands::new();
    let lock = store::lock()?;
    if lock.is_some() {
        store::recover()?;
        let outcome = work(once, &mut commands);
        commands.reap(true)?;
        outcome?;
    } else {
        eprintln!(
            "waker: another waker is running for {} and runs the wakes; this one stops",
            config::home().display()
        );
    }
    if once {
        println!(
            "ran {}; gave up on {}",
            count(commands.ran, "wake"),
            commands.failed
        );
        if commands.check_failed || commands.failed > 0 {
            return Err(Exit::error(""));
        }
    }
    Ok(())
}
