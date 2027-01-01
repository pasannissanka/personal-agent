//! The commands that the pages may call: `hostd` and `open_setup` for the main window, and `setup` for the small window
//! that changes the setup (ADR-0055). What they may ask of hostd is decided in hostd/bridge.rs and hostd/setup.rs.
use std::path::PathBuf;

use serde_json::Value;
use tauri::ipc::{Channel, Invoke, JavaScriptChannelId};
use tauri::{AppHandle, Manager, State, Webview, Wry};

use crate::hostd::{Bridge, Setup};
use crate::window;

/// Call it before the first window. `log` gets codes only (C-26).
pub fn connect(app: &AppHandle, data_dir: Option<PathBuf>, log: fn(&str)) {
    app.manage(Setup::new(data_dir.clone()));
    let (bridge, work) = Bridge::new(data_dir, log);
    tauri::async_runtime::spawn(work);
    app.manage(bridge);
}

pub fn commands() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![hostd, open_setup, setup]
}

/// With `events` the page says where it listens, once after it has loaded. With `request` it asks for one thing.
/// `permissions/app.toml` and the capability in `tauri.conf.json` allow this to the main window only (C-15).
#[tauri::command]
async fn hostd(
    webview: Webview,
    bridge: State<'_, Bridge>,
    request: Option<String>,
    events: Option<JavaScriptChannelId>,
) -> Result<Value, &'static str> {
    match (request, events) {
        (Some(request), None) => bridge.request(&request).await,
        (None, Some(events)) => {
            let events: Channel<Value> = events.channel_on(webview);
            // It fails only when the window is gone.
            let page = move |message| drop(events.send(message));
            bridge.listen(Box::new(page)).await;
            Ok(Value::Null)
        }
        _ => Err("invalid"),
    }
}

/// The main page names no page, no address and nothing to fill in: it only says that the user wants the window. Async,
/// because on Windows a window made in the handler of an event blocks the app.
#[tauri::command]
async fn open_setup(app: AppHandle) -> Result<(), &'static str> {
    window::show_setup(&app).map_err(|_| "failed")
}

/// Reads or changes the setup. Only the window `setup` may call it, so the main page never sees a key (C-21).
#[tauri::command]
async fn setup(setup: State<'_, Setup>, request: String) -> Result<Value, &'static str> {
    setup.request(&request).await
}
