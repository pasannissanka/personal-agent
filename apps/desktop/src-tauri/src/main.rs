//! The Home Node desktop app: an icon in the tray with a menu, and a window with a local page. It is a client of
//! the node, so the node goes on when the app ends (ADR-0020). It looks at the state of hostd and logs it. No page can reach that connection.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::Write;
use std::time::Duration;

use hn_desktop::{Action, event_line, hostd, is_own_page};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const WATCH_PAUSE: Duration = Duration::from_secs(5);

/// Not `eprintln!`, which ends the app when nobody reads its output any more.
fn log(event: &str) {
    let _ = writeln!(std::io::stderr(), "{}", event_line(event));
}

/// Shows the window of this name, and makes it first if there is none.
fn show(app: &AppHandle, name: &str, page: &str, title: &str, size: (f64, f64)) {
    let shown = match app.get_webview_window(name) {
        Some(window) => window
            .unminimize()
            .and_then(|()| window.show())
            .and_then(|()| window.set_focus()),
        None => WebviewWindowBuilder::new(app, name, WebviewUrl::App(page.into()))
            .title(title)
            .inner_size(size.0, size.1)
            .on_navigation(|url| is_own_page(url.scheme(), url.host_str(), url.port()))
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_download(|_, _| false)
            .build()
            .map(|_| ()),
    };
    log(&match shown {
        Ok(()) => format!("window.{name}.shown"),
        Err(_) => format!("window.{name}.failed"),
    });
}

/// Does it on another thread: on Windows a window made in the handler of an event blocks the app.
fn act_soon(app: &AppHandle, action: Action) {
    let app = app.clone();
    std::thread::spawn(move || act(&app, action));
}

fn act(app: &AppHandle, action: Action) {
    match action {
        Action::Open => show(app, "main", "index.html", "Home Node", (960.0, 640.0)),
        Action::About => {
            // The page has no script, so the title says the version.
            let title = format!("About Home Node {}", app.package_info().version);
            show(app, "about", "about.html", &title, (420.0, 320.0));
        }
        Action::Quit => app.exit(0),
    }
}

fn add_tray(app: &AppHandle) -> tauri::Result<()> {
    let mut menu = MenuBuilder::new(app);
    for action in Action::ALL {
        menu = menu.item(&MenuItemBuilder::with_id(action.id(), action.label()).build(app)?);
    }
    let mut tray = TrayIconBuilder::with_id("home-node")
        .title("Home Node")
        .tooltip("Home Node")
        .menu(&menu.build()?)
        .on_menu_event(|app, event| {
            if let Some(action) = Action::from_id(event.id().as_ref()) {
                act_soon(app, action);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app).map(|_| ())
}

/// Follows the state of hostd beside the app, which waits for nothing here.
fn watch_node() {
    let Some(data_dir) = hostd::data_dir() else {
        log("node.no_directory");
        return;
    };
    tauri::async_runtime::spawn(async move {
        let mut before = "";
        hostd::watch(&data_dir, WATCH_PAUSE, |state| {
            let code = hostd::code_of(state);
            if code != before {
                log(code);
                before = code;
            }
        })
        .await;
    });
}

fn main() {
    let app = tauri::Builder::default()
        // First, as its documentation asks: a second start ends here and opens the window of the first.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            act_soon(app, Action::Open);
        }))
        .setup(|app| {
            log(match add_tray(app.handle()) {
                Ok(()) => "tray.ready",
                Err(_) => "tray.unavailable",
            });
            act(app.handle(), Action::Open);
            watch_node();
            Ok(())
        })
        .on_window_event(|window, event| {
            // The app stays in the tray. Without one it would be out of reach, so it ends with its window.
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.label() == "main"
                && window.app_handle().tray_by_id("home-node").is_some()
            {
                api.prevent_close();
                let _ = window.hide();
                log("window.main.hidden");
            }
        })
        .build(tauri::generate_context!());
    let Ok(app) = app else {
        log("app.failed");
        std::process::exit(1);
    };
    app.run(|_, event| {
        if let RunEvent::Exit = event {
            log("app.ended");
        }
    });
}
