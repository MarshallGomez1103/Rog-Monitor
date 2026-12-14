//! JavaScript value semantics used by the ports of desktop/main.js handlers.
//!
//! The Electron handlers work on plain JS values: `+x` coercion, `String(x)`, truthiness,
//! `Math.round`, object key order (array-index keys first, then insertion order) and
//! `JSON.stringify`. The renderer and the files on disk see exactly those results, so the Tauri
//! port reproduces them here instead of relying on serde_json defaults (which print 6100.0 and
//! 1e20 where JavaScript prints 6100 and 100000000000000000000).

use serde_json::{Map, Number, Value};

/// JavaScript WhiteSpace + LineTerminator (what `String.prototype.trim` and `+x` strip).
pub fn is_space(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'..='\u{000D}'
            | ' '
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

/// `String.prototype.trim`.
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_space)
}

/// `Number(s)` for a string (StringToNumber).
pub fn string_to_number(s: &str) -> f64 {
    let t = trim(s);
    if t.is_empty() {
        return 0.0;
    }
    let radix = |rest: &str, base: u32| -> f64 {
        if rest.is_empty() || !rest.chars().all(|c| c.is_digit(base)) {
            return f64::NAN;
        }
        match u128::from_str_radix(rest, base) {
            Ok(v) => v as f64,
            Err(_) => rest.chars().fold(0.0, |acc, c| acc * f64::from(base) + f64::from(c.to_digit(base).unwrap_or(0))),
        }
    };
    let b = t.as_bytes();
    if b.len() >= 2 && b[0] == b'0' {
        match b[1] {
            b'x' | b'X' => return radix(&t[2..], 16),
            b'o' | b'O' => return radix(&t[2..], 8),
            b'b' | b'B' => return radix(&t[2..], 2),
            _ => {}
        }
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if !is_decimal_literal(t) {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// StrDecimalLiteral without Infinity: [sign] (digits [. digits] | . digits) [(e|E) [sign] digits].
fn is_decimal_literal(t: &str) -> bool {
    let b = t.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_digits = i - start;
    let mut frac_digits = 0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let f = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        frac_digits = i - f;
    }
    if int_digits + frac_digits == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let e = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == e {
            return false;
        }
    }
    i == b.len()
}

/// `+v` (ToNumber). `None` is `undefined`.
pub fn to_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => string_to_number(s),
        // ToPrimitive of an array is its join(","); of a plain object "[object Object]".
        Some(Value::Array(a)) => string_to_number(&join(a)),
        Some(Value::Object(_)) => f64::NAN,
    }
}

/// `Array.prototype.join(",")`: null/undefined elements become "".
pub fn join(a: &[Value]) -> String {
    a.iter()
        .map(|e| match e {
            Value::Null => String::new(),
            other => to_string(Some(other)),
        })
        .collect::<Vec<_>>()
        .join(",")
}

/// `String(v)`. `None` is `undefined`.
pub fn to_string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => number_to_string(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => join(a),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// `Number.prototype.toString()` (shortest round-trip digits, JavaScript layout).
pub fn number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x == 0.0 {
        return "0".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    let sign = if x < 0.0 { "-" } else { "" };
    // Rust's `{:e}` gives the shortest digits that round-trip, e.g. "6.1e3".
    let sci = format!("{:e}", x.abs());
    let (mant, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let digits: String = mant.chars().filter(char::is_ascii_digit).collect();
    let k = digits.len() as i64;
    let n = exp.parse::<i64>().unwrap_or(0) + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let e = n - 1;
        let es = if e >= 0 { format!("+{e}") } else { e.to_string() };
        if k == 1 {
            format!("{digits}e{es}")
        } else {
            format!("{}.{}e{es}", &digits[..1], &digits[1..])
        }
    };
    format!("{sign}{body}")
}

/// `Math.round`: halves go up, the sign of zero is kept.
pub fn round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    let r = x.floor();
    let r = if x - r >= 0.5 { r + 1.0 } else { r };
    if r == 0.0 && x < 0.0 {
        -0.0
    } else {
        r
    }
}

/// JavaScript truthiness. `None` is `undefined`.
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// A JS number as a JSON value: integers stay integers (6100, not 6100.0); NaN/±Infinity are
/// what JSON.stringify writes for them (null).
pub fn num(x: f64) -> Value {
    if !x.is_finite() {
        return Value::Null;
    }
    if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_992.0 {
        return Value::Number(Number::from(x as i64));
    }
    Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
}

/// Canonical array index ("0", "1", … up to 2^32 - 2), which JS objects list first, ascending.
pub fn array_index(key: &str) -> Option<u32> {
    if key.is_empty() || key.len() > 10 || !key.bytes().all(|b| b.is_ascii_digit()) || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    key.parse::<u64>().ok().filter(|&v| v < u64::from(u32::MAX)).map(|v| v as u32)
}

/// Reorders every object like a JS object would list its keys: array-index keys first in
/// ascending order, then the other keys in insertion order. Numbers keep their value.
pub fn normalize(v: Value) -> Value {
    match v {
        Value::Array(a) => Value::Array(a.into_iter().map(normalize).collect()),
        Value::Object(m) => Value::Object(normalize_map(m)),
        other => other,
    }
}

pub fn normalize_map(m: Map<String, Value>) -> Map<String, Value> {
    let mut idx: Vec<(u32, String, Value)> = Vec::new();
    let mut rest: Vec<(String, Value)> = Vec::new();
    for (k, v) in m {
        match array_index(&k) {
            Some(i) => idx.push((i, k, normalize(v))),
            None => rest.push((k, normalize(v))),
        }
    }
    idx.sort_by_key(|(i, _, _)| *i);
    idx.into_iter().map(|(_, k, v)| (k, v)).chain(rest).collect()
}

/// `JSON.parse` of a text that JavaScript reads as UTF-8 (invalid bytes become U+FFFD).
pub fn parse(bytes: &[u8]) -> Option<Value> {
    serde_json::from_str::<Value>(&String::from_utf8_lossy(bytes)).ok().map(normalize)
}

fn quote(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn write_value(v: &Value, indent: &str, level: usize, out: &mut String) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(f64::NAN);
            out.push_str(&if f.is_finite() { number_to_string(f) } else { "null".into() });
        }
        Value::String(s) => quote(s, out),
        Value::Array(a) if a.is_empty() => out.push_str("[]"),
        Value::Object(m) if m.is_empty() => out.push_str("{}"),
        Value::Array(a) => {
            out.push('[');
            for (i, e) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                newline(indent, level + 1, out);
                write_value(e, indent, level + 1, out);
            }
            newline(indent, level, out);
            out.push(']');
        }
        Value::Object(m) => {
            out.push('{');
            for (i, (k, e)) in m.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                newline(indent, level + 1, out);
                quote(k, out);
                out.push(':');
                if !indent.is_empty() {
                    out.push(' ');
                }
                write_value(e, indent, level + 1, out);
            }
            newline(indent, level, out);
            out.push('}');
        }
    }
}

fn newline(indent: &str, level: usize, out: &mut String) {
    if !indent.is_empty() {
        out.push('\n');
        for _ in 0..level {
            out.push_str(indent);
        }
    }
}

/// `JSON.stringify(v)`. Keys are written in the map's order (see [`normalize`]).
#[cfg_attr(not(test), allow(dead_code))] // compact form: tests and the parity harnesses
pub fn stringify(v: &Value) -> String {
    let mut out = String::new();
    write_value(v, "", 0, &mut out);
    out
}

/// `JSON.stringify(v, null, 2)`.
pub fn stringify_pretty(v: &Value) -> String {
    let mut out = String::new();
    write_value(v, "  ", 0, &mut out);
    out
}

/// A thrown JavaScript error, as the Electron bridge turns it into a rejected promise.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsError {
    /// What `String(err)` puts before the message, e.g. `TypeError [ERR_INVALID_ARG_VALUE]`.
    pub name: String,
    pub message: String,
}

impl JsError {
    pub fn type_error(message: impl Into<String>) -> Self {
        JsError { name: "TypeError".into(), message: message.into() }
    }
}

impl std::fmt::Display for JsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.name, self.message)
    }
}

/// `util.inspect(string)` as Node prints it in argument errors (quotes and escapes).
pub fn inspect_string(s: &str) -> String {
    let quote = if !s.contains('\'') {
        '\''
    } else if !s.contains('"') {
        '"'
    } else if !s.contains('`') && !s.contains("${") {
        '`'
    } else {
        '\''
    };
    let mut out = String::new();
    out.push(quote);
    for c in s.chars() {
        let u = c as u32;
        match c {
            '\u{08}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{0C}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            '\\' => out.push_str("\\\\"),
            '\'' if quote == '\'' => out.push_str("\\'"),
            _ if u < 0x20 || (0x7F..=0x9F).contains(&u) => out.push_str(&format!("\\x{u:02X}")),
            _ => out.push(c),
        }
    }
    out.push(quote);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn number_coercion_matches_js() {
        let cases: [(&str, f64); 16] = [
            (" 0x1F40 ", 8000.0),
            ("0b101", 5.0),
            ("0o17", 15.0),
            ("\u{a0} 12 \u{feff}", 12.0),
            (".5", 0.5),
            ("5.", 5.0),
            ("", 0.0),
            ("  ", 0.0),
            ("Infinity", f64::INFINITY),
            ("-Infinity", f64::NEG_INFINITY),
            ("1e1000", f64::INFINITY),
            ("6000.4", 6000.4),
            ("+7", 7.0),
            ("-0x10", f64::NAN),
            ("1_0", f64::NAN),
            ("inf", f64::NAN),
        ];
        for (s, want) in cases {
            let got = string_to_number(s);
            assert!(got == want || (got.is_nan() && want.is_nan()), "{s:?} -> {got}");
        }
        for bad in ["0x", "1e", "e5", ".", "NaN", "infinity", "12px", "0x1g"] {
            assert!(string_to_number(bad).is_nan(), "{bad}");
        }
        assert_eq!(to_number(Some(&json!([" 7 "]))), 7.0);
        assert_eq!(to_number(Some(&json!([]))), 0.0);
        assert!(to_number(Some(&json!([1, 2]))).is_nan());
        assert!(to_number(Some(&json!({"a": 1}))).is_nan());
        assert_eq!(to_number(Some(&json!(null))), 0.0);
        assert_eq!(to_number(Some(&json!(true))), 1.0);
        assert!(to_number(None).is_nan());
    }

    #[test]
    fn strings_match_js() {
        assert_eq!(to_string(None), "undefined");
        assert_eq!(to_string(Some(&json!(null))), "null");
        assert_eq!(to_string(Some(&json!({"a": 1}))), "[object Object]");
        assert_eq!(to_string(Some(&json!(["a", null, ["b"]]))), "a,,b");
        assert_eq!(to_string(Some(&json!(5.5e21))), "5.5e+21");
        for (x, s) in [
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (-1.5e-7, "-1.5e-7"),
            (0.000001, "0.000001"),
            (1e-7, "1e-7"),
            (9_223_372_036_854_775_808.0, "9223372036854776000"),
            (6100.0, "6100"),
            (6100.5, "6100.5"),
            (-0.0, "0"),
            (5e-324, "5e-324"),
            (123_456_789_012_345_680_000.0, "123456789012345680000"),
        ] {
            assert_eq!(number_to_string(x), s);
        }
    }

    #[test]
    fn rounding_matches_math_round() {
        assert_eq!(round(1999.5), 2000.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(0.499_999_999_999_999_94), 0.0);
        assert!(round(-0.4).is_sign_negative());
        assert_eq!(round(4200.4), 4200.0);
    }

    #[test]
    fn key_order_and_stringify_match_js() {
        let v = parse(br#"{"b":1,"10":2,"a":{"z":6100.0,"2":[1e20,0.5,-0.0]},"01":3,"1":4}"#).unwrap();
        assert_eq!(stringify(&v), r#"{"1":4,"10":2,"b":1,"a":{"2":[100000000000000000000,0.5,0],"z":6100},"01":3}"#);
        assert_eq!(
            stringify_pretty(&json!({"a": [], "b": {}, "c": [1, {"d": "x\u{1}\n"}]})),
            "{\n  \"a\": [],\n  \"b\": {},\n  \"c\": [\n    1,\n    {\n      \"d\": \"x\\u0001\\n\"\n    }\n  ]\n}"
        );
        assert_eq!(array_index("4294967294"), Some(4_294_967_294));
        assert_eq!(array_index("4294967295"), None);
        assert_eq!(array_index("-1"), None);
        assert_eq!(num(6100.0), json!(6100));
        assert_eq!(num(f64::NAN), Value::Null);
    }

    #[test]
    fn inspect_like_node() {
        assert_eq!(inspect_string("it's\0\n\t\u{7f}\u{1}x"), "\"it's\\x00\\n\\t\\x7F\\x01x\"");
        assert_eq!(inspect_string("a\0b"), "'a\\x00b'");
    }
}
