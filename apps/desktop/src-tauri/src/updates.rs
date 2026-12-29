//! Looks for a newer version now and then, and installs it when the user says so in the menu.
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use hn_desktop::update::{self, State};
use tauri::async_runtime::block_on;
use tauri::menu::Submenu;
use tauri::{AppHandle, Manager, Wry};

use crate::log;

const PAUSE: Duration = Duration::from_secs(6 * 60 * 60);
/// After a failure: at login the network is often not there yet.
const SHORT_PAUSE: Duration = Duration::from_secs(10 * 60);

/// The clicks on "Install now".
struct Clicks(Sender<()>, Mutex<Option<Receiver<()>>>);

/// Whether this build updates itself. Without that it holds no updater at all.
pub fn switch_on(app: &AppHandle) -> bool {
    let is_on = update::is_on(app.config().plugins.0.get("updater"));
    if let Err(why) = is_on {
        log(&format!("update.unsafe.{why}"));
    }
    if is_on != Ok(true) || !update::can_install() {
        log("update.off");
        return false;
    }
    let (click, clicks) = channel();
    app.manage(Clicks(click, Mutex::new(Some(clicks))));
    let is_ready = app.plugin(update::plugin()).is_ok();
    if !is_ready {
        log("update.failed");
    }
    is_ready
}

/// On a thread of its own, for as long as the app runs.
pub fn follow(app: &AppHandle, entry: Option<Submenu<Wry>>) {
    let app = app.clone();
    std::thread::spawn(move || {
        let clicks = app.state::<Clicks>();
        let mut clicks = clicks.1.lock().unwrap_or_else(PoisonError::into_inner);
        let (Some(clicks), Some(entry)) = (clicks.take(), entry) else {
            return;
        };
        let show = |state: State| {
            let shown = update::entry(state);
            let is_ok = entry.set_text(&shown.label).is_ok();
            if entry.set_enabled(shown.enabled).is_err() || !is_ok {
                log("tray.failed");
            }
        };
        loop {
            let found = block_on(update::look(&app, true));
            let (code, state, pause) = match &found {
                Ok(Some(update)) => ("update.found", State::Ready(&update.version), PAUSE),
                Ok(None) => ("update.none", State::Newest, PAUSE),
                Err(_) => ("update.look_failed", State::CannotLook, SHORT_PAUSE),
            };
            log(code);
            // A click from before this answer was meant for the version that the menu named then.
            while clicks.try_recv().is_ok() {}
            show(state);
            // Until it is time to look again. What a click installs is the version that the menu names.
            loop {
                match clicks.recv_timeout(pause) {
                    Ok(()) => {}
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
                let Ok(Some(update)) = &found else { continue };
                log("update.install");
                show(State::Installing(&update.version));
                if block_on(update::install(update)).is_ok() {
                    log("update.installed");
                    app.restart();
                }
                log("update.install_failed");
                // Not the clicks from meanwhile.
                while clicks.try_recv().is_ok() {}
                show(State::Failed(&update.version));
            }
        }
    });
}

pub fn install(app: &AppHandle) {
    if let Some(clicks) = app.try_state::<Clicks>() {
        let _ = clicks.0.send(());
    }
}
