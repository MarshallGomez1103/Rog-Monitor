//! ROG Monitor — Tauri shell. Replaces desktop/main.js (Electron) with the same renderer and
//! the same IPC channels; the Python backend does not change.
// The Windows build leaves out the Linux-only fan, helper and root paths, so some shared
// helpers have no caller there.
#![cfg_attr(windows, allow(dead_code, unused_imports))]

mod app;
mod backend;
mod commands;
mod ctx;
mod disk_scan;
mod disk_usage;
mod external_rgb;
#[cfg(unix)]
mod fans;
#[cfg(windows)]
#[path = "fans_windows.rs"]
mod fans;
mod fleet;
mod helperd;
mod js;
mod messages;
mod music;
mod music_beat;
mod music_zones;
mod order;
mod overlay;
mod platform;
mod privb;
mod procs;
mod smart;
mod telemetry;
mod update_plan;
mod util;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::Value;
use tauri::{Emitter, Manager, WindowEvent};

use app::{AppState, MAIN, OVERLAY};
use backend::{Bridge, Event};

/// Single renderer channel: window.rog.* → rog_call(channel, args).
#[tauri::command]
async fn rog_call(app: tauri::AppHandle, window: tauri::Window, channel: String, args: Option<Vec<Value>>) -> Result<tauri::ipc::Response, String> {
    commands::call(app, window.label().to_string(), channel, args.unwrap_or_default()).await
}

/// Reads the overlay preference in X11 mode before GTK is created (GDK_BACKEND only applies at start-up).
fn early_env() -> bool {
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default();
    let cfg = util::read_json_object(&home.join(".config/rog-monitor/config.json"));
    let wayland =
        std::env::var("XDG_SESSION_TYPE").map(|t| t.eq_ignore_ascii_case("wayland")).unwrap_or(false) || std::env::var_os("WAYLAND_DISPLAY").is_some();
    let mut forced = false;
    if cfg.get("overlay_xwayland") == Some(&Value::Bool(true)) && wayland && std::env::var_os("DISPLAY").is_some() && std::env::var_os("GDK_BACKEND").is_none()
    {
        std::env::set_var("GDK_BACKEND", "x11");
        forced = true;
    }
    // WebKitGTK DMA-BUF renderer: with the proprietary NVIDIA driver it leaves the window blank
    // in several versions, and without a GPU (no /dev/dri/renderD*) it falls back to software GL: measured in
    // Xvfb, ~480 MB and ~40 % extra CPU. It is only disabled if the user has not already set it.
    let no_render_node = std::fs::read_dir("/dev/dri").map(|d| !d.flatten().any(|e| e.file_name().to_string_lossy().starts_with("renderD"))).unwrap_or(true);
    if (std::path::Path::new("/proc/driver/nvidia").exists() || no_render_node) && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    forced
}

fn main() {
    let x11_forced = early_env();
    let start = app::start_mode(&std::env::args().collect::<Vec<_>>());

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A second start by the login entry must not pop the window up.
            if app::start_mode(&args) == app::Start::Window {
                app::show_main(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler({
            let generated: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![rog_call];
            move |invoke: tauri::ipc::Invoke| {
                // A fan call takes its turn ticket here: this handler runs on the main thread in
                // the order the messages arrive, like ipcMain in Electron (see order.rs).
                let fan = match invoke.message.payload() {
                    tauri::ipc::InvokeBody::Json(p) => commands::fan_request(invoke.message.command(), p),
                    tauri::ipc::InvokeBody::Raw(_) => None,
                };
                let Some((channel, args)) = fan else { return generated(invoke) };
                let ticket = commands::FAN_ORDER.ticket();
                let app = invoke.message.webview().app_handle().clone();
                let sender = invoke.message.webview().window().label().to_string();
                invoke.resolver.respond_async(async move {
                    commands::call_ticketed(app, sender, channel, args, Some(ticket)).await.map_err(tauri::ipc::InvokeError::from)
                });
                true
            }
        })
        .setup(move |tapp| {
            let handle = tapp.handle().clone();
            let ctx = Arc::new(ctx::Ctx::new(tapp.path().resource_dir().ok()));
            let _ = std::fs::create_dir_all(&ctx.config_dir);
            let saved = util::read_json_object(&ctx.config_json()).get("overlay").cloned().unwrap_or(Value::Null);
            let overlay_cfg = overlay::normalize_cfg(&saved, &overlay::OverlayCfg::default());
            tapp.manage(AppState {
                ctx: ctx.clone(),
                bridge: Mutex::new(None),
                overlay_cfg: Mutex::new(overlay_cfg),
                overlay_fit: Mutex::new(None),
                close_prompt_open: AtomicBool::new(false),
                quitting: AtomicBool::new(false),
                music: Arc::new(music::Music::default()),
                disk_scan: Arc::new(disk_usage::DiskScan::default()),
                fleet: Arc::new(fleet::FleetStream::default()),
                killer: procs::Killer::default(),
                x11_forced,
            });

            let h = handle.clone();
            let c = ctx.clone();
            let sink: backend::Sink = Arc::new(move |ev| match ev {
                Event::Stats(stats) => {
                    let v = Value::Object(stats);
                    if h.get_webview_window(OVERLAY).is_some() {
                        let _ = h.emit_to(OVERLAY, "stats", v.clone());
                    }
                    let _ = h.emit_to(MAIN, "stats", v);
                }
                Event::Down(code) => {
                    let _ = h.emit_to(MAIN, "backend-down", code);
                }
                Event::Reconnecting => {
                    let _ = h.emit_to(MAIN, "backend-reconnecting", ());
                }
                Event::Error(kind, payload) => util::append_error_log(&c, kind, payload),
            });
            let hw = handle.clone();
            let has_window: backend::Probe = Arc::new(move || hw.get_webview_window(MAIN).is_some());
            let ho = handle.clone();
            let overlay_needed: backend::Probe = Arc::new(move || ho.get_webview_window(OVERLAY).is_some());
            let args = util::sv(&["-m", "rog_monitor", "--json-stream", "--interval", "1", "--telemetry-schema", "2"]);
            let bridge = Bridge::new(ctx.python.clone(), args, ctx.py_env.clone(), sink, has_window, overlay_needed);
            *app::state(&handle).bridge.lock().unwrap() = Some(bridge.clone());

            app::create_main_window(&handle, start)?;
            app::create_tray(&handle)?;
            let overlay_on = app::state(&handle).overlay_cfg.lock().unwrap().enabled;
            if overlay_on {
                app::apply_overlay(&handle);
            }
            bridge.start();
            // A window that starts hidden may get no window event: pause the backend now that it runs.
            bridge.update_power();
            bridge.start_watchdog();
            tauri::async_runtime::spawn(commands::aura_startup_with_retry(ctx));
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != MAIN {
                return;
            }
            let app = window.app_handle();
            match event {
                WindowEvent::CloseRequested { api, .. } => app::on_close_requested(app, api),
                WindowEvent::Focused(true) => app::state(app).set_main_visible(true),
                WindowEvent::Resized(_) => {
                    let minimized = window.is_minimized().unwrap_or(false);
                    app::state(app).set_main_visible(!minimized && window.is_visible().unwrap_or(true));
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("no pude iniciar ROG Monitor")
        .run(|app, event| match event {
            // Closing the overlay (or hiding the main window) does not end the app: only an explicit quit does.
            tauri::RunEvent::ExitRequested { api, code, .. } => {
                if code.is_none() && !app::state(app).quitting.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }
            tauri::RunEvent::Exit => {
                let st = app::state(app);
                if let Some(b) = st.bridge() {
                    b.stop();
                }
                st.music.kill_now();
                st.disk_scan.kill_now();
            }
            _ => {}
        });
}
