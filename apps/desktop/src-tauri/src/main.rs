//! The Home Node desktop app: an icon in the tray with a menu, and a window with the page of apps/client. It is a client of
//! the node, so the node goes on when the app ends (ADR-0020). The menu shows the state of hostd, and starts and stops
//! it. The page has a connection of its own, through one command that lets only some requests pass.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod tray;
mod updates;

use std::io::Write;

use hn_desktop::{Action, event_line, hostd, page, window};
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

/// Not `eprintln!`, which ends the app when nobody reads its output any more.
fn log(event: &str) {
    let _ = writeln!(std::io::stderr(), "{}", event_line(event));
}

fn show(app: &AppHandle, name: &str, page: &str, title: &str, size: (f64, f64)) {
    log(&match window::show(app, name, page, title, size) {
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
        Action::Start => tray::start(app),
        Action::StopNow => tray::stop(app),
        Action::AtLogin => tray::switch_at_login(app),
        Action::Update => updates::install(app),
        Action::Quit => app.exit(0),
    }
}

fn main() {
    let app = tauri::Builder::default()
        // First, as its documentation asks: a second start ends here and opens the window of the first.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            act_soon(app, Action::Open);
        }))
        .invoke_handler(page::commands())
        .setup(|app| {
            page::connect(app.handle(), hostd::data_dir(), log);
            let is_updating = updates::switch_on(app.handle());
            let menu = tray::add(app.handle(), is_updating);
            log(match menu {
                Ok(_) => "tray.ready",
                Err(_) => "tray.unavailable",
            });
            act(app.handle(), Action::Open);
            let (node, update) = menu.ok().unzip();
            tray::follow_node(app.handle(), node);
            if is_updating {
                updates::follow(app.handle(), update);
            }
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
