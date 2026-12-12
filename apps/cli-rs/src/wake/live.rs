use super::{Commands, Lane, Link};
use crate::{Result, Value};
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

enum Event {
    Open,
    Change,
    Close,
    Unavailable,
    Inbox(Lane, Result<Vec<Value>>, Instant),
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
    polling: bool,
    pending: HashSet<Lane>,
    next_poll: Instant,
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
            polling: false,
            pending: HashSet::new(),
            next_poll: Instant::now(),
        }
    }

    fn backoff(&mut self) -> Instant {
        self.failures = (self.failures + 1).min(6);
        Instant::now() + Duration::from_secs((1 << self.failures).min(60))
    }

    pub fn scan(&mut self, commands: &mut Commands) -> Result {
        let tidy = Instant::now() >= self.safety;
        if tidy {
            self.link.tidy();
            self.safety = Instant::now() + SAFETY;
        }
        let keys = self
            .link
            .waiting()
            .into_iter()
            .map(|s| s.key)
            .collect::<HashSet<_>>();
        if (tidy || !keys.is_subset(&self.known)) && !self.polling {
            self.link.check(commands)?;
        }
        self.known = keys;
        Ok(())
    }

    pub fn tick(&mut self, commands: &mut Commands) -> Result {
        if self.reconnect.is_some_and(|when| Instant::now() >= when) {
            self.reconnect = None;
            self.polling = false;
            let token = self.link.login.clone().or_else(|| {
                self.link
                    .waiting()
                    .iter()
                    .find_map(|s| s.wake["token"].as_str().map(String::from))
            });
            let url = format!("{}/api/live", self.link.server.replacen("http", "ws", 1));
            let send = self.send.clone();
            let stop = self.stop.clone();
            thread::spawn(move || listen(url, token, send, stop));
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
                    check = true;
                    self.reconnect = Some(self.backoff());
                }
                Event::Unavailable => {
                    if self.link.check(commands)? {
                        self.failures = 0;
                        eprintln!(
                            "waker: {} answers but its live feed would not open; following its inbox by long-polling for now",
                            self.link.server
                        );
                        self.polling = true;
                        self.reconnect = Some(Instant::now() + SAFETY);
                    } else {
                        self.reconnect = Some(self.backoff());
                    }
                }
                Event::Inbox(lane, result, start) => {
                    self.pending.remove(&lane);
                    if !lane.deliver(&self.link, commands, result)? {
                        self.next_poll = self.backoff();
                    } else if start.elapsed() < Duration::from_millis(100) {
                        self.next_poll = self
                            .next_poll
                            .max(Instant::now() + Duration::from_millis(500));
                    }
                }
            }
        }
        if check {
            self.link.check(commands)?;
        }
        if self.polling && Instant::now() >= self.next_poll {
            self.next_poll = Instant::now() + Duration::from_millis(100);
            for lane in self.link.lanes() {
                if !self.pending.insert(lane.clone()) {
                    continue;
                }
                let server = self.link.server.clone();
                let send = self.send.clone();
                thread::spawn(move || {
                    let start = Instant::now();
                    let result = lane.read(&server, true);
                    let _ = send.send(Event::Inbox(lane, result, start));
                });
            }
        }
        Ok(())
    }
}
