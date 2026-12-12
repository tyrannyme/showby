mod check;
mod colour;
mod files;

use crate::{Args, Exit, Result, Value, api::Client, json, list, output, text};
use std::sync::LazyLock;

pub static DATA: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../assets/theme.json")).unwrap());

fn tokens() -> &'static [Value] {
    list(&DATA["tokens"])
}

fn base(scheme: &str) -> &'static str {
    if scheme == "dark" { "room" } else { "paper" }
}

fn builtin(id: &str) -> bool {
    matches!(id, "room" | "paper")
}

fn defaults(scheme: &str) -> Value {
    let mut values = json!({});
    for token in tokens() {
        values[text(&token["name"])] = token[base(scheme)].clone();
    }
    values
}

fn merged(theme: &Value) -> Value {
    let mut values = defaults(text(&theme["scheme"]));
    if let Some(tokens) = theme["tokens"].as_object() {
        for (key, value) in tokens {
            values[key] = value.clone();
        }
    }
    values
}

fn print_tokens(args: &Args) -> Result {
    if args.has("json") {
        return output(&json!({"tokens":tokens()}));
    }
    println!("Every token a theme may set (without the leading --). A theme may set only some;");
    println!("the rest come from the built-in theme of its scheme: room (dark) or paper (light).");
    for t in tokens() {
        println!(
            "\n{}  ({})  {}",
            text(&t["name"]),
            text(&t["kind"]),
            text(&t["about"])
        );
        let room = text(&t["room"]);
        let paper = text(&t["paper"]);
        if room == paper {
            println!("  room and paper: {room}");
        } else {
            println!("  room: {room}   paper: {paper}");
        }
    }
    println!(
        "\nColours: hex, rgb(), hsl(), oklch(), oklab() or a common name. Lengths: a number and a unit, such as 0.5rem."
    );
    println!(
        r#"Font families: a CSS font list. End it with the shipped font and a generic family, such as "Inter Variable", sans-serif."#
    );
    Ok(())
}

fn admin(verb: &str, e: Exit) -> Exit {
    if e.kind != "forbidden" {
        return e;
    }
    Exit::refused(format!(
        r#"showby theme {verb} changes the person's page, so it needs a token with the "admin" scope, such as the person's own. Ask the person to run it, or to give you such a token."#
    ))
}

fn from_file(args: &Args) -> Result {
    let theme = files::read(args)?;
    check::validate(&theme)?;
    if args.verb == "preview" {
        return files::preview(&theme, args);
    }
    if args.verb == "check" {
        let scheme = text(&theme["scheme"]);
        let set = theme["tokens"].as_object().unwrap().len();
        let total = tokens().len();
        let rest = if set == total {
            String::new()
        } else {
            format!(", the rest from {}", base(scheme))
        };
        println!(
            "{} is a usable {scheme} theme, {}: {set} of {total} tokens set{rest}.",
            args.first(),
            text(&theme["id"])
        );
        check::warnings(&theme);
        return Ok(());
    }
    let client = Client::connect()?;
    let existed = list(&client.empty("listThemes")?["themes"])
        .iter()
        .any(|t| t["id"] == theme["id"]);
    let saved = client.post("putTheme", theme).map_err(|e| {
        if e.kind == "invalid" {
            Exit::refused(e.server_message.unwrap_or(e.message))
        } else {
            admin("add", e)
        }
    })?;
    if args.has("json") {
        return output(&saved);
    }
    let verb = if existed { "Replaced" } else { "Added" };
    let id = text(&saved["id"]);
    let scheme = text(&saved["scheme"]);
    println!("{verb} theme {id} ({scheme}).");
    check::warnings(&saved);
    if client.empty("getSettings")?["theme"][scheme] == id {
        println!("It is already in use, so the page has changed.");
    } else {
        println!("Switch the page to it with: showby theme use {id}");
    }
    Ok(())
}

fn row(theme: &Value) -> String {
    let built = if theme["builtin"] == true {
        "  built-in"
    } else {
        ""
    };
    format!(
        "{}  {}  {}{built}",
        text(&theme["id"]),
        text(&theme["scheme"]),
        text(&theme["name"])
    )
}

fn show(theme: &Value, args: &Args) -> Result {
    if args.has("json") {
        return output(theme);
    }
    println!("{}", row(theme));
    let source = base(text(&theme["scheme"]));
    let values = &theme["tokens"];
    for token in tokens() {
        let key = text(&token["name"]);
        if let Some(value) = values[key].as_str() {
            println!("  {key}: {value}");
        } else {
            println!("  {key}: {}  (from {source})", text(&token[source]));
        }
    }
    if let Some(values) = values.as_object() {
        let unknown = values
            .keys()
            .filter(|&key| !tokens().iter().any(|t| t["name"] == key.as_str()))
            .map(String::as_str)
            .collect::<Vec<_>>();
        if !unknown.is_empty() {
            println!("  ignored, not theme tokens: {}", unknown.join(", "));
        }
    }
    Ok(())
}

fn change(client: &Client, theme: &Value, verb: &str) -> Result {
    let id = text(&theme["id"]);
    let scheme = text(&theme["scheme"]);
    let mut current = client.empty("getSettings")?["theme"].take();
    let back = base(scheme);
    let built = theme["builtin"] == true;
    if verb == "remove" && built {
        return Err(Exit::error(format!(
            "{id} is built in and cannot be removed."
        )));
    }
    if verb == "use" || current[scheme] == id {
        current[scheme] = json!(if verb == "use" { id } else { back });
        client
            .post("putSettings", json!({"theme":current}))
            .map_err(|e| admin(verb, e))?;
        if verb == "remove" {
            println!("{id} was in use, so the {scheme} scheme is back to {back}.");
        }
    }
    if verb == "remove" {
        client
            .post("deleteTheme", json!({"id":id}))
            .map_err(|e| admin(verb, e))?;
        println!("Removed theme {id}.");
        return Ok(());
    }
    let when = match text(&current["follow"]) {
        "system" => format!(
            "The page changes at once wherever it is open, and shows it whenever the system is in {scheme} mode."
        ),
        follow if follow == scheme => "The page changes at once wherever it is open.".into(),
        follow => format!(
            "The page is set to stay {follow}, so this shows only after the person sets it to follow the system or {scheme} in Settings."
        ),
    };
    println!("Using {id} for the {scheme} scheme. {when}");
    if !built {
        println!("Go back with: showby theme use {back}");
        println!(
            "To show the person: showby theme preview {id}, then ask about the page it writes."
        );
    }
    Ok(())
}

pub fn run(args: &Args) -> Result {
    let verb = args.verb.as_str();
    let id = args.first();
    match verb {
        "tokens" => return print_tokens(args),
        "new" => return files::create(args),
        "check" | "add" => return from_file(args),
        "preview" if id.contains('.') => return from_file(args),
        _ => (),
    }
    let client = Client::connect()?;
    let saved = client.empty("listThemes")?;
    let mut themes = vec![
        json!({"id":"room","name":"Room","scheme":"dark","tokens":defaults("dark"),"builtin":true}),
        json!({"id":"paper","name":"Paper","scheme":"light","tokens":defaults("light"),"builtin":true}),
    ];
    themes.extend_from_slice(list(&saved["themes"]));
    if verb == "list" {
        let settings = client.empty("getSettings")?;
        let using = &settings["theme"];
        if args.has("json") {
            return output(&json!({"themes":themes,"using":using}));
        }
        for theme in themes {
            let scheme = text(&theme["scheme"]);
            let suffix = if using[scheme] == theme["id"] {
                format!("  (in use for {scheme})")
            } else {
                String::new()
            };
            println!("{}{suffix}", row(&theme));
        }
        return Ok(());
    }
    if id.is_empty() {
        return Err(Exit::error(format!(
            "showby theme {verb} needs a theme id, such as: showby theme {verb} room"
        )));
    }
    let theme = themes.iter().find(|t| t["id"] == id).ok_or_else(|| {
        let names = themes
            .iter()
            .map(|t| text(&t["id"]))
            .collect::<Vec<_>>()
            .join(", ");
        Exit::error(format!(
            "There is no theme \"{id}\". The themes are: {names}."
        ))
    })?;
    match verb {
        "show" => show(theme, args),
        "preview" => files::preview(theme, args),
        _ => change(&client, theme, verb),
    }
}
