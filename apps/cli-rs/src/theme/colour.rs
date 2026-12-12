use super::DATA;

#[derive(Clone, Copy)]
pub struct Rgba([f64; 3], f64);

impl Rgba {
    pub fn opaque(self) -> bool {
        self.1 >= 1.
    }

    pub fn over(self, background: Self) -> Self {
        Self(
            std::array::from_fn(|i| self.0[i] * self.1 + background.0[i] * (1. - self.1)),
            1.,
        )
    }

    fn luminance(self) -> f64 {
        let [r, g, b] = self.0.map(|v| {
            let s = v / 255.;
            if s <= 0.04045 {
                s / 12.92
            } else {
                ((s + 0.055) / 1.055).powf(2.4)
            }
        });
        0.2126 * r + 0.7152 * g + 0.0722 * b
    }

    pub fn contrast(self, other: Self) -> f64 {
        let a = self.luminance();
        let b = other.luminance();
        (a.max(b) + 0.05) / (a.min(b) + 0.05)
    }
}

// The CLI accepts more CSS forms than it can measure for contrast.
#[derive(Clone, Copy)]
pub enum Colour {
    Measured(Rgba),
    Unmeasured,
}

impl Colour {
    pub fn rgba(self) -> Option<Rgba> {
        match self {
            Self::Measured(c) => Some(c),
            Self::Unmeasured => None,
        }
    }
}

pub fn decimal(s: &str) -> Option<f64> {
    let digits = s.strip_prefix('-').unwrap_or(s);
    if !digits.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return None;
    }
    s.parse().ok()
}

fn amount(s: &str, scale: f64) -> Option<f64> {
    if s == "none" {
        return Some(0.);
    }
    if let Some(percent) = s.strip_suffix('%') {
        return Some(decimal(percent)? / 100. * scale);
    }
    decimal(s)
}

fn hue(s: &str) -> Option<f64> {
    let degrees = if let Some(turn) = s.strip_suffix("turn") {
        decimal(turn)? * 360.
    } else if let Some(grad) = s.strip_suffix("grad") {
        decimal(grad)? * 0.9
    } else if let Some(rad) = s.strip_suffix("rad") {
        decimal(rad)?.to_degrees()
    } else {
        decimal(s.strip_suffix("deg").unwrap_or(s))?
    };
    Some(degrees.rem_euclid(360.))
}

fn hex(digits: &str) -> Option<Rgba> {
    if !matches!(digits.len(), 3 | 4 | 6 | 8) || !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let width = if digits.len() <= 4 { 1 } else { 2 };
    let mut channels = [255.; 4];
    for (i, chunk) in digits.as_bytes().chunks(width).enumerate() {
        let value = u8::from_str_radix(std::str::from_utf8(chunk).ok()?, 16).ok()?;
        channels[i] = f64::from(if width == 1 { value * 17 } else { value });
    }
    let [r, g, b, a] = channels;
    Some(Rgba([r, g, b], a / 255.))
}

fn hsl(h: f64, s: f64, l: f64) -> [f64; 3] {
    let c = s * l.min(1. - l);
    [0., 8., 4.].map(|n| {
        let k = (n + h / 30.) % 12.;
        255. * (l - c * (k - 3.).min(9. - k).clamp(-1., 1.))
    })
}

fn oklab(light: f64, a: f64, b: f64) -> [f64; 3] {
    let l = (light + 0.3963377774 * a + 0.2158037573 * b).powi(3);
    let m = (light - 0.1055613458 * a - 0.0638541728 * b).powi(3);
    let s = (light - 0.0894841775 * a - 1.291485548 * b).powi(3);
    let linear = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    linear.map(|v| {
        let gamma = if v <= 0.0031308 {
            v * 12.92
        } else {
            1.055 * v.powf(1. / 2.4) - 0.055
        };
        255. * gamma.clamp(0., 1.)
    })
}

fn arguments(s: &str) -> Vec<&str> {
    let mut args = vec![];
    let mut depth = 0_i32;
    let mut start = 0;
    for (offset, c) in s.char_indices() {
        match c {
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => {
                args.push(s[start..offset].trim());
                start = offset + 1;
            }
            _ => (),
        }
    }
    args.push(s[start..].trim());
    args
}

fn mix_part(s: &str, depth: usize) -> bool {
    let (colour, percent) = if let Some((p, c)) = s.split_once(char::is_whitespace)
        && p.ends_with('%')
    {
        (c, p)
    } else if let Some((c, p)) = s.rsplit_once(char::is_whitespace)
        && p.ends_with('%')
    {
        (c, p)
    } else {
        (s, "0%")
    };
    amount(percent, 1.).is_some() && parse_inner(colour.trim(), depth + 1).is_some()
}

pub fn parse(value: &str) -> Option<Colour> {
    parse_inner(&value.trim().to_lowercase(), 0)
}

fn parse_inner(s: &str, depth: usize) -> Option<Colour> {
    if depth > 64 {
        return None;
    }
    if s == "currentcolor" {
        return Some(Colour::Unmeasured);
    }
    if let Some(digits) = DATA["colours"][s].as_str().unwrap_or(s).strip_prefix('#') {
        return hex(digits).map(Colour::Measured);
    }
    let (name, body) = s.strip_suffix(')')?.split_once('(')?;
    if body.contains(['\n', '\r']) {
        return None;
    }
    if name == "light-dark" {
        let sides = arguments(body);
        return (sides.len() == 2 && sides.iter().all(|v| parse_inner(v, depth + 1).is_some()))
            .then_some(Colour::Unmeasured);
    }
    if name == "color-mix" {
        let args = arguments(body);
        let [method, first, second] = args.as_slice() else {
            return None;
        };
        let words = method.split_whitespace().collect::<Vec<_>>();
        let (["in", space]
        | [
            "in",
            space,
            "shorter" | "longer" | "increasing" | "decreasing",
            "hue",
        ]) = words.as_slice()
        else {
            return None;
        };
        return (space
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            && mix_part(first, depth)
            && mix_part(second, depth))
        .then_some(Colour::Unmeasured);
    }
    let parts = body.replace('/', " / ").replace(',', " ");
    let mut parts = parts.split_whitespace().collect::<Vec<_>>();
    if name == "color" {
        match parts.first().copied()? {
            "srgb" | "srgb-linear" | "display-p3" | "a98-rgb" | "prophoto-rgb" | "rec2020"
            | "xyz" | "xyz-d50" | "xyz-d65" => {
                parts.remove(0);
            }
            _ => return None,
        }
    }
    let [x, y, z, rest @ ..] = parts.as_slice() else {
        return None;
    };
    let unmeasured = matches!(name, "lch" | "lab" | "hwb" | "color");
    let alpha = match rest {
        [] => 1.,
        ["/", a] => amount(a, 1.)?,
        [a] if !unmeasured => amount(a, 1.)?,
        _ => return None,
    };
    if unmeasured {
        if body.contains(',') {
            return None;
        }
        for (i, v) in [x, y, z].into_iter().enumerate() {
            if (i == 0 && name == "hwb") || (i == 2 && name == "lch") {
                if *v != "none" {
                    hue(v)?;
                }
            } else {
                amount(v, 1.)?;
            }
        }
        return Some(Colour::Unmeasured);
    }
    let rgb = match name.strip_suffix('a').unwrap_or(name) {
        "rgb" => [amount(x, 255.)?, amount(y, 255.)?, amount(z, 255.)?].map(|v| v.clamp(0., 255.)),
        "hsl" => {
            let percent = |v: &str| amount(v, 100.).map(|n| (n / 100.).clamp(0., 1.));
            hsl(hue(x)?, percent(y)?, percent(z)?)
        }
        "oklab" => oklab(amount(x, 1.)?, amount(y, 0.4)?, amount(z, 0.4)?),
        "oklch" => {
            let angle = hue(z)?.to_radians();
            let chroma = amount(y, 0.4)?;
            oklab(amount(x, 1.)?, chroma * angle.cos(), chroma * angle.sin())
        }
        _ => return None,
    };
    Some(Colour::Measured(Rgba(rgb, alpha.clamp(0., 1.))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contrast_and_css_forms() {
        let rgb = |s: &str| parse(s).unwrap().rgba().unwrap();
        assert_eq!(rgb("#000").contrast(rgb("white")), 21.);
        assert_eq!(rgb("rgb(255 0 0)").contrast(rgb("hsl(0turn 100% 50%)")), 1.);
        assert_eq!(
            rgb("#abcd")
                .over(rgb("#000"))
                .contrast(rgb("#aabbccdd").over(rgb("black"))),
            1.
        );
        assert!(
            parse("color-mix(in srgb, red, oklch(.6 .2 40) 80%)")
                .unwrap()
                .rgba()
                .is_none()
        );
        assert!(parse("light-dark(not-a-colour, red)").is_none());
        assert!(parse("rgb(1, 2, 3 /)").is_none());
    }
}
