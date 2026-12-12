use super::{base, builtin, defaults, merged};
use crate::{Args, Exit, Result, Value, config, json, schema, text};
use std::{fs, io::Write};

fn scheme<'a>(args: &'a Args, why: &str) -> Result<&'a str> {
    args.get("scheme")
        .filter(|s| matches!(*s, "light" | "dark"))
        .ok_or_else(|| Exit::error(format!("{why} needs --scheme light or --scheme dark.")))
}

pub fn create(args: &Args) -> Result {
    let id = args.first();
    if id.is_empty() {
        return Err(Exit::error(
            "showby theme new needs an id, such as: showby theme new calm --scheme light",
        ));
    }
    let chosen = scheme(args, "showby theme new")?;
    let name = args.get("name").map(String::from).unwrap_or_else(|| {
        let mut chars = id.chars();
        format!(
            "{}{}",
            chars.next().unwrap().to_uppercase(),
            chars.as_str().replace('-', " ")
        )
    });
    let raw = json!({"id":id, "name":name, "scheme":chosen, "tokens":defaults(chosen)});
    let theme = schema::validate("theme",&raw).map_err(|_| Exit::error(format!(
        "\"{id}\" cannot be a theme id: use lower-case letters, digits and \"-\", such as calm-light."
    )))?;
    if builtin(id) {
        return Err(Exit::error(format!(
            "\"{id}\" is a built-in theme's id. Choose another id."
        )));
    }
    let default = format!("{id}.json");
    let target = args
        .words
        .get(1)
        .map(String::as_str)
        .or(args.get("out"))
        .unwrap_or(&default);
    if target == "-" {
        return crate::output(&theme);
    }
    let mut file = fs::File::create_new(target).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            Exit::error(format!(
                "{target} already exists. Edit it, or name another file."
            ))
        } else {
            e.into()
        }
    })?;
    writeln!(file, "{theme:#}")?;
    println!(
        "Wrote {target}: theme {id} for the {chosen} scheme, every token at {}'s value.",
        base(chosen)
    );
    println!("Next: change the values you want (see showby theme tokens), then:");
    println!("  showby theme add {target} && showby theme use {id}");
    Ok(())
}

fn css(source: &str) -> Value {
    let mut clean = String::new();
    let mut rest = source;
    while let Some((before, comment)) = rest.split_once("/*") {
        let Some((_, after)) = comment.split_once("*/") else {
            break;
        };
        clean.push_str(before);
        rest = after;
    }
    clean.push_str(rest);
    let mut tokens = json!({});
    for root in clean.split(":root").skip(1) {
        let Some((block, _)) = root
            .trim_start()
            .strip_prefix('{')
            .and_then(|s| s.split_once('}'))
        else {
            continue;
        };
        for declaration in block.split(';') {
            let Some((name, value)) = declaration
                .trim()
                .strip_prefix("--")
                .and_then(|s| s.split_once(':'))
            else {
                continue;
            };
            let name = name.trim_end();
            if !name.is_empty()
                && !value.trim().is_empty()
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            {
                tokens[name] = json!(value.trim());
            }
        }
    }
    tokens
}

fn css_id(name: &str) -> String {
    name.to_ascii_lowercase()
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '-'))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .trim_matches('-')
        .into()
}

fn read_json(path: &str, source: &str) -> Result<Value> {
    let mut raw =
        schema::parse(source).map_err(|e| Exit::error(format!("{path} is not valid JSON: {e}")))?;
    if let Some(values) = raw.get_mut("tokens") {
        let mut named = json!({});
        match values {
            Value::Object(map) => {
                for (key, value) in map {
                    named[key.strip_prefix("--").unwrap_or(key)] = value.take();
                }
                *values = named;
            }
            Value::Array(items) => {
                for (i, v) in items.iter_mut().enumerate() {
                    named[i.to_string()] = v.take();
                }
                *values = named;
            }
            _ => (),
        }
    }
    schema::validate("theme",&raw).map_err(|e| Exit::error(format!(
        "{path} is not a usable theme: {e}\nA theme file is JSON with \"id\", \"name\", \"scheme\" (\"light\" or \"dark\") and \"tokens\"; showby theme new writes one."
    )))
}

pub fn read(args: &Args) -> Result<Value> {
    if args.first().is_empty() {
        return Err(Exit::error(format!(
            "showby theme {} needs a .json or .css file.",
            args.verb
        )));
    }
    let path = config::absolute(args.first());
    let display = path.to_string_lossy();
    if !path.exists() {
        return Err(Exit::error(format!(
            "There is no file {display}. Start one with: showby theme new <id> --scheme light|dark"
        )));
    }
    let source = fs::read_to_string(&path)?;
    if path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    {
        return read_json(&display, &source);
    }
    let chosen = scheme(args, "A CSS theme")?;
    let name = path.file_stem().unwrap_or_default().to_string_lossy();
    let tokens = css(&source);
    if tokens == json!({}) {
        return Err(Exit::error(format!(
            "{display} declares no custom properties under :root, such as :root {{ --background: #111; }}."
        )));
    }
    let raw = json!({"id":css_id(&name),"name":name,"scheme":chosen,"tokens":tokens});
    schema::validate("theme", &raw)
        .map_err(|e| Exit::error(format!("{display} does not make a usable theme: {e}")))
}

pub fn preview(theme: &Value, args: &Args) -> Result {
    let values = merged(theme);
    let vars = values
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| format!("--{k}: {};", text(v)))
        .collect::<Vec<_>>()
        .join(" ");
    let name = text(&theme["name"]);
    let title = name.replace(['<', '>', '&', '"'], "");
    let id = text(&theme["id"]);
    let mut page = String::new();
    // Only substitute placeholders from the template, never from a value.
    let mut rest = include_str!("../../assets/preview.html.txt");
    while let Some((literal, suffix)) = rest.split_once("{{") {
        let (key, tail) = suffix.split_once("}}").unwrap();
        page.push_str(literal);
        page.push_str(match key {
            "name" => &title,
            "vars" => &vars,
            "id" => id,
            "scheme" => text(&theme["scheme"]),
            token => text(&values[token]),
        });
        rest = tail;
    }
    page.push_str(rest);
    let default = format!("{id}-preview.html");
    let target = args.get("out").unwrap_or(&default);
    if target == "-" {
        print!("{page}");
    } else {
        fs::write(target, page)?;
        println!("Wrote {target}, a page that shows {id} as the queue would use it.");
        println!(
            "Ask the person about it: showby ask \"Keep the {name} theme?\" {target} --thing theme --choice Keep --choice Adjust --choice \"Go back\""
        );
    }
    Ok(())
}
