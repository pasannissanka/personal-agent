//! The windows of the app. Each shows a page of the app itself and goes nowhere else (C-15).
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Result, WebviewUrl, WebviewWindowBuilder};

use crate::is_own_page;

/// Shows the window of this name, and makes it first if there is none.
pub fn show(app: &AppHandle, name: &str, page: &str, title: &str, size: (f64, f64)) -> Result<()> {
    if let Some(window) = app.get_webview_window(name) {
        window.unminimize()?;
        window.show()?;
        return window.set_focus();
    }
    WebviewWindowBuilder::new(app, name, WebviewUrl::App(page.into()))
        .title(title)
        .inner_size(size.0, size.1)
        .on_navigation(|url| is_own_page(url.scheme(), url.host_str(), url.port()))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .build()
        .map(|_| ())
}
