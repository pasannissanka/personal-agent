//! The one command that the page may call. What it may ask is decided in hostd/bridge.rs.
use std::path::PathBuf;

use serde_json::Value;
use tauri::ipc::{Channel, Invoke, JavaScriptChannelId};
use tauri::{AppHandle, Manager, State, Webview, Wry};

use crate::hostd::Bridge;

/// Call it before the first window. `log` gets codes only (C-26).
pub fn connect(app: &AppHandle, data_dir: Option<PathBuf>, log: fn(&str)) {
    let (bridge, work) = Bridge::new(data_dir, log);
    tauri::async_runtime::spawn(work);
    app.manage(bridge);
}

pub fn commands() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![hostd]
}

/// With `events` the page says where it listens, once after it has loaded. With `request` it asks for one thing.
/// `permissions/hostd.toml` and the capability in `tauri.conf.json` allow this to the main window only (C-15).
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
