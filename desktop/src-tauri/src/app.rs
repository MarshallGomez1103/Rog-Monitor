//! Shared state and windows: main window, transparent click-through overlay,
//! tray, close behaviour (quit / minimize / tray / ask) and native dialogs.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::backend::Bridge;
use crate::ctx::Ctx;
use crate::music::Music;
use crate::overlay::{self, Display, OverlayCfg};
use crate::procs::Killer;
use crate::util::{read_json_object, run_app, sv, write_json_pretty};

pub const MAIN: &str = "main";
pub const OVERLAY: &str = "overlay";
// Who to ask whether something on the desktop shows tray icons (Linux).
const TRAY_HOST: [&str; 3] = ["org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", "org.kde.StatusNotifierWatcher"];

pub struct AppState {
    pub ctx: Arc<Ctx>,
    pub bridge: Mutex<Option<Arc<Bridge>>>,
    pub overlay_cfg: Mutex<OverlayCfg>,
    pub overlay_fit: Mutex<Option<Value>>,
    pub close_prompt_open: AtomicBool,
    pub quitting: AtomicBool,
    pub music: Arc<Music>,
    pub disk_scan: Arc<crate::disk_usage::DiskScan>,
    pub fleet: Arc<crate::fleet::FleetStream>,
    pub killer: Killer,
    pub x11_forced: bool,
}

fn normalize_close_action(raw: Option<&str>) -> &'static str {
    match raw {
        Some("minimize") => "minimize",
        Some("tray") => "tray",
        Some("ask") => "ask",
        _ => "quit",
    }
}

fn display_id(x: i32, y: i32) -> f64 {
    f64::from(x) * 100_000.0 + f64::from(y)
}

impl AppState {
    pub fn bridge(&self) -> Option<Arc<Bridge>> {
        self.bridge.lock().unwrap().clone()
    }
    pub fn restart_backend(&self) {
        if let Some(b) = self.bridge() {
            b.restart();
        }
    }
    pub fn update_power(&self) {
        if let Some(b) = self.bridge() {
            b.update_power();
        }
    }
    pub fn set_main_visible(&self, v: bool) {
        if let Some(b) = self.bridge() {
            b.set_main_visible(v);
        }
    }
    pub fn read_config(&self) -> Map<String, Value> {
        read_json_object(&self.ctx.config_json())
    }
    pub fn write_config(&self, patch: Map<String, Value>) {
        let mut next = self.read_config();
        next.extend(patch);
        let _ = write_json_pretty(&self.ctx.config_json(), &Value::Object(next));
    }
    pub fn close_action(&self) -> String {
        normalize_close_action(self.read_config().get("close_action").and_then(Value::as_str)).into()
    }
    pub fn overlay_mode(&self) -> Value {
        let mut m = overlay::session_info(self.x11_forced);
        m["compat"] = json!(self.read_config().get("overlay_xwayland") == Some(&Value::Bool(true)));
        m
    }
}

pub fn state(app: &AppHandle) -> tauri::State<'_, AppState> {
    app.state::<AppState>()
}

pub fn send_to_main<S: serde::Serialize + Clone>(app: &AppHandle, channel: &str, payload: S) {
    let _ = app.emit_to(MAIN, channel, payload);
}

// ---------- main window ----------

/// How a launch wants the main window.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Start {
    Window,
    Minimized,
    Background,
}

/// Read from the command line of the login entry; `--minimized` is what older entries carry.
pub fn start_mode(args: &[String]) -> Start {
    if args.iter().any(|a| a == "--background") {
        Start::Background
    } else if args.iter().any(|a| a == "--minimized") {
        Start::Minimized
    } else {
        Start::Window
    }
}

pub fn create_main_window(app: &AppHandle, start: Start) -> tauri::Result<WebviewWindow> {
    let mut b = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Rog-Monitor")
        .inner_size(1320.0, 860.0)
        .min_inner_size(980.0, 640.0)
        .background_color(tauri::window::Color(0x0b, 0x0d, 0x10, 0xff))
        .visible(false);
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone())?;
    }
    let win = b.build()?;
    match start {
        // Tray, or minimized when the desktop shows none; never shown first.
        Start::Background => close_to_tray(app),
        Start::Minimized => {
            state(app).set_main_visible(false);
            let _ = win.show();
            let _ = win.minimize();
            state(app).update_power();
        }
        Start::Window => {
            let _ = win.show();
        }
    }
    Ok(win)
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        state(app).set_main_visible(true);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        state(app).update_power();
    }
}

pub fn hide_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.hide();
        state(app).set_main_visible(false);
    }
}

pub fn minimize_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.show();
        let _ = w.minimize();
        state(app).set_main_visible(false);
        state(app).update_power();
    }
}

/// Hides to the tray at once. With no tray host on Linux the window comes back minimized, so it never
/// disappears without a way back. Asked on every close: the host can come and go.
pub fn close_to_tray(app: &AppHandle) {
    hide_main(app);
    if !cfg!(target_os = "linux") {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let ctx = state(&app).ctx.clone();
        let mut args = sv(&["--user", "get-property"]);
        args.extend(sv(&TRAY_HOST));
        args.push("IsStatusNotifierHostRegistered".into());
        let got = run_app(&ctx, "busctl", &args, 2000).await;
        if got.ok && got.out.trim() == "b true" {
            return;
        }
        // Meanwhile the app may be leaving, or the user may have brought the window back.
        let leaving = state(&app).quitting.load(Ordering::SeqCst);
        if !leaving && app.get_webview_window(MAIN).is_some_and(|w| !w.is_visible().unwrap_or(true)) {
            minimize_main(&app);
        }
    });
}

pub fn toggle_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        if w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) {
            hide_main(app);
        } else {
            show_main(app);
        }
    }
}

/// X button: follows the preference (really quit, minimize, tray or ask).
pub fn on_close_requested(app: &AppHandle, api: &tauri::CloseRequestApi) {
    let st = state(app);
    if st.quitting.load(Ordering::SeqCst) {
        return;
    }
    api.prevent_close();
    match st.close_action().as_str() {
        "minimize" => minimize_main(app),
        "tray" => close_to_tray(app),
        "ask" => {
            if !st.close_prompt_open.swap(true, Ordering::SeqCst) {
                send_to_main(app, "close-request", ());
            }
        }
        _ => real_quit(app),
    }
}

/// REALLY quit: closes the overlay, stops the backend and the music, and exits.
pub fn real_quit(app: &AppHandle) {
    let st = state(app);
    st.quitting.store(true, Ordering::SeqCst);
    if let Some(o) = app.get_webview_window(OVERLAY) {
        let _ = o.destroy();
    }
    if let Some(b) = st.bridge() {
        b.stop();
    }
    st.music.kill_now();
    st.disk_scan.kill_now();
    st.fleet.stop();
    app.exit(0);
}

// ---------- tray ----------

pub fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let title = MenuItem::with_id(app, "title", "Rog-Monitor", false, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let toggle = MenuItem::with_id(app, "toggle", "Mostrar / Ocultar", true, None::<&str>)?;
    let ov = MenuItem::with_id(app, "overlay", "Overlay: mostrar / ocultar", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Salir / Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&title, &sep, &toggle, &ov, &quit])?;
    let mut b = TrayIconBuilder::with_id("rog-tray")
        .tooltip("Rog-Monitor")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "toggle" => toggle_main(app),
            "overlay" => toggle_overlay(app),
            "quit" => real_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                toggle_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    // with no tray available the app keeps working
    let _ = b.build(app);
    Ok(())
}

// ---------- overlay ----------

/// Monitors in DIP (like Electron's display.bounds); stable id = position.
pub fn displays(app: &AppHandle) -> (Vec<Display>, Option<f64>) {
    let to_display = |m: &tauri::Monitor| {
        let s = m.scale_factor();
        let (p, z) = (m.position(), m.size());
        let x = p.x as f64 / s;
        let y = p.y as f64 / s;
        Display { id: display_id(p.x, p.y), x, y, width: z.width as f64 / s, height: z.height as f64 / s, name: m.name().cloned().unwrap_or_default() }
    };
    let list: Vec<Display> = app.available_monitors().unwrap_or_default().iter().map(to_display).collect();
    let primary = app.primary_monitor().ok().flatten().map(|m| to_display(&m).id);
    (list, primary)
}

pub fn position_overlay(app: &AppHandle) {
    let Some(ov) = app.get_webview_window(OVERLAY) else { return };
    let st = state(app);
    let cfg = st.overlay_cfg.lock().unwrap().clone();
    let (list, primary) = displays(app);
    let Some((d, _, _)) = overlay::pick_display(&list, &cfg, primary) else { return };
    let size = overlay::fit_size(st.overlay_fit.lock().unwrap().as_ref());
    let (x, y) = overlay::overlay_position(&d, size, &cfg.corner, (cfg.offset_x, cfg.offset_y));
    let _ = ov.set_size(tauri::LogicalSize::new(size.0, size.1));
    let _ = ov.set_position(tauri::LogicalPosition::new(x, y));
}

pub fn push_overlay_config(app: &AppHandle) {
    let st = state(app);
    let cfg = st.overlay_cfg.lock().unwrap().clone();
    let limits = st.bridge().and_then(|b| b.last_temp_limits()).unwrap_or(Value::Null);
    let _ = app.emit_to(OVERLAY, "overlay-config", json!({"metrics": cfg.metrics, "scale": cfg.scale, "temp_colors": limits}));
}

fn create_overlay(app: &AppHandle) -> tauri::Result<()> {
    let size = overlay::fit_size(state(app).overlay_fit.lock().unwrap().as_ref());
    let win = WebviewWindowBuilder::new(app, OVERLAY, WebviewUrl::App("overlay.html".into()))
        .title("Rog-Monitor Overlay")
        .inner_size(size.0, size.1)
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .visible(false)
        .build()?;
    let _ = win.set_ignore_cursor_events(true); // click-through: never keeps the mouse
    position_overlay(app);
    let handle = app.clone();
    // the window loads on its own; it is shown once the DOM can receive the configuration
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        push_overlay_config(&handle);
        if let Some(w) = handle.get_webview_window(OVERLAY) {
            let _ = w.show();
            let _ = w.set_ignore_cursor_events(true);
        }
    });
    Ok(())
}

pub fn apply_overlay(app: &AppHandle) {
    let enabled = state(app).overlay_cfg.lock().unwrap().enabled;
    match (enabled, app.get_webview_window(OVERLAY)) {
        (true, None) => {
            let _ = create_overlay(app);
        }
        (true, Some(w)) => {
            position_overlay(app);
            push_overlay_config(app);
            let _ = w.show();
        }
        (false, Some(w)) => {
            let _ = w.destroy();
        }
        (false, None) => {}
    }
    state(app).update_power();
}

pub fn overlay_exists(app: &AppHandle) -> bool {
    app.get_webview_window(OVERLAY).is_some()
}

pub fn toggle_overlay(app: &AppHandle) {
    let enabled = {
        let st = state(app);
        let mut c = st.overlay_cfg.lock().unwrap();
        c.enabled = !c.enabled;
        c.enabled
    };
    apply_overlay(app);
    send_to_main(app, "overlay-state", json!({"enabled": enabled}));
}

// ---------- dialogs ----------

pub async fn confirm(app: &AppHandle, kind: MessageDialogKind, title: &str, message: &str, ok: &str, cancel: &str) -> Option<bool> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut d = app.dialog().message(message).title(title).kind(kind).buttons(MessageDialogButtons::OkCancelCustom(ok.into(), cancel.into()));
    if let Some(w) = app.get_webview_window(MAIN) {
        d = d.parent(&w);
    }
    d.show(move |r| {
        let _ = tx.send(r);
    });
    rx.await.ok()
}

pub async fn save_dialog(app: &AppHandle, title: &str, default: PathBuf, filter: (&str, &[&str])) -> Option<PathBuf> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut d = app.dialog().file().set_title(title).add_filter(filter.0, filter.1);
    if let Some(dir) = default.parent() {
        d = d.set_directory(dir);
    }
    if let Some(name) = default.file_name() {
        d = d.set_file_name(name.to_string_lossy());
    }
    if let Some(w) = app.get_webview_window(MAIN) {
        d = d.set_parent(&w);
    }
    d.save_file(move |p| {
        let _ = tx.send(p);
    });
    rx.await.ok().flatten().and_then(|p| p.into_path().ok())
}

pub async fn open_dialog(app: &AppHandle, title: &str, filter: (&str, &[&str])) -> Option<PathBuf> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut d = app.dialog().file().set_title(title).add_filter(filter.0, filter.1);
    if let Some(w) = app.get_webview_window(MAIN) {
        d = d.set_parent(&w);
    }
    d.pick_file(move |p| {
        let _ = tx.send(p);
    });
    rx.await.ok().flatten().and_then(|p| p.into_path().ok())
}

/// Choose a folder (disk usage view): starts in $HOME, no filters.
pub async fn pick_folder_dialog(app: &AppHandle, title: &str, start: PathBuf) -> Option<PathBuf> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut d = app.dialog().file().set_title(title).set_directory(start);
    if let Some(w) = app.get_webview_window(MAIN) {
        d = d.set_parent(&w);
    }
    d.pick_folder(move |p| {
        let _ = tx.send(p);
    });
    rx.await.ok().flatten().and_then(|p| p.into_path().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn close_action_normalizes_values() {
        assert_eq!(normalize_close_action(Some("quit")), "quit");
        assert_eq!(normalize_close_action(Some("tray")), "tray");
        assert_eq!(normalize_close_action(Some("ask")), "ask");
        assert_eq!(normalize_close_action(Some("minimize")), "minimize");
        assert_eq!(normalize_close_action(Some("TRAY")), "quit");
        assert_eq!(normalize_close_action(Some("")), "quit");
        assert_eq!(normalize_close_action(None), "quit");
    }

    #[test]
    fn start_mode_reads_the_login_flags() {
        assert_eq!(start_mode(&sv(&["rog-monitor"])), Start::Window);
        assert_eq!(start_mode(&sv(&["rog-monitor", "--background"])), Start::Background);
        assert_eq!(start_mode(&sv(&["rog-monitor", "--minimized"])), Start::Minimized);
        assert_eq!(start_mode(&sv(&["rog-monitor", "--background-mode"])), Start::Window);
    }

    #[test]
    fn display_id_combines_position() {
        assert_eq!(display_id(0, 0), 0.0);
        assert_eq!(display_id(1920, 0), 192_000_000.0);
        assert_eq!(display_id(1920, 1080), 192_001_080.0);
        assert_ne!(display_id(1920, 0), display_id(0, 1920));
    }
}
