use crate::{Exit, Result, Value, config, json};
use std::{io, time::Duration};
use ureq::{
    Agent, Body,
    http::{Request, Response, Uri},
};

#[derive(Clone)]
pub struct Client {
    pub url: String,
    pub token: Option<String>,
    agent: Agent,
    explain_token: bool,
}

impl Client {
    pub fn new(url: String, token: Option<String>) -> Self {
        let agent = Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .proxy(None)
            .timeout_connect(Some(Duration::from_secs(10)))
            .build()
            .into();
        Self {
            url,
            token,
            agent,
            explain_token: false,
        }
    }

    pub fn connect() -> Result<Self> {
        let url = config::server();
        let mut client = Self::new(url.clone(), config::token_for(&url, &url));
        client.explain_token = true;
        if client.token.is_none()
            && let Ok(uri) = url.parse::<Uri>()
            && uri.scheme_str() == Some("http")
            && matches!(uri.host(), Some("127.0.0.1" | "localhost"))
            && uri.path() == "/"
        {
            let port = u32::from(uri.port_u16().unwrap_or(80));
            match client.empty("me") {
                Ok(_) => (),
                Err(err) if err.kind == "timeout" => {
                    return Err(Exit::error(format!(
                        "{}\nSomething at that address accepted the connection but did not answer. If another program holds port {port}, stop it or use another port: showby login http://127.0.0.1:{}, then run this again.",
                        err.message,
                        port + 10
                    )));
                }
                Err(err) if err.kind == "unreachable" => return Err(err),
                Err(err) => {
                    return Err(Exit::error(format!(
                        "Something answers at port {port} on this machine, but not as a Showby that needs no token (it said: {}).\nIf another program holds port {port}, use another port: showby login http://127.0.0.1:{}, then run this again.\nIf it is a Showby that needs a token, give it with SHOWBY_TOKEN or showby login.",
                        err.message
                            .lines()
                            .next()
                            .unwrap_or_default()
                            .trim_end_matches('.'),
                        port + 10
                    )));
                }
            }
        }
        Ok(client)
    }

    fn probe_timeout(&self) -> Exit {
        Exit {
            kind: "timeout",
            ..Exit::error(format!(
                "Showby at {} did not answer within 10 seconds.",
                self.url
            ))
        }
    }

    fn request(&self, method: &str, path: &str, body: Option<&[u8]>) -> Result<Response<Body>> {
        let mut builder = Request::builder()
            .method(method)
            .uri(format!("{}/api/{path}", self.url));
        if let Some(token) = &self.token
            && !token.is_empty()
        {
            builder = builder.header("Authorization", format!("Bearer {token}"));
        }
        let response = if let Some(bytes) = body {
            let mime = if method == "PUT" {
                "application/octet-stream"
            } else {
                "application/json"
            };
            let req = builder
                .header("Content-Type", mime)
                .body(bytes)
                .map_err(|e| Exit::error(e.to_string()))?;
            self.agent.run(req)
        } else {
            let mut req = builder.body(()).map_err(|e| Exit::error(e.to_string()))?;
            if path == "me" {
                req = self
                    .agent
                    .configure_request(req)
                    .timeout_global(Some(Duration::from_secs(10)))
                    .build();
            }
            self.agent.run(req)
        };
        response.map_err(|e| {
            let reason = match e {
                ureq::Error::Timeout(_) if path == "me" => return self.probe_timeout(),
                ureq::Error::Io(ref err) if err.kind() == io::ErrorKind::ConnectionRefused => {
                    "Unable to connect. Is the computer able to access the url?".to_string()
                }
                _ => e.to_string(),
            };
            Exit {
                kind: "unreachable",
                ..Exit::error(format!(
                    "Could not reach Showby at {}: {reason}\nCheck that Showby is running and that the address is right.",
                    self.url
                ))
            }
        })
    }

    pub fn post(&self, name: &str, data: Value) -> Result<Value> {
        self.decode(self.request("POST", name, Some(data.to_string().as_bytes()))?)
    }
    pub fn empty(&self, name: &str) -> Result<Value> {
        self.decode(self.request("POST", name, None)?)
    }
    // Like Promise.all in the CLI, start both reads even if one is refused.
    pub fn both(&self, first: &str, second: &str) -> Result<(Value, Value)> {
        std::thread::scope(|scope| {
            let other = scope.spawn(|| self.empty(second));
            let a = self.empty(first)?;
            let b = other
                .join()
                .map_err(|_| Exit::error("The second request failed."))??;
            Ok((a, b))
        })
    }
    pub fn exists(&self, path: &str) -> Result<bool> {
        let res = self.request("HEAD", path, None)?;
        if res.status().is_success() {
            Ok(true)
        } else if res.status() == 404 {
            Ok(false)
        } else {
            Err(self.failure(res.status().as_u16(), &Value::Null))
        }
    }
    pub fn put(&self, path: &str, bytes: &[u8]) -> Result {
        self.decode(self.request("PUT", path, Some(bytes))?)?;
        Ok(())
    }
    pub fn download(&self, id: i64, index: usize) -> Result<Body> {
        self.fetch(&format!("files/{id}/{index}"))
    }

    /// A file the person attached to an answer, by the answer's verdict id and its place.
    pub fn download_answer(&self, verdict: i64, index: usize) -> Result<Body> {
        self.fetch(&format!("answers/{verdict}/{index}"))
    }

    /// A map note's picture or clip.
    pub fn download_map(&self, map: i64, note: i64) -> Result<Body> {
        self.fetch(&format!("maps/{map}/{note}"))
    }

    fn fetch(&self, path: &str) -> Result<Body> {
        let response = self.request("GET", path, None)?;
        if response.status().is_success() {
            return Ok(response.into_body());
        }
        self.decode(response)?;
        Err(Exit::error("Download failed."))
    }

    fn decode(&self, mut response: Response<Body>) -> Result<Value> {
        let status = response.status().as_u16();
        let bytes = response
            .body_mut()
            .with_config()
            .limit(64 << 20)
            .read_to_vec()
            .map_err(|e| match e {
                ureq::Error::Timeout(_) => self.probe_timeout(),
                _ => Exit::error(e.to_string()),
            })?;
        let body = serde_json::from_slice::<Value>(&bytes);
        if !response.status().is_success() {
            return Err(self.failure(status, &body.unwrap_or_default()["error"]));
        }
        body.map_err(|_| Exit {
            kind: "unreachable",
            ..Exit::error(format!(
                "Showby at {} answered with something that is not JSON (status {status}).\nCheck that the address points at Showby and not at another site or a proxy page.",
                self.url
            ))
        })
    }

    fn failure(&self, status: u16, error: &Value) -> Exit {
        // Without both a code and a message, the error says only its status, as the client's does.
        let error = if error["code"].is_string() && error["message"].is_string() {
            error
        } else {
            &Value::Null
        };
        let kinds = [
            "invalid",
            "unauthorized",
            "forbidden",
            "not_found",
            "conflict",
            "lane_full",
            "superseded",
            "missing_blob",
            "closed",
            "internal",
            "unreachable",
        ];
        let fallback = match status {
            401 => "unauthorized",
            403 => "forbidden",
            404 => "not_found",
            409 => "conflict",
            503 => "unreachable",
            500.. => "internal",
            _ => "invalid",
        };
        let kind = kinds
            .into_iter()
            .find(|s| error["code"] == *s)
            .unwrap_or(fallback);
        let code = match kind {
            "invalid" | "not_found" | "internal" | "unreachable" => 1,
            _ => 2,
        };
        let raw = error["message"]
            .as_str()
            .map(String::from)
            .unwrap_or_else(|| format!("Showby refused the request (status {status}, {kind})."));
        let mut message = raw.clone();
        if let Some(id) = error["replacedBy"].as_i64() {
            message.push_str(&format!("\nIt was replaced by ask {id}."));
        }
        if let Some(hint) = error["hint"].as_str().filter(|s| !s.is_empty()) {
            message.push('\n');
            message.push_str(hint);
        }
        if kind == "unauthorized" && self.explain_token && self.token.is_some() {
            let (from, fix) = if self.token == config::var("SHOWBY_TOKEN") {
                ("SHOWBY_TOKEN".into(), "Fix or unset SHOWBY_TOKEN, or save")
            } else {
                (
                    format!(
                        "the saved login ({})",
                        config::home().join("login.json").display()
                    ),
                    "Save",
                )
            };
            let url = &self.url;
            message = format!(
                "Showby at {url} did not accept the token from {from}.\nIt may be mistyped, cut short or revoked. {fix} a working one with: showby login {url} --token <token>\nA new token comes from showby token new <name> --scope ask, run where you have admin."
            );
        }
        Exit {
            code,
            kind,
            message,
            server_message: Some(raw),
        }
    }

    /// A newer wake owns its part of a replacement chain. A plain wait
    /// follows every link, regardless of which wake owns it.
    pub fn follow(&self, mut id: i64, stop: impl Fn(i64) -> bool) -> Result<Value> {
        for hop in 0.. {
            let mut response = self.post("getAsk", json!({"id": id}))?;
            let ask = response
                .get_mut("ask")
                .filter(|ask| ask["id"].is_i64())
                .ok_or_else(|| Exit::error("Showby returned an invalid ask."))?
                .take();
            if hop == 100 || ask["state"] != "superseded" || (hop > 0 && stop(id)) {
                return Ok(ask);
            }
            let Some(next) = ask["replacedBy"].as_i64() else {
                return Ok(ask);
            };
            id = next;
        }
        unreachable!()
    }
}
