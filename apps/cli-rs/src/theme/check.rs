use super::{DATA, builtin, colour, merged, tokens};
use crate::{Exit, Result, Value, list, schema, text};

fn distance(a: &str, b: &str) -> usize {
    let mut row: Vec<_> = (0..=b.len()).collect();
    for (i, x) in a.bytes().enumerate() {
        let mut diagonal = i;
        row[0] = i + 1;
        for (j, y) in b.bytes().enumerate() {
            let cost = (diagonal + usize::from(x != y)).min(row[j + 1].min(row[j]) + 1);
            diagonal = row[j + 1];
            row[j + 1] = cost;
        }
    }
    row[b.len()]
}

fn nearest(name: &str) -> Option<&'static str> {
    let stripped = match name.split_once('-') {
        Some(("color" | "colour" | "font" | "theme", s)) => s,
        _ => name,
    };
    for key in [name, stripped] {
        if let Some(t) = tokens().iter().find(|t| t["name"] == key) {
            return Some(text(&t["name"]));
        }
        let likely = match key {
            "bg" | "background-color" | "page" => "background",
            "text" | "fg" | "text-color" => "foreground",
            "card" | "panel" | "header" | "sidebar" | "chrome" => "surface",
            "muted" | "secondary" | "popover" | "button" | "input" | "field" => "raised",
            "border" | "divider" | "rule" | "outline" => "line",
            "muted-foreground"
            | "secondary-foreground"
            | "text-secondary"
            | "text-muted"
            | "subtle" => "dim",
            "primary" | "ring" | "brand" | "highlight" | "focus" => "accent",
            "primary-foreground" | "on-accent" => "accent-foreground",
            "destructive" | "error" | "red" => "danger",
            "success" | "green" => "ok",
            "font" | "font-sans" | "font-family" | "font-ui" | "sans" => "type-ui",
            "font-mono" | "mono" | "monospace" => "type-mono",
            "border-radius" | "radius-lg" | "rounded" | "corner" => "radius",
            "spacing" | "gap" | "unit" => "space",
            _ => continue,
        };
        return Some(likely);
    }
    let (cost, key) = tokens()
        .iter()
        .map(|t| {
            let key = text(&t["name"]);
            (distance(stripped, key), key)
        })
        .min_by_key(|&(cost, _)| cost)?;
    (cost <= 2.max(stripped.len() / 3)).then_some(key)
}

fn length(value: &str) -> bool {
    let value = value.to_ascii_lowercase();
    value == "0"
        || [
            "px", "rem", "em", "ch", "ex", "vw", "vh", "vmin", "vmax", "pt", "pc", "cm", "mm",
            "in", "q", "%",
        ]
        .iter()
        .any(|unit| value.strip_suffix(unit).and_then(colour::decimal).is_some())
}

fn problem(name: &str, value: &str) -> Option<String> {
    if !schema::valid_name(name) {
        return Some(format!(
            r#""{name}" is not allowed as a token name. Names are lower-case words joined by "-", without the leading "--"."#
        ));
    }
    if value.contains([';', '{', '}', '<', '>']) {
        return Some(format!(
            r#"The value of "{name}" holds ";", "{{", "}}", "<" or ">", which a theme may not use."#
        ));
    }
    let Some(token) = tokens().iter().find(|t| t["name"] == name) else {
        let hint = if let Some(near) = nearest(name) {
            format!("Did you mean \"{near}\"?")
        } else {
            let names = tokens()
                .iter()
                .map(|t| text(&t["name"]))
                .collect::<Vec<_>>()
                .join(", ");
            format!("A theme sets only these: {names}.")
        };
        return Some(format!("\"{name}\" is not a theme token. {hint}"));
    };
    let kind = text(&token["kind"]);
    let trimmed = value.trim();
    let reason = match kind {
        _ if trimmed.is_empty() => "it is empty",
        "colour" if colour::parse(trimmed).is_none() => {
            "it is not a CSS colour this page recognises. Use hex (#1d1d1f), rgb(), hsl(), oklch() or oklab(), or a common colour name"
        }
        "length" if !length(trimmed) => {
            "it is not a length. Use a number with a unit, such as 0.5rem or 8px, or 0"
        }
        _ => return None,
    };
    Some(format!(
        "\"{name}\" is a {kind}, but \"{value}\" will not work: {reason}."
    ))
}

pub fn validate(theme: &Value) -> Result {
    let id = text(&theme["id"]);
    let mut problems = Vec::new();
    if builtin(id) {
        problems.push(format!(
            "\"{id}\" is a built-in theme's id. Give your theme another id."
        ));
    }
    for (name, v) in theme["tokens"].as_object().unwrap() {
        if let Some(issue) = problem(name, text(v)) {
            problems.push(issue);
        }
    }
    if problems.is_empty() {
        return Ok(());
    }
    Err(Exit::refused(format!(
        "Theme {id} cannot be added:\n  {}\nSee every token, what it colours and its built-in values with: showby theme tokens",
        problems.join("\n  ")
    )))
}

pub fn warnings(theme: &Value) {
    let values = merged(theme);
    let rgba = |key: &str| colour::parse(text(&values[key])).and_then(colour::Colour::rgba);
    let page = rgba("background").filter(|v| v.opaque());
    let mut warnings = vec![];
    for pair in list(&DATA["pairs"]) {
        let fg = text(&pair["text"]);
        let bg = text(&pair["on"]);
        let description = format!("{fg} on {bg} ({})", text(&pair["what"]));
        let (Some(page), Some(foreground), Some(background)) = (page, rgba(fg), rgba(bg)) else {
            warnings.push(format!(
                "Could not check {description}: a colour is in a form this check cannot compute."
            ));
            continue;
        };
        let background = background.over(page);
        let ratio = foreground.over(background).contrast(background);
        let least = pair["least"].as_f64().unwrap();
        if ratio < least {
            warnings.push(format!("{description} has a contrast of {ratio:.2}:1; it needs at least {least}:1 to be easy to read."));
        }
    }
    if !warnings.is_empty() {
        let n = if warnings.len() == 1 {
            "one pair".into()
        } else {
            format!("{} pairs", warnings.len())
        };
        println!(
            "Warning: {n} may be hard to read:\n  {}",
            warnings.join("\n  ")
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggested_tokens_and_lengths() {
        assert_eq!(nearest("color-border"), Some("line"));
        assert_eq!(nearest("acccent"), Some("accent"));
        assert_eq!(nearest("unexpected-long-word"), None);
        assert!(length("-.5REM"));
        assert!(!length("1e2px"));
        assert!(!length("0.5"));
    }
}
