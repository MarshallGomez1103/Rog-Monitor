//! The few OS calls the shell needs, on Unix (libc) and on Windows (the unsigned Windows
//! build). Signals keep their Unix numbers so the callers stay the same; on Windows SIGTERM and
//! SIGKILL end the process with `taskkill`, SIGSTOP/SIGCONT do nothing (no pause in the tray)
//! and signal 0 only asks whether the pid is alive.

#[cfg(unix)]
pub use libc::{SIGCONT, SIGSTOP, SIGTERM};
#[cfg(windows)]
pub const SIGTERM: i32 = 15;
#[cfg(windows)]
pub const SIGKILL: i32 = 9;
#[cfg(windows)]
pub const SIGSTOP: i32 = 19;
#[cfg(windows)]
pub const SIGCONT: i32 = 18;

/// kill(2): 0 on success, otherwise the errno (EPERM, ESRCH...).
#[cfg(unix)]
pub fn kill(pid: i32, sig: i32) -> i32 {
    // SAFETY: plain kill(2); does not touch memory.
    if unsafe { libc::kill(pid, sig) } == 0 {
        0
    } else {
        std::io::Error::last_os_error().raw_os_error().unwrap_or(libc::EPERM)
    }
}

/// Windows: SIGTERM/SIGKILL -> `taskkill /PID n [/T] /F`; 0 -> is it alive; others: no-op.
#[cfg(windows)]
pub fn kill(pid: i32, sig: i32) -> i32 {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const ESRCH: i32 = 3;
    const EPERM: i32 = 1;
    if pid <= 0 {
        return ESRCH;
    }
    let run = |args: &[&str]| std::process::Command::new("taskkill").args(args).creation_flags(CREATE_NO_WINDOW).output();
    match sig {
        SIGTERM | SIGKILL => match run(&["/PID", &pid.to_string(), "/T", "/F"]) {
            Ok(o) if o.status.success() => 0,
            Ok(o) => {
                let text = String::from_utf8_lossy(&o.stdout).to_lowercase() + &String::from_utf8_lossy(&o.stderr).to_lowercase();
                if text.contains("not found") || text.contains("no se encontr") {
                    ESRCH
                } else {
                    EPERM
                }
            }
            Err(_) => EPERM,
        },
        0 => {
            let out =
                std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]).creation_flags(CREATE_NO_WINDOW).output();
            match out {
                Ok(o) if String::from_utf8_lossy(&o.stdout).contains(&format!("\"{pid}\"")) => 0,
                _ => ESRCH,
            }
        }
        _ => 0,
    }
}

/// Windows: child processes (Python, git) start without a console window of their own.
pub fn no_window(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    #[cfg(unix)]
    let _ = cmd;
}

/// The program that opens a web address in the default browser.
pub const URL_OPENER: &str = if cfg!(windows) { "explorer" } else { "xdg-open" };

/// Real uid of this process; on Windows a value that is never root (no uid there).
#[cfg(unix)]
pub fn uid() -> u32 {
    // SAFETY: getuid never fails.
    unsafe { libc::getuid() }
}
#[cfg(windows)]
pub fn uid() -> u32 {
    u32::MAX
}

#[cfg(test)]
mod tests {
    #[test]
    fn signal_zero_on_ourselves_is_alive() {
        assert_eq!(super::kill(std::process::id() as i32, 0), 0);
    }
}
