mod access;
mod api;
mod args;
mod ask;
mod backdrop;
mod config;
mod fame;
mod letters;
mod map;
mod media;
mod notify;
mod plugin;
mod projects;
mod qr;
mod record;
mod schema;
mod settings;
mod snooze;
mod theme;
mod wake;

use args::Args;
use serde_json::{Value, json};
use std::io::{self, Write};
use std::process::ExitCode;

type Result<T = ()> = std::result::Result<T, Exit>;

#[derive(Debug)]
struct Exit {
    code: u8,
    kind: &'static str,
    message: String,
    // Preserve multiline server messages separately from the CLI hint and replacement.
    server_message: Option<String>,
}

impl Exit {
    fn new(code: u8, message: impl Into<String>) -> Self {
        Self {
            code,
            kind: "",
            message: message.into(),
            server_message: None,
        }
    }

    fn error(message: impl Into<String>) -> Self {
        Self::new(1, message)
    }
    fn refused(message: impl Into<String>) -> Self {
        Self::new(2, message)
    }
}

impl From<io::Error> for Exit {
    fn from(error: io::Error) -> Self {
        Self {
            kind: "io",
            ..Self::error(error.to_string())
        }
    }
}

fn output(value: &Value) -> Result {
    writeln!(io::stdout().lock(), "{value:#}")?;
    Ok(())
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
/// A value as a template literal prints it, with "undefined" for what is missing.
fn js(v: &Value) -> String {
    match v {
        Value::Null => "undefined".into(),
        Value::String(s) => s.clone(),
        _ => v.to_string(),
    }
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn pair(v: &Value) -> String {
    format!("{}/{}", text(&v["project"]), text(&v["lane"]))
}
/// JavaScript's `trim`, whose whitespace differs from Rust's at U+0085 and U+FEFF.
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}
/// A length as JavaScript counts it, in UTF-16 code units.
fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}
fn count(n: usize, noun: &str) -> String {
    format!("{n} {noun}{}", if n == 1 { "" } else { "s" })
}

fn run(name: &str, argv: &[String]) -> Result {
    let is_help = |s: &str| matches!(s, "--help" | "-h");
    if matches!(name, "--version" | "-v") {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let help = include_str!("../assets/help.txt");
    let topic = if name == "help" {
        argv.first().map_or("", String::as_str)
    } else {
        name
    };
    let mut parts = help.split("\n### ");
    let general = parts.next().unwrap();
    let page = parts
        .filter_map(|part| part.split_once('\n'))
        .find(|(key, _)| *key == topic)
        .map(|(_, body)| body);
    if name.is_empty() || name == "help" || is_help(name) {
        print!("{}", page.unwrap_or(general));
        return if name.is_empty() {
            Err(Exit::error(""))
        } else {
            Ok(())
        };
    }
    let Some(page) = page else {
        return Err(Exit::error(format!(
            r#""{name}" is not a showby command. Run "showby --help" to see them."#
        )));
    };
    if argv.iter().take_while(|s| *s != "--").any(|s| is_help(s)) {
        print!("{page}");
        return Ok(());
    }
    // Share one TLS provider with HTTPS, WSS and the blob hasher.
    #[allow(
        deprecated,
        reason = "ring keeps the prototype small and supports conventional TLS key exchange"
    )]
    let _ = rustls::crypto::ring::default_provider().install_default();
    if name == "map" {
        return map::run(argv);
    }
    let argv = if name == "project" {
        if argv.first().is_none_or(|s| s != "icon") {
            return Err(Exit::error(
                r#"showby project has one command, icon, such as: showby project icon logo.svg. Run "showby project --help"."#,
            ));
        }
        &argv[1..]
    } else {
        argv
    };
    let args = Args::parse(name, argv)?;
    match name {
        "ask" | "fyi" | "try" => ask::submit(name, &args),
        "wait" | "answers" => letters::read(name, &args),
        "fame" => fame::run(&args),
        "open" => config::open(),
        "notify" => notify::run(&args),
        "signin" => access::signin(&args),
        "token" => access::token(&args),
        "devices" => access::devices(&args),
        "plugin" => plugin::run(&args),
        "backdrop" => backdrop::run(&args),
        "theme" => theme::run(&args),
        "login" => config::login(&args),
        "waker" => wake::run(args.has("once")),
        "wake" => wake::defaults(&args),
        "projects" | "project" | "pause" | "resume" | "focus" => projects::run(name, &args),
        "hold" | "unhold" | "settings" => settings::run(name, &args),
        "snooze" | "unsnooze" => snooze::run(name, &args),
        _ => record::run(name, &args),
    }
}

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let name = args.first().map_or("", String::as_str);
    match run(name, args.get(1..).unwrap_or_default()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            if err.kind == "io" {
                eprintln!("showby {name} failed: {}", err.message);
            } else if !err.message.is_empty() {
                eprintln!("{}", err.message);
            }
            ExitCode::from(err.code)
        }
    }
}
