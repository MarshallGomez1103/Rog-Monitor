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
        Some(v @ Value::String(s)) => non_finite(v).unwrap_or_else(|| string_to_number(s)),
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
        Some(v @ Value::String(s)) => non_finite(v).map(number_to_string).unwrap_or_else(|| s.clone()),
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

// ---- what a Rust `String` / serde_json `Number` cannot hold ----
//
// JavaScript strings are UTF-16 and may hold lone surrogates, and JSON.parse reads a number out
// of the f64 range as ±Infinity. Both are kept inside ordinary `Value`s with a private encoding,
// so a file that is read and written back keeps them exactly as JSON.stringify writes them:
// - U+10FFFF (`ESC`) starts an escape: `ESC ESC` is a literal U+10FFFF and `ESC` followed by
//   U+10F000 + k is the lone surrogate 0xD800 + k;
// - a string that is exactly `ESC "Infinity"` / `ESC "-Infinity"` is the number ±Infinity
//   (JSON.stringify writes it as null).
// Strings that come from elsewhere (IPC payloads, script output) go through [`enc`] first.

const ESC: char = '\u{10FFFF}';
const SURROGATE_BASE: u32 = 0x10_F000;
const POS_INF: &str = "\u{10FFFF}Infinity";
const NEG_INF: &str = "\u{10FFFF}-Infinity";

/// The ±Infinity that JSON.parse gave for an out-of-range number, if `v` is one.
pub fn non_finite(v: &Value) -> Option<f64> {
    match v {
        Value::String(s) if s == POS_INF => Some(f64::INFINITY),
        Value::String(s) if s == NEG_INF => Some(f64::NEG_INFINITY),
        _ => None,
    }
}

/// `typeof v === 'string'` (a ±Infinity read from a file is a number, not a string).
pub fn as_str(v: &Value) -> Option<&str> {
    match v {
        Value::String(s) if non_finite(v).is_none() => Some(s),
        _ => None,
    }
}

fn push_char(c: char, out: &mut Vec<u16>) {
    let mut b = [0u16; 2];
    out.extend_from_slice(c.encode_utf16(&mut b));
}

/// The UTF-16 code units JavaScript sees for an encoded string.
pub fn units(s: &str) -> Vec<u16> {
    let mut out = Vec::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != ESC {
            push_char(c, &mut out);
            continue;
        }
        match it.peek().copied() {
            Some(ESC) => {
                it.next();
                push_char(ESC, &mut out);
            }
            Some(n) if (SURROGATE_BASE..SURROGATE_BASE + 0x800).contains(&(n as u32)) => {
                it.next();
                out.push((0xD800 + (n as u32 - SURROGATE_BASE)) as u16);
            }
            // not an escape (never produced by `enc`/`from_units`): a bare U+10FFFF
            _ => push_char(ESC, &mut out),
        }
    }
    out
}

/// An encoded string from UTF-16 code units (lone surrogates included).
pub fn from_units(u: &[u16]) -> String {
    let mut s = String::with_capacity(u.len());
    for r in char::decode_utf16(u.iter().copied()) {
        match r {
            Ok(ESC) => {
                s.push(ESC);
                s.push(ESC);
            }
            Ok(c) => s.push(c),
            Err(e) => {
                s.push(ESC);
                s.push(char::from_u32(SURROGATE_BASE + u32::from(e.unpaired_surrogate()) - 0xD800).unwrap_or('\u{FFFD}'));
            }
        }
    }
    s
}

/// `s.length` of a JavaScript string.
pub fn utf16_len(s: &str) -> usize {
    units(s).len()
}

/// A Rust string as an encoded JavaScript string.
pub fn enc(s: &str) -> String {
    if s.contains(ESC) {
        s.replace(ESC, "\u{10FFFF}\u{10FFFF}")
    } else {
        s.to_string()
    }
}

/// A value that arrived over IPC (or any other place that is not [`parse_exact`]) as JavaScript
/// sees it: strings encoded, keys in JS order.
pub fn from_ipc(v: Value) -> Value {
    fn encode(v: Value) -> Value {
        match v {
            Value::String(s) => Value::String(enc(&s)),
            Value::Array(a) => Value::Array(a.into_iter().map(encode).collect()),
            Value::Object(m) => Value::Object(m.into_iter().map(|(k, v)| (enc(&k), encode(v))).collect()),
            other => other,
        }
    }
    normalize(encode(v))
}

/// Why [`parse_exact`] gave no value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParseError {
    /// JSON.parse throws a SyntaxError.
    Syntax,
    /// Valid JSON nested deeper than [`MAX_DEPTH`]. JSON.parse reads it; JSON.stringify throws
    /// RangeError a few thousand levels down. The Rust side keeps its recursion bounded instead.
    TooDeep,
}

/// Deepest nesting [`parse_exact`] builds. Every recursive walk of a value (normalize, clone,
/// drop, printing) then stays well inside a 2 MiB thread stack, also in debug builds (measured:
/// release handles ~4000 levels, debug ~750). V8 itself stops at JSON.stringify, ~3000-5000 deep.
pub const MAX_DEPTH: usize = 512;

/// What `JSON.stringify` reports when it runs out of stack (for stores past [`MAX_DEPTH`]).
pub const STACK_EXCEEDED: &str = "Maximum call stack size exceeded";

struct Reader<'a> {
    b: &'a [u8],
    i: usize,
}

impl Reader<'_> {
    fn ws(&mut self) {
        while let Some(b' ' | b'\t' | b'\n' | b'\r') = self.b.get(self.i) {
            self.i += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }

    fn eat(&mut self, c: u8) -> bool {
        let hit = self.peek() == Some(c);
        if hit {
            self.i += 1;
        }
        hit
    }

    fn word(&mut self, w: &[u8]) -> Result<(), ParseError> {
        if self.b.get(self.i..).is_some_and(|rest| rest.starts_with(w)) {
            self.i += w.len();
            Ok(())
        } else {
            Err(ParseError::Syntax)
        }
    }

    fn digits(&mut self) -> usize {
        let start = self.i;
        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
            self.i += 1;
        }
        self.i - start
    }

    /// JSON number → the f64 JavaScript gets (correctly rounded, ±Infinity past the range).
    fn number(&mut self) -> Result<Value, ParseError> {
        let start = self.i;
        self.eat(b'-');
        match self.peek() {
            Some(b'0') => self.i += 1,
            Some(b'1'..=b'9') => {
                self.digits();
            }
            _ => return Err(ParseError::Syntax),
        }
        if self.eat(b'.') && self.digits() == 0 {
            return Err(ParseError::Syntax);
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.i += 1;
            if !self.eat(b'+') {
                self.eat(b'-');
            }
            if self.digits() == 0 {
                return Err(ParseError::Syntax);
            }
        }
        let text = std::str::from_utf8(&self.b[start..self.i]).map_err(|_| ParseError::Syntax)?;
        let x: f64 = text.parse().map_err(|_| ParseError::Syntax)?;
        Ok(if x.is_infinite() {
            Value::String(if x > 0.0 { POS_INF } else { NEG_INF }.into())
        } else if x == 0.0 && x.is_sign_negative() {
            Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
        } else {
            num(x)
        })
    }

    fn string(&mut self) -> Result<String, ParseError> {
        if !self.eat(b'"') {
            return Err(ParseError::Syntax);
        }
        let mut u: Vec<u16> = Vec::new();
        loop {
            let start = self.i;
            while let Some(&c) = self.b.get(self.i) {
                if c == b'"' || c == b'\\' || c < 0x20 {
                    break;
                }
                self.i += 1;
            }
            // the run stops at an ASCII byte (or the end), so it is whole UTF-8
            let run = std::str::from_utf8(&self.b[start..self.i]).map_err(|_| ParseError::Syntax)?;
            u.extend(run.encode_utf16());
            match self.peek() {
                Some(b'"') => {
                    self.i += 1;
                    return Ok(from_units(&u));
                }
                Some(b'\\') => {
                    self.i += 1;
                    let e = self.peek().ok_or(ParseError::Syntax)?;
                    self.i += 1;
                    u.push(match e {
                        b'"' => 0x22,
                        b'\\' => 0x5C,
                        b'/' => 0x2F,
                        b'b' => 0x08,
                        b'f' => 0x0C,
                        b'n' => 0x0A,
                        b'r' => 0x0D,
                        b't' => 0x09,
                        b'u' => {
                            let hex = self.b.get(self.i..self.i + 4).ok_or(ParseError::Syntax)?;
                            if !hex.iter().all(u8::is_ascii_hexdigit) {
                                return Err(ParseError::Syntax);
                            }
                            self.i += 4;
                            hex.iter().fold(0u16, |acc, h| (acc << 4) | (char::from(*h).to_digit(16).unwrap_or(0) as u16))
                        }
                        _ => return Err(ParseError::Syntax),
                    });
                }
                // a raw control character or the end of the text
                _ => return Err(ParseError::Syntax),
            }
        }
    }

    /// `"key" :` inside an object.
    fn key(&mut self) -> Result<String, ParseError> {
        self.ws();
        let k = self.string()?;
        self.ws();
        if self.eat(b':') {
            Ok(k)
        } else {
            Err(ParseError::Syntax)
        }
    }
}

enum Frame {
    Arr(Vec<Value>),
    Obj(Map<String, Value>, String),
}

/// `JSON.parse` of a text that JavaScript reads as UTF-8 (invalid bytes become U+FFFD), for
/// anything JSON.parse accepts: any depth (no recursion here), numbers rounded like V8 and
/// ±Infinity past the f64 range, lone surrogates (see the encoding notes above). Keys come out
/// in JavaScript order.
pub fn parse_exact(bytes: &[u8]) -> Result<Value, ParseError> {
    let text = String::from_utf8_lossy(bytes);
    let mut r = Reader { b: text.as_bytes(), i: 0 };
    // built containers (at most MAX_DEPTH) and, past them, containers that are only checked
    let mut stack: Vec<Frame> = Vec::new();
    let mut skipped: Vec<bool> = Vec::new(); // true = array
    let mut too_deep = false;
    'value: loop {
        r.ws();
        let mut v = match r.peek().ok_or(ParseError::Syntax)? {
            open @ (b'[' | b'{') => {
                r.i += 1;
                let is_arr = open == b'[';
                let deep = stack.len() >= MAX_DEPTH;
                too_deep |= deep;
                r.ws();
                if r.eat(if is_arr { b']' } else { b'}' }) {
                    if is_arr {
                        Value::Array(Vec::new())
                    } else {
                        Value::Object(Map::new())
                    }
                } else {
                    let key = if is_arr { None } else { Some(r.key()?) };
                    if deep {
                        skipped.push(is_arr);
                    } else {
                        stack.push(match key {
                            None => Frame::Arr(Vec::new()),
                            Some(k) => Frame::Obj(Map::new(), k),
                        });
                    }
                    continue 'value;
                }
            }
            b'"' => Value::String(r.string()?),
            b't' => r.word(b"true").map(|_| Value::Bool(true))?,
            b'f' => r.word(b"false").map(|_| Value::Bool(false))?,
            b'n' => r.word(b"null").map(|_| Value::Null)?,
            b'-' | b'0'..=b'9' => r.number()?,
            _ => return Err(ParseError::Syntax),
        };
        loop {
            // put the finished value into its container
            let is_arr = match (skipped.last(), stack.last_mut()) {
                (Some(&a), _) => a,
                (None, None) => {
                    r.ws();
                    return match (r.i == r.b.len(), too_deep) {
                        (false, _) => Err(ParseError::Syntax),
                        (true, true) => Err(ParseError::TooDeep),
                        (true, false) => Ok(normalize(v)),
                    };
                }
                (None, Some(Frame::Arr(a))) => {
                    a.push(v);
                    true
                }
                (None, Some(Frame::Obj(m, k))) => {
                    m.insert(std::mem::take(k), v);
                    false
                }
            };
            r.ws();
            match r.peek() {
                Some(b',') => {
                    r.i += 1;
                    if !is_arr {
                        let k = r.key()?;
                        if let (true, Some(Frame::Obj(_, slot))) = (skipped.is_empty(), stack.last_mut()) {
                            *slot = k;
                        }
                    }
                    continue 'value;
                }
                Some(b']') if is_arr => {}
                Some(b'}') if !is_arr => {}
                _ => return Err(ParseError::Syntax),
            }
            r.i += 1;
            v = if skipped.pop().is_some() {
                Value::Null
            } else {
                match stack.pop() {
                    Some(Frame::Arr(a)) => Value::Array(a),
                    Some(Frame::Obj(m, _)) => Value::Object(m),
                    None => Value::Null,
                }
            };
        }
    }
}

/// `JSON.parse` for the files that are not kept byte-exact (settings and the like): the same
/// reader, with ±Infinity as null and a lone surrogate as U+FFFD. `None` where JSON.parse
/// throws (and past [`MAX_DEPTH`]).
pub fn parse(bytes: &[u8]) -> Option<Value> {
    fn plain(v: Value) -> Value {
        match v {
            Value::String(_) if non_finite(&v).is_some() => Value::Null,
            Value::String(s) => Value::String(String::from_utf16_lossy(&units(&s))),
            Value::Array(a) => Value::Array(a.into_iter().map(plain).collect()),
            Value::Object(m) => Value::Object(m.into_iter().map(|(k, v)| (String::from_utf16_lossy(&units(&k)), plain(v))).collect()),
            other => other,
        }
    }
    parse_exact(bytes).ok().map(plain)
}

fn quote(s: &str, out: &mut String) {
    out.push('"');
    for r in char::decode_utf16(units(s)) {
        match r {
            Ok('"') => out.push_str("\\\""),
            Ok('\\') => out.push_str("\\\\"),
            Ok('\u{08}') => out.push_str("\\b"),
            Ok('\u{0C}') => out.push_str("\\f"),
            Ok('\n') => out.push_str("\\n"),
            Ok('\r') => out.push_str("\\r"),
            Ok('\t') => out.push_str("\\t"),
            Ok(c) if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            Ok(c) => out.push(c),
            // well-formed JSON.stringify: a lone surrogate is written as an escape
            Err(e) => out.push_str(&format!("\\u{:04x}", e.unpaired_surrogate())),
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
        Value::String(_) if non_finite(v).is_some() => out.push_str("null"),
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

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    /// Inputs and V8's results recorded by tests/gen-json-cases.js.
    #[test]
    fn parse_exact_reads_what_json_parse_reads() {
        let cases: Value = serde_json::from_str(include_str!("../tests/json-parse-cases.json")).unwrap();
        let (mut ok, mut thrown, mut deep) = (0, 0, 0);
        for (i, c) in cases.as_array().unwrap().iter().enumerate() {
            let input = hex(c["hex"].as_str().unwrap());
            let got = parse_exact(&input);
            if c.get("throws").is_some() {
                assert_eq!(got, Err(ParseError::Syntax), "case {i}: JSON.parse throws");
                thrown += 1;
            } else if c["depth"].as_u64().unwrap() as usize > MAX_DEPTH {
                assert_eq!(got, Err(ParseError::TooDeep), "case {i}");
                deep += 1;
            } else {
                let v = got.unwrap_or_else(|e| panic!("case {i}: {e:?}"));
                assert_eq!(stringify(&v), c["compact"].as_str().unwrap(), "case {i}");
                if let Some(p) = c.get("pretty") {
                    assert_eq!(stringify_pretty(&v), p.as_str().unwrap(), "case {i}");
                }
                ok += 1;
            }
        }
        assert!(ok > 40 && thrown > 40 && deep >= 5, "{ok} {thrown} {deep}");
    }

    #[test]
    fn non_finite_and_lone_surrogates_behave_like_js_values() {
        let v = parse_exact(br#"{"a":1e400,"b":-1e999,"s":"\ud800","t":"\udbff\udfff"}"#).unwrap();
        assert_eq!(non_finite(&v["a"]), Some(f64::INFINITY));
        assert_eq!(to_number(Some(&v["b"])), f64::NEG_INFINITY);
        assert_eq!(to_string(Some(&v["a"])), "Infinity");
        assert!(truthy(Some(&v["a"])));
        assert_eq!(as_str(&v["a"]), None, "typeof Infinity is number");
        assert_eq!(units(as_str(&v["s"]).unwrap()), [0xD800]);
        assert_eq!(utf16_len(as_str(&v["t"]).unwrap()), 2);
        assert!(to_number(Some(&v["s"])).is_nan());
        assert_eq!(stringify(&v), r#"{"a":null,"b":null,"s":"\ud800","t":"\u{10FFFF}"}"#.replace("\\u{10FFFF}", "\u{10FFFF}"));
        // strings from elsewhere keep a literal U+10FFFF
        let ipc = from_ipc(json!({"\u{10FFFF}k": "x\u{10FFFF}\u{10F000}"}));
        assert_eq!(stringify(&ipc), "{\"\u{10FFFF}k\":\"x\u{10FFFF}\u{10F000}\"}");
        // the lossy reader for settings files: null and U+FFFD
        assert_eq!(parse(br#"[1e400,"\ud800"]"#), Some(json!([null, "\u{FFFD}"])));
        assert_eq!(parse(b"[1,]"), None);
    }

    #[test]
    fn deep_values_stay_within_a_small_stack() {
        // a thread with the stack of a tokio worker: build, normalize, clone, print, drop
        let text = format!("{}1{}", "[{\"a\":".repeat(MAX_DEPTH / 2), "}]".repeat(MAX_DEPTH / 2));
        std::thread::Builder::new()
            .stack_size(2 * 1024 * 1024)
            .spawn(move || {
                let v = parse_exact(text.as_bytes()).unwrap();
                let copy = normalize(v.clone());
                assert_eq!(stringify(&copy).len(), text.len());
                assert!(stringify_pretty(&from_ipc(copy)).len() > text.len());
                assert_eq!(parse(text.as_bytes()).map(|p| p == v), Some(true));
            })
            .unwrap()
            .join()
            .unwrap();
    }

    #[test]
    fn inspect_like_node() {
        assert_eq!(inspect_string("it's\0\n\t\u{7f}\u{1}x"), "\"it's\\x00\\n\\t\\x7F\\x01x\"");
        assert_eq!(inspect_string("a\0b"), "'a\\x00b'");
    }
}
