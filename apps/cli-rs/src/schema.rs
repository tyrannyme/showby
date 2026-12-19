// The two input files use a small subset of the protocol schemas. Rebuild
// objects in schema order and omit unknown fields, just like the CLI parser.
use crate::{Value, args::number, json, list, text};

/// Parses JSON as the CLI's `JSON.parse` does, failing with the words JavaScriptCore uses.
pub fn parse(source: &str) -> Result<Value, String> {
    let chars: Vec<char> = source.chars().collect();
    let mut parser = Lexer {
        s: &chars,
        p: 0,
        error: None,
        word: String::new(),
    };
    let found = match parser.next() {
        _ if parser.error.is_some() => Err(String::new()),
        first => parser.value(first).and_then(|last| {
            if last == Tok::End {
                Ok(())
            } else {
                Err(String::new())
            }
        }),
    };
    if let Err(problem) = found {
        // A token the lexer could not read speaks for the failure it caused.
        let reason = match parser.error {
            Some(error) => error,
            None if problem.is_empty() => "Unable to parse JSON string".into(),
            None => problem,
        };
        return Err(format!("JSON Parse error: {reason}"));
    }
    // Only lone surrogates and numbers out of range get here and fail; JavaScript takes both.
    serde_json::from_str(source).map_err(|error| format!("JSON Parse error: {error}"))
}

#[derive(PartialEq, Clone, Copy)]
enum Tok {
    LBracket,
    RBracket,
    LBrace,
    RBrace,
    LParen,
    RParen,
    Comma,
    Colon,
    Dot,
    Assign,
    Semi,
    Value,
    Str,
    Word,
    End,
    Error,
}

/// JavaScriptCore's JSON lexer, one token at a time.
struct Lexer<'a> {
    s: &'a [char],
    p: usize,
    error: Option<String>,
    /// The last identifier read.
    word: String,
}

impl Lexer<'_> {
    fn at(&self, i: usize) -> Option<char> {
        self.s.get(i).copied()
    }
    fn digits(&mut self) {
        while self.at(self.p).is_some_and(|c| c.is_ascii_digit()) {
            self.p += 1;
        }
    }
    fn fail(&mut self, message: String) -> Tok {
        self.error = Some(message);
        Tok::Error
    }
    fn literal(&mut self, word: &str) -> bool {
        let n = word.chars().count();
        let found = self
            .s
            .get(self.p..self.p + n)
            .is_some_and(|s| s.iter().copied().eq(word.chars()));
        if found {
            self.p += n;
        }
        found
    }
    fn next(&mut self) -> Tok {
        while matches!(self.at(self.p), Some(' ' | '\t' | '\n' | '\r')) {
            self.p += 1;
        }
        let Some(c) = self.at(self.p) else {
            return Tok::End;
        };
        let single = match c {
            '[' => Some(Tok::LBracket),
            ']' => Some(Tok::RBracket),
            '{' => Some(Tok::LBrace),
            '}' => Some(Tok::RBrace),
            '(' => Some(Tok::LParen),
            ')' => Some(Tok::RParen),
            ',' => Some(Tok::Comma),
            ':' => Some(Tok::Colon),
            '.' => Some(Tok::Dot),
            '=' => Some(Tok::Assign),
            ';' => Some(Tok::Semi),
            _ => None,
        };
        if let Some(tok) = single {
            self.p += 1;
            return tok;
        }
        match c {
            '"' => self.string(),
            '\'' => self.fail("Single quotes (') are not allowed in JSON".into()),
            '-' | '0'..='9' => self.number(),
            // A literal needs no break after it: "trueish" is true, then the word "ish".
            't' | 'f' | 'n'
                if self.literal("true") || self.literal("false") || self.literal("null") =>
            {
                Tok::Value
            }
            'a'..='z' | 'A'..='Z' | '_' | '$' => {
                let start = self.p;
                while self
                    .at(self.p)
                    .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
                {
                    self.p += 1;
                }
                self.word = self.s[start..self.p].iter().collect();
                Tok::Word
            }
            other => self.fail(format!("Unrecognized token '{other}'")),
        }
    }
    fn number(&mut self) -> Tok {
        if self.at(self.p) == Some('-') {
            self.p += 1;
        }
        match self.at(self.p) {
            Some('0') => self.p += 1,
            Some('1'..='9') => self.digits(),
            _ => return self.fail("Invalid number".into()),
        }
        if self.at(self.p) == Some('.') {
            self.p += 1;
            if !self.at(self.p).is_some_and(|c| c.is_ascii_digit()) {
                return self.fail("Invalid digits after decimal point".into());
            }
            self.digits();
        }
        // An exponent without digits is left unread, to be read as a word.
        if matches!(self.at(self.p), Some('e' | 'E')) {
            let mark = self.p;
            self.p += 1;
            if matches!(self.at(self.p), Some('+' | '-')) {
                self.p += 1;
            }
            if self.at(self.p).is_some_and(|c| c.is_ascii_digit()) {
                self.digits();
            } else {
                self.p = mark;
            }
        }
        Tok::Value
    }
    fn string(&mut self) -> Tok {
        self.p += 1;
        loop {
            match self.at(self.p) {
                Some('"') => {
                    self.p += 1;
                    return Tok::Str;
                }
                Some('\\') => {
                    self.p += 1;
                    match self.at(self.p) {
                        Some('"' | '\\' | '/' | 'b' | 'f' | 'n' | 'r' | 't') => self.p += 1,
                        Some('u') => {
                            if self.s.len() - self.p < 5 {
                                return self.fail("\\u must be followed by 4 hex digits".into());
                            }
                            let escape = &self.s[self.p..self.p + 5];
                            if !escape[1..].iter().all(|c| c.is_ascii_hexdigit()) {
                                let escape: String = escape.iter().collect();
                                return self
                                    .fail(format!("\"\\{escape}\" is not a valid unicode escape"));
                            }
                            self.p += 5;
                        }
                        Some(other) => {
                            return self.fail(format!("Invalid escape character {other}"));
                        }
                        None => return self.fail("Unterminated string".into()),
                    }
                }
                Some(c) if c >= ' ' => self.p += 1,
                _ => return self.fail("Unterminated string".into()),
            }
        }
    }
    /// Reads the value starting at `tok`, and returns the token after it.
    fn value(&mut self, tok: Tok) -> Result<Tok, String> {
        let unexpected = |c: char| Err(format!("Unexpected token '{c}'"));
        match tok {
            Tok::Value | Tok::Str => Ok(self.next()),
            Tok::LBracket => {
                let mut tok = self.next();
                if tok == Tok::RBracket {
                    return Ok(self.next());
                }
                loop {
                    match self.value(tok)? {
                        Tok::Comma => {
                            tok = self.next();
                            if tok == Tok::RBracket {
                                return Err(
                                    "Unexpected comma at the end of array expression".into()
                                );
                            }
                        }
                        Tok::RBracket => return Ok(self.next()),
                        _ => return Err("Expected ']'".into()),
                    }
                }
            }
            Tok::LBrace => {
                let mut tok = self.next();
                if tok == Tok::RBrace {
                    return Ok(self.next());
                }
                if tok != Tok::Str {
                    return Err("Expected '}'".into());
                }
                loop {
                    if self.next() != Tok::Colon {
                        return Err(
                            "Expected ':' before value in object property definition".into()
                        );
                    }
                    tok = self.next();
                    match self.value(tok)? {
                        Tok::Comma => {
                            if self.next() != Tok::Str {
                                return Err("Property name must be a string literal".into());
                            }
                        }
                        Tok::RBrace => return Ok(self.next()),
                        _ => return Err("Expected '}'".into()),
                    }
                }
            }
            Tok::RBracket => unexpected(']'),
            Tok::RBrace => unexpected('}'),
            Tok::LParen => unexpected('('),
            Tok::RParen => unexpected(')'),
            Tok::Comma => unexpected(','),
            Tok::Colon => unexpected(':'),
            Tok::Dot => unexpected('.'),
            Tok::Assign => unexpected('='),
            Tok::Semi => unexpected(';'),
            Tok::Word => Err(format!("Unexpected identifier \"{}\"", self.word)),
            Tok::End => Err("Unexpected EOF".into()),
            Tok::Error => Err("Could not parse value expression".into()),
        }
    }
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
