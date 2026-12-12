// The two input files use a small subset of the protocol schemas. Rebuild
// objects in schema order and omit unknown fields, just like the CLI parser.
use crate::{Value, args::number, json, list, text};

pub fn parse(source: &str) -> Result<Value, String> {
    serde_json::from_str(source).map_err(|error| {
        let input = source.trim();
        let reason = if input == "{" || error.to_string().starts_with("key must be a string") {
            "Expected '}'".into()
        } else if error.is_eof() {
            "Unexpected EOF".into()
        } else if input.starts_with(|c: char| c.is_ascii_alphabetic()) {
            let word = input
                .split(|c: char| !c.is_ascii_alphanumeric())
                .next()
                .unwrap_or("");
            format!("Unexpected identifier \"{word}\"")
        } else if error.to_string().starts_with("trailing comma") {
            "Property name must be a string literal".into()
        } else {
            error.to_string()
        };
        format!("JSON Parse error: {reason}")
    })
}

pub fn validate(name: &str, input: &Value) -> Result<Value, String> {
    let schemas: Value = serde_json::from_str(include_str!("../assets/schemas.json")).unwrap();
    let mut errors = vec![];
    let result = read(&schemas[name], Some(input), "", &mut errors);
    if errors.is_empty() {
        Ok(result)
    } else {
        Err(errors.join("; "))
    }
}

pub fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('-')
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn read(schema: &Value, input: Option<&Value>, path: &str, errors: &mut Vec<String>) -> Value {
    let label = if path.is_empty() { "(top)" } else { path };
    let child = |key: &str| {
        if path.is_empty() {
            key.into()
        } else {
            format!("{path}.{key}")
        }
    };
    let expected = text(&schema["type"]);
    let received = match input {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::Object(_)) => "object",
    };
    let value = input.unwrap_or(&Value::Null);
    if let Some(options) = schema["enum"].as_array() {
        if !options.contains(value) {
            let choices = options
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("|");
            errors.push(format!(
                "{label}: Invalid option: expected one of {choices}"
            ));
        }
        return value.clone();
    }
    if expected != received {
        let kind = if schema["additionalProperties"].is_object() {
            "record"
        } else {
            expected
        };
        errors.push(format!(
            "{label}: Invalid input: expected {kind}, received {received}"
        ));
        return Value::Null;
    }
    match value {
        Value::Object(map) => {
            let mut out = json!({});
            if let Some(fields) = schema["properties"].as_object() {
                for (key, field) in fields {
                    if map.contains_key(key) || list(&schema["required"]).iter().any(|v| v == key) {
                        out[key] = read(field, map.get(key), &child(key), errors);
                    }
                }
            } else {
                for (key, v) in map {
                    if key != "__proto__" {
                        out[key] = read(
                            &schema["additionalProperties"],
                            Some(v),
                            &child(key),
                            errors,
                        );
                    }
                }
            }
            out
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .enumerate()
                .map(|(i, v)| read(&schema["items"], Some(v), &child(&i.to_string()), errors))
                .collect(),
        ),
        Value::String(s) => {
            let len = s.encode_utf16().count() as u64;
            if let Some(pattern) = schema["pattern"].as_str()
                && (!valid_name(s) || (pattern.contains("{0,62}") && len > 63))
            {
                errors.push(format!(
                    "{label}: Invalid string: must match pattern /{pattern}/"
                ));
            }
            if let Some(min) = schema["minLength"].as_u64().filter(|&n| len < n) {
                errors.push(format!(
                    "{label}: Too small: expected string to have >={min} characters"
                ));
            }
            if let Some(max) = schema["maxLength"].as_u64().filter(|&n| len > n) {
                errors.push(format!(
                    "{label}: Too big: expected string to have <={max} characters"
                ));
            }
            value.clone()
        }
        Value::Number(n) => {
            let n = n.as_f64().unwrap();
            if let Some(min) = schema["minimum"].as_f64().filter(|&min| n < min) {
                errors.push(format!("{label}: Too small: expected number to be >={min}"));
            }
            number(n)
        }
        _ => value.clone(),
    }
}
