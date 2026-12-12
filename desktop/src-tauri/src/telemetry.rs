//! Parser NDJSON incremental y decodificador de telemetría schema 2 (port de
//! desktop/backend-bridge.js `parseNdjson` y desktop/telemetry-protocol.js).
//! Ver docs/telemetry-protocol.md: los deltas se aplican sobre el último snapshot y cualquier
//! pérdida o línea rota invalida la secuencia hasta el siguiente snapshot periódico.

use serde_json::{Map, Value};

pub const DEFAULT_MAX_BUFFER: usize = 1024 * 1024;
const MAX_SERIES: usize = 128;
const MAX_POINTS: usize = 86_400;

/// Una línea del stream: Some(objeto) válido o None (línea rota/no objeto/desbordada).
pub type Frame = Option<Map<String, Value>>;

#[derive(Default)]
pub struct NdjsonParser {
    buffer: Vec<u8>,
    discarding: bool,
    pub max_buffer: usize,
}

pub struct Parsed {
    pub frames: Vec<Frame>,
    pub bad: Vec<String>,
    pub overflow: bool,
}

impl NdjsonParser {
    pub fn new(max_buffer: usize) -> Self {
        NdjsonParser { buffer: Vec::new(), discarding: false, max_buffer }
    }

    /// Alimenta bytes crudos (un carácter UTF-8 puede partirse entre trozos: se trabaja en bytes
    /// y solo se decodifica cada línea completa).
    pub fn feed(&mut self, mut data: &[u8]) -> Parsed {
        let mut out = Parsed { frames: Vec::new(), bad: Vec::new(), overflow: false };
        if self.discarding {
            match data.iter().position(|&b| b == b'\n') {
                None => return out,
                Some(nl) => {
                    data = &data[nl + 1..];
                    self.discarding = false;
                }
            }
        }
        self.buffer.extend_from_slice(data);
        let mut start = 0;
        while let Some(rel) = self.buffer[start..].iter().position(|&b| b == b'\n') {
            let raw = &self.buffer[start..start + rel];
            start += rel + 1;
            let line = String::from_utf8_lossy(raw);
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            if raw.len() > self.max_buffer {
                out.overflow = true;
                out.frames.push(None);
                continue;
            }
            match serde_json::from_str::<Value>(line) {
                Ok(Value::Object(m)) => out.frames.push(Some(m)),
                Ok(_) => {
                    out.bad.push("no es un objeto JSON".into());
                    out.frames.push(None);
                }
                Err(e) => {
                    out.bad.push(e.to_string());
                    out.frames.push(None);
                }
            }
        }
        self.buffer.drain(..start);
        if self.buffer.len() > self.max_buffer {
            out.overflow = true;
            self.buffer.clear();
            self.discarding = true;
            out.frames.push(None);
        }
        out
    }
}

fn series_id_ok(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && b[0].is_ascii_lowercase()
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'_')
        && id != "constructor"
        && id != "prototype"
}

fn points_ok(v: &Value) -> bool {
    match v.as_array() {
        Some(a) => a.len() <= MAX_POINTS && a.iter().all(|x| x.is_null() || x.as_f64().is_some_and(f64::is_finite)),
        None => false,
    }
}

fn series_ok(s: &Value) -> bool {
    match s.as_object() {
        Some(o) => o.len() <= MAX_SERIES && o.iter().all(|(k, v)| series_id_ok(k) && points_ok(v)),
        None => false,
    }
}

fn data_ok(d: &Value) -> bool {
    let Some(o) = d.as_object() else { return false };
    if o.get("schema").and_then(Value::as_i64) != Some(1) {
        return false;
    }
    match o.get("ts") {
        None => true,
        Some(t) => t.as_f64().is_some_and(|x| x.is_finite() && x >= 0.0),
    }
}

#[derive(Default)]
pub struct TelemetryDecoder {
    current: Option<Map<String, Value>>,
    stream: Option<String>,
    seq: i64,
    synced: bool,
}

pub enum Accept {
    /// Snapshot schema 1 completo, listo para la UI.
    Stats(Map<String, Value>),
    /// Mensaje conocido pero inválido (la secuencia queda invalidada).
    Invalid,
    /// Versión/tipo desconocido: se ignora.
    Ignored,
}

impl TelemetryDecoder {
    pub fn new() -> Self {
        TelemetryDecoder { seq: -1, ..Default::default() }
    }

    pub fn invalidate(&mut self) {
        self.synced = false;
    }

    fn fail(&mut self) -> Accept {
        self.invalidate();
        Accept::Invalid
    }

    pub fn accept(&mut self, m: Map<String, Value>) -> Accept {
        match m.get("schema") {
            None => return self.legacy(m),
            Some(v) if v.as_i64() == Some(1) => return self.legacy(m),
            Some(v) if v.as_i64() == Some(2) => {}
            _ => return Accept::Ignored,
        }
        let kind = m.get("type").and_then(Value::as_str).unwrap_or("");
        if kind != "snapshot" && kind != "delta" {
            return Accept::Ignored;
        }
        let stream = match m.get("stream").and_then(Value::as_str) {
            Some(s) if !s.is_empty() && s.len() <= 128 => s.to_string(),
            _ => return self.fail(),
        };
        let seq = match m.get("seq").and_then(Value::as_i64) {
            Some(s) if (0..(1_i64 << 53)).contains(&s) => s,
            _ => return self.fail(),
        };
        let data = match m.get("data") {
            Some(d) if data_ok(d) => d.clone(),
            _ => return self.fail(),
        };
        if kind == "snapshot" {
            let same_old = self.stream.as_deref() == Some(stream.as_str()) && seq <= self.seq;
            if !data.get("series").is_some_and(series_ok) || same_old {
                return self.fail();
            }
            self.current = data.as_object().cloned();
        } else {
            let ops = m.get("series").and_then(Value::as_object);
            let ok_head = self.synced
                && self.stream.as_deref() == Some(stream.as_str())
                && seq == self.seq + 1
                && data.get("series").is_none()
                && ops.is_some_and(|o| o.len() <= MAX_SERIES);
            if !ok_head {
                return self.fail();
            }
            let Some(cur) = self.current.as_ref() else { return self.fail() };
            let mut series = cur.get("series").and_then(Value::as_object).cloned().unwrap_or_default();
            for (id, op) in ops.unwrap() {
                let Some(op) = op.as_object() else { return self.fail() };
                if !series_id_ok(id) {
                    return self.fail();
                }
                let mut keys: Vec<&str> = op.keys().map(String::as_str).collect();
                keys.sort_unstable();
                match keys.as_slice() {
                    ["remove"] if op["remove"] == Value::Bool(true) => {
                        series.remove(id);
                    }
                    ["replace"] if points_ok(&op["replace"]) => {
                        series.insert(id.clone(), op["replace"].clone());
                    }
                    ["append", "drop"] => {
                        let drop = op["drop"].as_i64();
                        let existing = series.get(id).and_then(Value::as_array);
                        match (drop, existing) {
                            (Some(d), Some(arr)) if d >= 0 && points_ok(&op["append"]) && (d as usize) <= arr.len() => {
                                let mut next: Vec<Value> = arr[d as usize..].to_vec();
                                next.extend(op["append"].as_array().unwrap().iter().cloned());
                                series.insert(id.clone(), Value::Array(next));
                            }
                            _ => return self.fail(),
                        }
                    }
                    _ => return self.fail(),
                }
            }
            let series = Value::Object(series);
            if !series_ok(&series) {
                return self.fail();
            }
            let mut next = data.as_object().cloned().unwrap_or_default();
            next.insert("series".into(), series);
            self.current = Some(next);
        }
        self.stream = Some(stream);
        self.seq = seq;
        self.synced = true;
        Accept::Stats(self.current.clone().unwrap_or_default())
    }

    fn legacy(&mut self, m: Map<String, Value>) -> Accept {
        self.current = None;
        self.stream = None;
        self.seq = -1;
        self.synced = false;
        Accept::Stats(m)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn parser_splits_lines_and_utf8_across_chunks() {
        let mut p = NdjsonParser::new(DEFAULT_MAX_BUFFER);
        let line = "{\"t\":\"°C\"}\n".as_bytes();
        let r1 = p.feed(&line[..8]);
        assert!(r1.frames.is_empty());
        let r2 = p.feed(&line[8..]);
        assert_eq!(r2.frames.len(), 1);
        assert_eq!(r2.frames[0].as_ref().unwrap()["t"], "°C");
        let r3 = p.feed(b"[1]\nnot json\n\n{}\n");
        assert_eq!(r3.frames.len(), 3);
        assert!(r3.frames[0].is_none() && r3.frames[1].is_none() && r3.frames[2].is_some());
        assert_eq!(r3.bad.len(), 2);
    }

    #[test]
    fn parser_discards_giant_lines() {
        let mut p = NdjsonParser::new(10);
        let r = p.feed(b"{\"a\":\"xxxxxxxxxxxxxxxx");
        assert!(r.overflow);
        let r = p.feed(b"tail\"}\n{\"b\":1}\n");
        assert_eq!(r.frames.len(), 1);
        assert_eq!(r.frames[0].as_ref().unwrap()["b"], 1);
    }

    #[test]
    fn decoder_applies_deltas_and_rejects_gaps() {
        let mut d = TelemetryDecoder::new();
        let snap = json!({"schema":2,"type":"snapshot","stream":"s","seq":0,
            "data":{"schema":1,"cpu":{"usage":1},"series":{"cpu_temp":[1,2,3]}}});
        let Accept::Stats(s) = d.accept(obj(snap)) else { panic!() };
        assert_eq!(s["series"]["cpu_temp"], json!([1, 2, 3]));
        let delta = json!({"schema":2,"type":"delta","stream":"s","seq":1,
            "data":{"schema":1,"cpu":{"usage":2}},"series":{"cpu_temp":{"drop":1,"append":[4]},"gpu_temp":{"replace":[null]}}});
        let Accept::Stats(s) = d.accept(obj(delta)) else { panic!() };
        assert_eq!(s["series"]["cpu_temp"], json!([2, 3, 4]));
        assert_eq!(s["series"]["gpu_temp"], json!([null]));
        assert_eq!(s["cpu"]["usage"], 2);
        // seq saltado -> inválido y sin publicar hasta el siguiente snapshot
        let gap = json!({"schema":2,"type":"delta","stream":"s","seq":3,
            "data":{"schema":1},"series":{}});
        assert!(matches!(d.accept(obj(gap)), Accept::Invalid));
        let next = json!({"schema":2,"type":"delta","stream":"s","seq":4,"data":{"schema":1},"series":{}});
        assert!(matches!(d.accept(obj(next)), Accept::Invalid));
        // tipo desconocido se ignora; schema 1 pasa tal cual
        assert!(matches!(d.accept(obj(json!({"schema":3}))), Accept::Ignored));
        assert!(matches!(d.accept(obj(json!({"schema":1,"x":1}))), Accept::Stats(_)));
    }

    #[test]
    fn decoder_rejects_bad_series_ids_and_points() {
        let mut d = TelemetryDecoder::new();
        let snap = json!({"schema":2,"type":"snapshot","stream":"s","seq":0,
            "data":{"schema":1,"series":{"Bad":[1]}}});
        assert!(matches!(d.accept(obj(snap)), Accept::Invalid));
        let snap = json!({"schema":2,"type":"snapshot","stream":"s","seq":0,
            "data":{"schema":1,"series":{"ok":["x"]}}});
        assert!(matches!(d.accept(obj(snap)), Accept::Invalid));
    }
}
