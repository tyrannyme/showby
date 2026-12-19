// Only the lock holder changes wake files. Network workers report events back
// to this loop, and each command runs as an independent child.
mod asker;
mod commands;
mod defaults;
mod live;
mod store;

pub use asker::thread_of;
pub use asker::{Session, session, session_name};
pub use defaults::{default_for, run as defaults};
pub use store::{reader_lanes, reader_of, remember_reader, set_looked};

use crate::{Exit, Result, Value, api::Client, config, count, json, letters, list, pair, text};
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
pub fn set_hold(
    client: &Client,
    pattern: &str,
    command: &str,
    session: Option<&str>,
    doorbell: bool,
) -> Result<PathBuf> {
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
    if let Some(session) = session {
        hold["session"] = json!(session);
    }
    if doorbell {
        hold["doorbell"] = json!(true);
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

/// The patterns a session holds on this machine, for `showby answers` there.
pub fn held_by(server: &str, session: &str) -> Vec<String> {
    store::holds()
        .into_iter()
        .filter(|h| h["server"] == server && h["session"] == session)
        .map(|h| text(&h["pattern"]).to_owned())
        .collect()
}

pub fn add(
    client: &Client,
    ask: &Value,
    command: &str,
    session: Option<&str>,
    doorbell: bool,
) -> Result<PathBuf> {
    let mut wake = json!({
        "server": client.url,
        "project": ask["project"],
        "lane": ask["lane"],
        "askId": ask["id"],
        "command": command,
        "cwd": std::env::current_dir()?,
        "createdAt": config::date(config::now()),
    });
    if let Some(session) = session {
        wake["session"] = json!(session);
    }
    if doorbell {
        wake["doorbell"] = json!(true);
    }
    if client.token.is_some() && client.token == config::var("SHOWBY_TOKEN") {
        wake["token"] = json!(client.token);
    }
    let key = store::key(&client.url, ask["id"].as_i64().unwrap());
    let path = store::dir().join(format!("{key}.json"));
    config::save(&path, &wake)?;
    commands::background()?;
    Ok(path)
}

/// Whether `text` matches `pattern`, where `*` matches anything, as the core matches lanes.
pub fn matches(pattern: &str, text: &str) -> bool {
    let (pattern, text): (Vec<u16>, Vec<u16>) = (
        pattern.encode_utf16().collect(),
        text.encode_utf16().collect(),
    );
    let star_char = u16::from(b'*');
    let (mut p, mut t, mut star, mut mark) = (0, 0, None, 0);
    while t < text.len() {
        if p < pattern.len() && pattern[p] == star_char {
            star = Some(p);
            p += 1;
            mark = t;
        } else if p < pattern.len() && pattern[p] == text[t] {
            p += 1;
            t += 1;
        } else if let Some(s) = star {
            p = s + 1;
            mark += 1;
            t = mark;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == star_char {
        p += 1;
    }
    p == pattern.len()
}

/// A lane, read with a wake's own token or, without one, the waker's; with `ask`, only that
/// ask's letters: a long-poll for one wake, which old unread letters cannot end.
#[derive(PartialEq, Eq, Hash, Clone)]
struct At {
    project: String,
    lane: String,
    token: Option<String>,
    ask: Option<i64>,
}

impl At {
    fn read(&self, server: &str, poll: bool) -> Result<Vec<Value>> {
        let client = Client::new(server.into(), self.token.clone());
        let mut query = json!({"project":self.project,"lane":self.lane});
        if let Some(ask) = self.ask {
            query["ask"] = json!(ask);
        }
        if poll {
            query["wait"] = json!(25);
        }
        letters::letters(client.post("inbox", query)?)
    }
}

/// What the server said, without the hint the CLI adds when it ends a command.
fn first_line(e: &Exit) -> &str {
    match &e.server_message {
        Some(said) => said,
        None => e.message.lines().next().unwrap_or_default(),
    }
}

fn refused(e: &Exit) -> bool {
    matches!(e.kind, "forbidden" | "unauthorized")
}

struct Link {
    server: String,
    login: Option<String>,
    /// Tokens that turned out not to have the watch scope.
    blind: HashSet<Option<String>>,
    /// Tokens refused the held asks, said once each.
    unheld: HashSet<Option<String>>,
}

impl Link {
    fn new(server: &str, login: Option<String>) -> Self {
        Self {
            server: server.into(),
            login,
            blind: HashSet::new(),
            unheld: HashSet::new(),
        }
    }
    fn waiting(&self) -> Vec<Stored> {
        store::waiting()
            .into_iter()
            .filter(|s| s.wake["server"] == self.server)
            .collect()
    }
    fn holds(&self) -> Vec<Value> {
        store::holds()
            .into_iter()
            .filter(|h| h["server"] == self.server)
            .collect()
    }
    fn token_of(&self, w: &Value) -> Option<String> {
        w["token"]
            .as_str()
            .map(String::from)
            .or_else(|| self.login.clone())
    }
    /// Each lane, within its project, with a waiting wake, once per token; or each wake's ask.
    fn lanes(&self, per_ask: bool) -> Vec<At> {
        let mut lanes = vec![];
        for stored in self.waiting() {
            let w = &stored.wake;
            if !w["letter"].is_null() || !w["held"].is_null() {
                continue;
            }
            let at = At {
                project: text(&w["project"]).into(),
                lane: text(&w["lane"]).into(),
                token: self.token_of(w),
                ask: if per_ask { w["askId"].as_i64() } else { None },
            };
            if !lanes.contains(&at) {
                lanes.push(at);
            }
        }
        lanes
    }
    /// Keeps each letter in the wake waiting for it; false when the lane could not be read.
    fn deliver(
        &self,
        at: &At,
        result: Result<Vec<Value>>,
        commands: &mut Commands,
    ) -> Result<bool> {
        let letters = match result {
            Ok(found) => found,
            Err(e) => {
                let lane = format!("{}/{}", at.project, at.lane);
                let server = &self.server;
                let message = first_line(&e);
                if refused(&e) {
                    eprintln!(
                        "waker: {server} refused to show lane {lane} with the token its wake uses: {message} Ask again with --wake and a token that may use the lane, or log in with one."
                    );
                } else {
                    eprintln!("waker: could not reach {server} for lane {lane}: {message}");
                }
                return Ok(false);
            }
        };
        if letters.is_empty() || STOP.load(Ordering::Relaxed) {
            return Ok(true);
        }
        for stored in self.waiting() {
            let w = &stored.wake;
            // A retry, or a held ask's wake, is run by the scan when due.
            if !w["letter"].is_null() || !w["held"].is_null() || self.token_of(w) != at.token {
                continue;
            }
            if let Some(letter) = letters.iter().find(|l| l["askId"] == w["askId"]) {
                commands.keep(&stored.key, letter)?;
            }
        }
        Ok(true)
    }
    /// Each held ask a hold's wake matches gets a wake of its own, once, run by the scan with any
    /// other held asks for the same command.
    fn read_held(&mut self) -> Result<bool> {
        let holds = self.holds();
        let mut ok = true;
        let mut tokens: Vec<Option<String>> = vec![];
        for hold in &holds {
            let token = self.token_of(hold);
            if !tokens.contains(&token) {
                tokens.push(token);
            }
        }
        for token in tokens {
            if self.unheld.contains(&token) {
                continue;
            }
            let client = Client::new(self.server.clone(), token.clone());
            let asks = match client.empty("held") {
                Ok(found) => found,
                Err(e) if !refused(&e) => {
                    eprintln!(
                        "waker: could not read the held asks of {}: {}",
                        self.server,
                        first_line(&e)
                    );
                    ok = false;
                    continue;
                }
                Err(e) => {
                    self.unheld.insert(token);
                    eprintln!(
                        "waker: {} refused to list held asks with the token a hold's wake uses: {} Hold with --wake again using a token with the \"review\" scope, or log in with one.",
                        self.server,
                        first_line(&e)
                    );
                    continue;
                }
            };
            if STOP.load(Ordering::Relaxed) {
                return Ok(ok);
            }
            for ask in list(&asks["asks"]) {
                let lane = pair(ask);
                let Some(hold) = holds
                    .iter()
                    .find(|h| self.token_of(h) == token && matches(text(&h["pattern"]), &lane))
                else {
                    continue;
                };
                let mut wake = json!({
                    "server": self.server,
                    "project": ask["project"],
                    "lane": ask["lane"],
                    "askId": ask["id"],
                    "command": hold["command"],
                    "cwd": hold["cwd"],
                    "createdAt": config::date(config::now()),
                    "held": hold["pattern"],
                });
                if let Some(token) = hold["token"].as_str() {
                    wake["token"] = json!(token);
                }
                for field in ["session", "doorbell"] {
                    if !hold[field].is_null() {
                        wake[field] = hold[field].clone();
                    }
                }
                let key = store::key_of(&wake);
                if store::owned(&key) {
                    continue;
                }
                config::save(&store::dir().join(format!("{key}.json")), &wake)?;
                eprintln!(
                    "waker: ask {} in lane {lane} is held; waking its holder",
                    ask["id"]
                );
            }
        }
        Ok(ok)
    }
    fn check(&mut self, commands: &mut Commands) -> Result<bool> {
        let mut ok = true;
        for at in self.lanes(false) {
            let result = at.read(&self.server, false);
            ok &= self.deliver(&at, result, commands)?;
        }
        ok &= self.read_held()?;
        Ok(ok)
    }
    /// A withdrawn ask's wake is dropped, a superseded one's follows its replacement, and an
    /// answered one's is dropped once its answer was read. Needs the watch scope; without it
    /// does nothing.
    fn tidy(&mut self) {
        for stored in self.waiting() {
            let w = &stored.wake;
            let token = self.token_of(w);
            if !w["letter"].is_null() || !w["held"].is_null() || self.blind.contains(&token) {
                continue;
            }
            if STOP.load(Ordering::Relaxed) {
                continue;
            }
            let client = Client::new(self.server.clone(), token.clone());
            let id = w["askId"].as_i64().unwrap();
            let ask = match client.follow(id, |id| store::owned(&store::key(&self.server, id))) {
                Ok(ask) => ask,
                Err(e) if refused(&e) => {
                    self.blind.insert(token);
                    continue;
                }
                Err(e) if e.kind == "not_found" => continue,
                Err(e) => {
                    self.cannot_tidy(&e);
                    return;
                }
            };
            if let Err(e) = self.settle(&client, stored, &ask) {
                self.cannot_tidy(&e);
                return;
            }
        }
    }
    fn cannot_tidy(&self, e: &Exit) {
        eprintln!(
            "waker: could not look up the asks of the wakes for {}: {}",
            self.server,
            first_line(e)
        );
    }
    fn settle(&self, client: &Client, stored: Stored, ask: &Value) -> Result {
        let mut key = stored.key;
        let id = ask["id"].as_i64().unwrap();
        if ask["state"] == "withdrawn" {
            if let Some(held) = Claim::for_cleanup(&key)? {
                held.drop_wake(format!("ask {id} was withdrawn"))?;
            }
            return Ok(());
        }
        if Some(id) != stored.wake["askId"].as_i64() {
            let Some(claim) = Claim::for_cleanup(&key)? else {
                return Ok(());
            };
            let Some(next) = claim.move_to(ask)? else {
                return Ok(());
            };
            key = next;
        }
        if matches!(text(&ask["state"]), "answered" | "returned") {
            // The letter is written with the answer, so none unread means it was read.
            let query = json!({"project":ask["project"],"lane":ask["lane"],"ask":id});
            if letters::letters(client.post("inbox", query)?)?.is_empty()
                && let Some(held) = Claim::for_cleanup(&key)?
            {
                held.drop_wake(format!("the answer to ask {id} was already read"))?;
            }
        }
        Ok(())
    }
}

/// Every server with a waiting wake or a hold's wake.
fn servers() -> Vec<String> {
    let mut servers: Vec<String> = vec![];
    let all = store::waiting()
        .into_iter()
        .map(|s| s.wake)
        .chain(store::holds());
    for w in all {
        let url = text(&w["server"]);
        if !url.is_empty() && !servers.iter().any(|s| s == url) {
            servers.push(url.into());
        }
    }
    servers
}

fn work(once: bool, commands: &mut Commands) -> Result {
    if once {
        for url in servers() {
            let mut link = Link::new(&url, config::token_for(&url, &commands.selected));
            link.tidy();
            if !link.check(commands)? {
                commands.check_failed = true;
            }
        }
        return commands.run_due(true);
    }
    let mut feeds = HashMap::<String, live::Feed>::new();
    let mut scan = Instant::now();
    while !STOP.load(Ordering::Relaxed) {
        if Instant::now() >= scan {
            let servers = servers();
            feeds.retain(|url, _| servers.contains(url));
            for url in &servers {
                let token = config::token_for(url, &commands.selected);
                // A new login needs a fresh socket, clients and watch-scope checks.
                if feeds.get(url).is_some_and(|f| f.link.login != token) {
                    feeds.remove(url);
                }
                let feed = feeds
                    .entry(url.clone())
                    .or_insert_with(|| live::Feed::new(Link::new(url, token.clone())));
                feed.scan(commands)?;
            }
            commands.run_due(false)?;
            scan = Instant::now() + Duration::from_secs(1);
        }
        for feed in feeds.values_mut() {
            feed.tick(commands)?;
        }
        commands.reap(false)?;
        thread::sleep(Duration::from_millis(25));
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
        // Holding the lock, no other waker is alive, so every claim in running/ was left by a dead one.
        store::recover()?;
        let outcome = work(once, &mut commands);
        // Commands already started are waited for, so each is settled and none runs twice.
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
