use super::{At, Commands, Link};
use crate::{Result, Value, text};
use std::{
    collections::HashSet,
    io,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::{Duration, Instant},
};
use tungstenite::{
    client::{IntoClientRequest, connect_with_config},
    stream::MaybeTlsStream,
};

const SAFETY: Duration = Duration::from_secs(300);
const POLL_SECONDS: u64 = 25;

enum Event {
    Open,
    Change,
    Close,
    Unavailable,
    Inbox(At, Result<Vec<Value>>, Instant),
}

fn listen(url: String, token: Option<String>, send: Sender<Event>, stop: Arc<AtomicBool>) {
    let mut opened = false;
    let connect = || {
        let mut request = url.into_client_request().ok()?;
        if let Some(token) = token {
            request
                .headers_mut()
                .insert("authorization", format!("Bearer {token}").parse().ok()?);
        }
        let (socket, _) = connect_with_config(request, None, 0).ok()?;
        let stream = match socket.get_ref() {
            MaybeTlsStream::Plain(s) => s,
            MaybeTlsStream::Rustls(s) => &s.sock,
            _ => return None,
        };
        stream.set_read_timeout(Some(Duration::from_secs(1))).ok()?;
        Some(socket)
    };
    if let Some(mut socket) = connect() {
        opened = true;
        if send.send(Event::Open).is_err() {
            return;
        }
        while !stop.load(Ordering::Relaxed) {
            match socket.read() {
                Ok(tungstenite::Message::Text(s)) if s.contains("\"seq\"") => {
                    if send.send(Event::Change).is_err() {
                        break;
                    }
                }
                Ok(tungstenite::Message::Close(_)) => break,
                Ok(_) => (),
                Err(tungstenite::Error::Io(e))
                    if matches!(
                        e.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                    ) => {}
                Err(_) => break,
            }
        }
        let _ = socket.close(None);
    }
    let _ = send.send(if opened {
        Event::Close
    } else {
        Event::Unavailable
    });
}

// A feed owns its channel. Replacing the feed on a login change discards
// responses from the previous credentials, even during a long poll.
pub(super) struct Feed {
    pub link: Link,
    send: Sender<Event>,
    recv: Receiver<Event>,
    stop: Arc<AtomicBool>,
    known: HashSet<String>,
    safety: Instant,
    reconnect: Option<Instant>,
    listened: bool,
    failures: u32,
    /// Long-polling until then, since the live feed would not open.
    polling: Option<Instant>,
    /// Nothing to follow and no socket: wait for a new wake or hold before connecting again,
    /// rather than reconnecting at once over and over.
    idle: bool,
    pending: HashSet<At>,
    next_poll: Instant,
    next_held: Instant,
}

impl Drop for Feed {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

impl Feed {
    pub fn new(link: Link) -> Self {
        let (send, recv) = mpsc::channel();
        Self {
            link,
            send,
            recv,
            stop: Arc::new(AtomicBool::new(false)),
            known: HashSet::new(),
            safety: Instant::now(),
            reconnect: Some(Instant::now()),
            listened: false,
            failures: 0,
            polling: None,
            idle: false,
            pending: HashSet::new(),
            next_poll: Instant::now(),
            next_held: Instant::now(),
        }
    }

    fn backoff(&mut self) -> Instant {
        self.failures += 1;
        Instant::now() + Duration::from_secs((1u64 << self.failures.min(6)).min(60))
    }

    /// A check, unless long-polling, which reads the inbox already.
    fn poke(&mut self, commands: &mut Commands) -> Result {
        if self.polling.is_none() {
            self.link.check(commands)?;
        }
        Ok(())
    }

    /// The scan saw these waiting wakes and holds; a new one gets a check of its own.
    pub fn scan(&mut self, commands: &mut Commands) -> Result {
        if Instant::now() >= self.safety {
            self.link.tidy();
            self.safety = Instant::now() + SAFETY;
            self.poke(commands)?;
        }
        let keys = self
            .link
            .waiting()
            .into_iter()
            .map(|s| s.key)
            .chain(
                self.link
                    .holds()
                    .iter()
                    .map(|h| format!("hold:{}", text(&h["pattern"]))),
            )
            .collect::<HashSet<_>>();
        let fresh = !keys.is_subset(&self.known);
        self.known = keys;
        if fresh {
            if self.idle {
                self.idle = false;
                self.reconnect = Some(Instant::now());
            }
            self.poke(commands)?;
        }
        Ok(())
    }

    fn connect(&mut self) {
        // Every valid token hears every change, so one socket serves the wakes of all tokens.
        let token = self.link.login.clone().or_else(|| {
            self.link
                .waiting()
                .into_iter()
                .map(|s| s.wake)
                .chain(self.link.holds())
                .find_map(|w| w["token"].as_str().map(String::from))
        });
        let url = format!("{}/api/live", self.link.server.replacen("http", "ws", 1));
        let send = self.send.clone();
        let stop = self.stop.clone();
        thread::spawn(move || listen(url, token, send, stop));
    }

    pub fn tick(&mut self, commands: &mut Commands) -> Result {
        if self.reconnect.is_some_and(|when| Instant::now() >= when) {
            self.reconnect = None;
            self.connect();
        }
        let mut check = false;
        while let Ok(event) = self.recv.try_recv() {
            match event {
                Event::Open => {
                    if !self.listened {
                        eprintln!("waker: listening for changes at {}", self.link.server);
                    }
                    self.listened = true;
                    self.failures = 0;
                    check = true;
                }
                Event::Change => check = true,
                Event::Close => {
                    // It was working: catch up on anything missed, then reconnect.
                    check = true;
                    self.reconnect = Some(self.backoff());
                }
                // The socket never opened. Long-poll if the server answers, else try again later.
                Event::Unavailable => {
                    if self.link.check(commands)? {
                        self.failures = 0;
                        eprintln!(
                            "waker: {} answers but its live feed would not open; following its inbox by long-polling for now",
                            self.link.server
                        );
                        self.polling = Some(Instant::now() + SAFETY);
                        self.next_held = Instant::now();
                    } else {
                        self.reconnect = Some(self.backoff());
                    }
                }
                Event::Inbox(at, result, start) => {
                    self.pending.remove(&at);
                    if !self.link.deliver(&at, result, commands)? {
                        self.next_poll = self.backoff();
                    } else if start.elapsed() < Duration::from_millis(100) {
                        // A server that answers at once instead of holding must not make this spin.
                        self.next_poll = self
                            .next_poll
                            .max(Instant::now() + Duration::from_millis(500));
                    }
                }
            }
        }
        if check {
            self.poke(commands)?;
        }
        if let Some(until) = self.polling {
            self.poll(until)?;
        }
        Ok(())
    }

    /// One long-poll per waiting wake: a lane's inbox answers at once while it holds any unread
    /// letter, and the waker acks none, so polling the lane would spin.
    fn poll(&mut self, until: Instant) -> Result {
        let now = Instant::now();
        let lanes = self.link.lanes(true);
        let holds = !self.link.holds().is_empty();
        if now >= until || (lanes.is_empty() && !holds) {
            if self.pending.is_empty() {
                self.polling = None;
                if now >= until {
                    self.reconnect = Some(now);
                } else {
                    self.idle = true;
                }
            }
            return Ok(());
        }
        // Held asks have no request that holds, so they are read again each poll's length.
        if holds && now >= self.next_held {
            self.next_held = now + Duration::from_secs(POLL_SECONDS);
            if !self.link.read_held()? {
                self.next_held = self.backoff();
            }
        }
        if now < self.next_poll {
            return Ok(());
        }
        self.next_poll = now + Duration::from_millis(100);
        for at in lanes {
            if !self.pending.insert(at.clone()) {
                continue;
            }
            let server = self.link.server.clone();
            let send = self.send.clone();
            thread::spawn(move || {
                let start = Instant::now();
                let result = at.read(&server, true);
                let _ = send.send(Event::Inbox(at, result, start));
            });
        }
        Ok(())
    }
}
