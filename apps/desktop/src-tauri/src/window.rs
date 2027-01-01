//! The windows of the app. Each shows a page of the app itself and goes nowhere else (C-15).
use std::sync::{Mutex, PoisonError};

use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Result, WebviewUrl, WebviewWindowBuilder};

use crate::is_own_page;

/// The content policy has no rule for WebRTC, which WebView2 offers and which could reach any address (C-03).
const NO_WEBRTC: &str = "delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection;";

/// No name and no address is found. The first argument is what wry would set if there were none of ours.
#[cfg(windows)]
const NO_NETWORK: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
                          --host-resolver-rules=\"MAP * ~NOTFOUND\"";
/// A proxy that is not there: only the system could listen at this port.
#[cfg(target_os = "linux")]
const NO_NETWORK: &str = "socks5://127.0.0.1:9";

// On macOS wry ignores the proxy without a word, unless Tauri has the feature `macos-proxy`.
#[cfg(not(any(windows, target_os = "linux")))]
compile_error!("the web view would reach the network here: close it and test that first (C-03)");

/// Shows the window of this name, and makes it first if there is none.
pub fn show(app: &AppHandle, name: &str, page: &str, title: &str, size: (f64, f64)) -> Result<()> {
    if let Some(window) = app.get_webview_window(name) {
        window.unminimize()?;
        window.show()?;
        return window.set_focus();
    }
    let builder = WebviewWindowBuilder::new(app, name, WebviewUrl::App(page.into()))
        .title(title)
        .inner_size(size.0, size.1)
        .initialization_script_for_all_frames(NO_WEBRTC)
        .on_navigation(|url| is_own_page(url.scheme(), url.host_str(), url.port()))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false);
    // The web view reaches no address, whatever the page tries. The content policy lets a link with `download` pass, and
    // `on_download` hears of it only after the request, with all that the page put into the address (C-03).
    #[cfg(windows)]
    let builder = builder.additional_browser_args(NO_NETWORK);
    #[cfg(target_os = "linux")]
    let builder = builder.proxy_url(tauri::Url::parse(NO_NETWORK).expect("an address"));
    builder.build().map(|_| ())
}

/// The small window that changes the models, the key and the budgets (ADR-0055).
pub fn show_setup(app: &AppHandle) -> Result<()> {
    // Two presses at once would both find no window, and the second could not make one.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
    let title = "Models and budgets - Home Node";
    show(app, "setup", "setup.html", title, (640.0, 720.0))
}
