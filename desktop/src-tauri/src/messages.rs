//! Texts the shell sends to the window (errors, dialog titles, hints), in the
//! language the window uses. Same table as desktop/main-messages.js.

use serde_json::Value;
use std::sync::OnceLock;

const LANGS: [&str; 8] = ["es", "en", "fr", "it", "pt", "zh", "ja", "ko"];

fn table() -> &'static Value {
    static T: OnceLock<Value> = OnceLock::new();
    T.get_or_init(|| serde_json::from_str(include_str!("../../main-messages.json")).unwrap_or(Value::Null))
}

pub fn norm_lang(raw: &str) -> &'static str {
    let low = raw.to_lowercase();
    let code = low.split(['-', '_', '.']).next().unwrap_or("");
    LANGS.iter().copied().find(|l| *l == code).unwrap_or("en")
}

/// config.json "lang", else LC_ALL / LC_MESSAGES / LANG (same rule as configLang in JS).
pub fn config_lang(get: impl Fn(&str) -> Option<String>) -> &'static str {
    let base = get("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| get("HOME").map(|h| std::path::Path::new(&h).join(".config")));
    if let Some(base) = base {
        if let Ok(text) = std::fs::read_to_string(base.join("rog-monitor").join("config.json")) {
            if let Ok(cfg) = serde_json::from_str::<Value>(&text) {
                if let Some(l) = cfg.get("lang").and_then(Value::as_str) {
                    if !l.is_empty() && l != "auto" {
                        return norm_lang(l);
                    }
                }
            }
        }
    }
    for k in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Some(v) = get(k).filter(|v| !v.is_empty()) {
            return norm_lang(&v);
        }
    }
    "en"
}

pub fn msg_in(lang: &str, key: &str, params: &[(&str, &str)]) -> String {
    let row = &table()[key];
    let Some(text) = row.get(norm_lang(lang)).or_else(|| row.get("en")).and_then(Value::as_str) else {
        return key.to_string();
    };
    let mut out = text.to_string();
    for (name, value) in params {
        out = out.replace(&format!("{{{name}}}"), value);
    }
    out
}

/// Message in the window's language.
pub fn msg(key: &str, params: &[(&str, &str)]) -> String {
    msg_in(config_lang(|k| std::env::var(k).ok()), key, params)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_key_has_eight_languages() {
        let t = table().as_object().expect("table");
        assert!(!t.is_empty());
        for (k, row) in t {
            for l in LANGS {
                assert!(row.get(l).and_then(Value::as_str).is_some_and(|s| !s.is_empty()), "{k}/{l}");
            }
        }
    }

    #[test]
    fn params_and_fallbacks() {
        assert_eq!(msg_in("es-CO", "json_invalid", &[("err", "x")]), "JSON inválido: x");
        assert_eq!(msg_in("de", "json_invalid", &[("err", "x")]), "Invalid JSON: x");
        assert_eq!(msg_in("en", "no_such_key", &[]), "no_such_key");
    }

    #[test]
    fn lang_from_env_when_no_config() {
        let env = |k: &str| match k {
            "HOME" => Some("/nonexistent-rog-test".to_string()),
            "LANG" => Some("fr_FR.UTF-8".to_string()),
            _ => None,
        };
        assert_eq!(config_lang(env), "fr");
    }
}
