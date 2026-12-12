//! Cerrar un proceso del usuario con confirmación (port de desktop/process-actions.js):
//! identidad leída de /proc dos veces (antes y después de confirmar), solo procesos propios,
//! SIGTERM y nunca a otro proceso que haya reutilizado el PID.

use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;

use serde_json::{json, Value};

#[derive(Clone, Debug, PartialEq)]
pub struct Identity {
    pub pid: i32,
    pub name: String,
    pub uids: [u32; 4],
    pub starttime: String,
    pub exe: String,
}

pub fn result(code: &str, ok: bool) -> Value {
    json!({"ok": ok, "reason_code": code})
}

/// PID válido: entero > 1, como número o cadena decimal sin ceros a la izquierda.
pub fn process_pid(v: &Value) -> Option<i32> {
    let n = match v {
        Value::String(s) => {
            let b = s.as_bytes();
            if b.is_empty() || b[0] == b'0' || !b.iter().all(u8::is_ascii_digit) {
                return None;
            }
            s.parse::<f64>().ok()?
        }
        Value::Number(n) => n.as_f64()?,
        _ => return None,
    };
    (n.fract() == 0.0 && n > 1.0 && n <= i32::MAX as f64).then_some(n as i32)
}

fn clean_name(s: &str) -> String {
    let bad = |c: char| {
        let u = c as u32;
        u <= 0x1f || (0x7f..=0x9f).contains(&u) || (0x202a..=0x202e).contains(&u) || (0x2066..=0x2069).contains(&u)
    };
    s.chars().filter(|c| !bad(*c)).collect::<String>().trim().chars().take(256).collect()
}

fn read_stat(base: &Path, pid: i32) -> Option<(String, String)> {
    let text = std::fs::read_to_string(base.join("stat")).ok()?;
    let end = text.rfind(')')?;
    if !text.starts_with(&format!("{pid} (")) {
        return None;
    }
    let fields: Vec<&str> = text.get(end + 2..)?.split_whitespace().collect();
    let state = fields.first()?;
    if state.len() != 1 || !state.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let st = fields.get(19)?;
    if st.is_empty() || !st.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let open = text.find('(')?;
    Some((text[open + 1..end].to_string(), st.to_string()))
}

pub fn read_identity(pid: i32, proc_root: &Path) -> Option<Identity> {
    let base = proc_root.join(pid.to_string());
    let (name1, start1) = read_stat(&base, pid)?;
    let status = std::fs::read_to_string(base.join("status")).ok()?;
    let line = status.lines().find(|l| l.starts_with("Uid:"))?;
    let uids: Vec<u32> = line[4..].split_whitespace().map(|x| x.parse().ok()).collect::<Option<Vec<_>>>()?;
    if uids.len() != 4 {
        return None;
    }
    let exe = std::fs::read_link(base.join("exe")).ok()?.to_string_lossy().into_owned();
    let (name2, start2) = read_stat(&base, pid)?;
    if name1 != name2 || start1 != start2 || !exe.starts_with('/') {
        return None;
    }
    let name = clean_name(&name1);
    if name.is_empty() {
        return None;
    }
    Some(Identity { pid, name, uids: [uids[0], uids[1], uids[2], uids[3]], starttime: start1, exe })
}

/// Textos del diálogo (mismo catálogo que renderer/process-action-view.js).
pub fn confirm_text(lang: &str, name: &str, pid: i32) -> (String, String, String) {
    let code = lang.to_lowercase();
    let code = code.split(['-', '_']).next().unwrap_or("en");
    let (msg, ok, cancel) = match code {
        "es" => ("¿Cerrar el proceso \"{name}\" (PID {pid})?\n\nSe le pedirá terminar de forma ordenada (SIGTERM). Si es una app, perderás lo que no hayas guardado en ella.", "Aceptar", "Cancelar"),
        "fr" => ("Fermer le processus « {name} » (PID {pid}) ?\n\nIl recevra une demande d'arrêt propre (SIGTERM). Si c'est une appli, vous perdrez tout ce qui n'y est pas enregistré.", "OK", "Annuler"),
        "it" => ("Chiudere il processo \"{name}\" (PID {pid})?\n\nGli verrà chiesto di terminare in modo ordinato (SIGTERM). Se è un'app, perderai ciò che non hai salvato.", "OK", "Annulla"),
        "pt" => ("Fechar o processo \"{name}\" (PID {pid})?\n\nSerá pedido para terminar de forma ordenada (SIGTERM). Se for uma app, perderás o que não tiveres guardado nela.", "OK", "Cancelar"),
        "zh" => ("关闭进程“{name}”（PID {pid}）？\n\n将请求其正常终止（SIGTERM）。如果是应用程序，您将丢失其中未保存的内容。", "确定", "取消"),
        "ja" => ("プロセス「{name}」（PID {pid}）を終了しますか？\n\n正常終了（SIGTERM）が要求されます。アプリの場合、保存していない内容が失われます。", "OK", "キャンセル"),
        "ko" => ("프로세스 \"{name}\"(PID {pid})을(를) 종료하시겠습니까?\n\n정상 종료(SIGTERM)를 요청합니다. 앱인 경우 저장하지 않은 내용을 잃게 됩니다.", "확인", "취소"),
        _ => ("Close the process \"{name}\" (PID {pid})?\n\nIt will be asked to terminate gracefully (SIGTERM). If it is an app, you will lose anything unsaved in it.", "OK", "Cancel"),
    };
    (msg.replace("{name}", name).replace("{pid}", &pid.to_string()), ok.into(), cancel.into())
}

pub struct Killer {
    pending: Mutex<HashSet<i32>>,
}

impl Default for Killer {
    fn default() -> Self {
        Killer { pending: Mutex::new(HashSet::new()) }
    }
}

impl Killer {
    /// `confirm` muestra el diálogo y devuelve si el usuario aceptó.
    pub async fn terminate<F, Fut>(&self, value: &Value, uid: u32, proc_root: &Path, confirm: F) -> Value
    where
        F: FnOnce(Identity) -> Fut,
        Fut: std::future::Future<Output = Option<bool>>,
    {
        let Some(pid) = process_pid(value) else { return result("invalid_pid", false) };
        if !self.pending.lock().unwrap().insert(pid) {
            return result("action_in_progress", false);
        }
        let out = async {
            let Some(first) = read_identity(pid, proc_root) else { return result("process_unavailable", false) };
            if !first.uids.iter().all(|u| *u == uid) {
                return result("not_owner", false);
            }
            match confirm(first.clone()).await {
                None => return result("confirmation_failed", false),
                Some(false) => return result("cancelled", false),
                Some(true) => {}
            }
            let Some(cur) = read_identity(pid, proc_root) else { return result("process_unavailable", false) };
            if !cur.uids.iter().all(|u| *u == uid) {
                return result("not_owner", false);
            }
            if cur.starttime != first.starttime || cur.exe != first.exe || cur.name != first.name {
                return result("process_changed", false);
            }
            // SAFETY: kill(2) sobre un pid verificado; no toca memoria.
            if unsafe { libc::kill(pid, libc::SIGTERM) } == 0 {
                return result("signal_sent", true);
            }
            match std::io::Error::last_os_error().raw_os_error() {
                Some(libc::EPERM) => result("permission_denied", false),
                Some(libc::ESRCH) => result("process_unavailable", false),
                _ => result("signal_failed", false),
            }
        }
        .await;
        self.pending.lock().unwrap().remove(&pid);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pid_rules() {
        assert_eq!(process_pid(&json!(1234)), Some(1234));
        assert_eq!(process_pid(&json!("1234")), Some(1234));
        for bad in [json!(1), json!(0), json!(-5), json!(1.5), json!("01"), json!("12a"), json!(""), json!(null), json!(true)] {
            assert_eq!(process_pid(&bad), None, "{bad}");
        }
    }

    #[test]
    fn identity_of_self_and_fake_proc() {
        let me = read_identity(std::process::id() as i32, Path::new("/proc")).expect("propio proceso");
        assert_eq!(me.uids[0], unsafe { libc::getuid() });
        let root = std::env::temp_dir().join(format!("rogproc-{}", std::process::id()));
        let base = root.join("4242");
        std::fs::create_dir_all(&base).unwrap();
        let stat = format!("4242 (we ird) name\u{202e}) S {}", (2..=21).map(|i| i.to_string()).collect::<Vec<_>>().join(" "));
        std::fs::write(base.join("stat"), stat).unwrap();
        std::fs::write(base.join("status"), "Name:\tx\nUid:\t1000\t1000\t1000\t1000\n").unwrap();
        std::os::unix::fs::symlink("/usr/bin/true", base.join("exe")).unwrap();
        let id = read_identity(4242, &root).unwrap();
        assert_eq!(id.name, "we ird) name");
        assert_eq!(id.starttime, "20");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test]
    async fn refuses_foreign_and_cancelled() {
        let k = Killer::default();
        let pid = json!(std::process::id());
        let uid = unsafe { libc::getuid() };
        let r = k.terminate(&pid, uid.wrapping_add(1), Path::new("/proc"), |_| async { Some(true) }).await;
        assert_eq!(r["reason_code"], "not_owner");
        let r = k.terminate(&pid, uid, Path::new("/proc"), |_| async { Some(false) }).await;
        assert_eq!(r["reason_code"], "cancelled");
        let r = k.terminate(&json!(1), uid, Path::new("/proc"), |_| async { Some(true) }).await;
        assert_eq!(r["reason_code"], "invalid_pid");
    }

    #[test]
    fn dialog_text() {
        let (m, ok, _) = confirm_text("es_CO.UTF-8", "firefox", 99);
        assert!(m.contains("\"firefox\" (PID 99)"));
        assert_eq!(ok, "Aceptar");
        assert!(confirm_text("xx", "a", 2).0.starts_with("Close"));
    }
}
