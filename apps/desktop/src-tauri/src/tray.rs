//! The icon in the tray, and what its menu shows and does.
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

use hn_desktop::Action;
use hn_desktop::hostd::{self, Client, Failure};
use hn_desktop::menu::{self, Entry, View};
use hn_desktop::service::{self, Service};
use hn_desktop::update::{self, NOTES, State};
use tauri::async_runtime::block_on;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};

use crate::{act_soon, log};

const PAUSE: Duration = Duration::from_secs(5);
/// After a click on Start or Stop the menu follows closely for a while.
const SHORT_PAUSE: Duration = Duration::from_millis(500);
const CLOSE_LOOK: Duration = Duration::from_secs(20);
/// The service is asked less often than hostd: each time takes a process, and on Windows that is a whole PowerShell.
const SERVICE_PAUSE: Duration = Duration::from_secs(if cfg!(windows) { 600 } else { 60 });
/// The same while the service runs and hostd is not seen.
const ODD_SERVICE_PAUSE: Duration = Duration::from_secs(20);
/// The same after a click.
const SHORT_SERVICE_PAUSE: Duration = Duration::from_secs(if cfg!(windows) { 3 } else { 0 });

/// The entries that change.
pub struct Entries {
    node: MenuItem<Wry>,
    agents: MenuItem<Wry>,
    budget: MenuItem<Wry>,
    waiting: MenuItem<Wry>,
    start: MenuItem<Wry>,
    stop: Submenu<Wry>,
    at_login: CheckMenuItem<Wry>,
}

/// What a click needs.
struct Node {
    data_dir: Option<PathBuf>,
    clicked: Sender<()>,
    clicks: Mutex<Option<Receiver<()>>>,
    /// What Stop ends, as the menu says it now.
    stops_service: AtomicBool,
}

/// The second entry is the one of the updates.
pub fn add(app: &AppHandle, is_updating: bool) -> tauri::Result<(Entries, Submenu<Wry>)> {
    let (clicked, clicks) = channel();
    app.manage(Node {
        data_dir: hostd::data_dir(),
        clicked,
        clicks: Mutex::new(Some(clicks)),
        stops_service: AtomicBool::new(false),
    });

    let line = |text: &str| MenuItem::new(app, text, false, None::<&str>);
    let button =
        |action: Action, text: &str| MenuItem::with_id(app, action.id(), text, true, None::<&str>);
    let view = menu::unknown();
    // hostd does not tell whether an agent works, so Stop always asks, and says what is at stake.
    let stop = Submenu::with_items(
        app,
        &view.stop.label,
        view.stop.enabled,
        &[
            &line("An agent that is working now would be cut off")?,
            &button(Action::StopNow, "Stop now")?,
        ],
    )?;
    let entries = Entries {
        node: line(&view.node)?,
        agents: line(&view.agents)?,
        budget: line(&view.budget)?,
        waiting: line(&view.waiting)?,
        start: button(Action::Start, &view.start.label)?,
        stop,
        at_login: CheckMenuItem::with_id(
            app,
            Action::AtLogin.id(),
            &view.at_login.label,
            view.at_login.enabled,
            view.is_at_login,
            None::<&str>,
        )?,
    };
    entries.start.set_enabled(view.start.enabled)?;
    let looking = update::entry(State::Looking);
    let update = Submenu::with_items(
        app,
        &looking.label,
        looking.enabled,
        &[
            &line(NOTES[0])?,
            &line(NOTES[1])?,
            &button(Action::Update, "Install now")?,
        ],
    )?;
    let no_update = line(&update::entry(State::Off).label)?;
    let separator = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(
        app,
        &[
            &entries.node,
            &entries.agents,
            &entries.budget,
            &entries.waiting,
            &separator()?,
            &button(Action::Open, "Open Home Node")?,
            &button(Action::About, "About Home Node")?,
            &separator()?,
            &entries.start,
            &entries.stop,
            &entries.at_login,
            &separator()?,
            if is_updating { &update } else { &no_update },
            &button(Action::Quit, "Quit")?,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id("home-node")
        .title("Home Node")
        .tooltip("Home Node")
        .menu(&menu)
        .on_menu_event(|app, event| {
            if let Some(action) = Action::from_id(event.id().as_ref()) {
                act_soon(app, action);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok((entries, update))
}

impl Entries {
    fn show(&self, view: &View) -> tauri::Result<()> {
        self.node.set_text(&view.node)?;
        self.agents.set_text(&view.agents)?;
        self.budget.set_text(&view.budget)?;
        self.waiting.set_text(&view.waiting)?;
        let Entry { label, enabled } = &view.start;
        self.start.set_text(label)?;
        self.start.set_enabled(*enabled)?;
        let Entry { label, enabled } = &view.stop;
        self.stop.set_text(label)?;
        self.stop.set_enabled(*enabled)?;
        let Entry { label, enabled } = &view.at_login;
        self.at_login.set_text(label)?;
        self.at_login.set_enabled(*enabled)?;
        self.at_login.set_checked(view.is_at_login)
    }
}

/// Shows the state of hostd in the menu for as long as the app runs, on a thread of its own.
pub fn follow_node(app: &AppHandle, entries: Option<Entries>) {
    let app = app.clone();
    std::thread::spawn(move || {
        let node = app.state::<Node>();
        let Some(clicks) = node.clicks.lock().ok().and_then(|mut clicks| clicks.take()) else {
            return;
        };
        let mut watch = node.data_dir.clone().map(hostd::Watch::new);
        if watch.is_none() {
            log("node.no_directory");
        }
        let mut service = service::look();
        let mut asked_at = Instant::now();
        let mut is_clicked = false;
        let mut clicked_at: Option<Instant> = None;
        let mut code = String::new();
        let mut shown = None;
        loop {
            let state = match &mut watch {
                Some(watch) => block_on(watch.look()),
                None => Err(Failure::NotRunning),
            };
            let is_close = clicked_at.is_some_and(|at| at.elapsed() < CLOSE_LOOK);
            let now = hostd::code_of(&state);
            let is_active = matches!(service, Service::Installed(unit) if unit.is_active);
            let service_pause = if is_close {
                SHORT_SERVICE_PAUSE
            } else if state.is_err() && is_active {
                // It may give up on hostd at any time.
                ODD_SERVICE_PAUSE
            } else {
                SERVICE_PAUSE
            };
            if is_clicked || now != code || asked_at.elapsed() >= service_pause {
                service = service::look();
                asked_at = Instant::now();
            }
            if now != code {
                log(&now);
                code = now;
            }
            let failed = node.data_dir.as_deref().and_then(hostd::failed_version);
            let view = menu::view(&state, &service).with_failed(failed.as_ref());
            if shown.as_ref() != Some(&view) || is_close {
                if let Some(entries) = &entries
                    && entries.show(&view).is_err()
                {
                    log("tray.failed");
                }
                let stops_service = view.stops_service;
                node.stops_service.store(stops_service, Ordering::Relaxed);
                shown = Some(view);
            }
            let pause = if is_close { SHORT_PAUSE } else { PAUSE };
            is_clicked = clicks.recv_timeout(pause).is_ok();
            if is_clicked {
                clicked_at = Some(Instant::now());
            }
        }
    });
}

/// Logs a click and how it went, and has the menu look again.
fn done(app: &AppHandle, event: &str, is_ok: bool) {
    log(&format!(
        "{event}.{}",
        if is_ok { "asked" } else { "failed" }
    ));
    let _ = app.state::<Node>().clicked.send(());
}

/// Starts hostd through the service, but only where none is.
pub fn start(app: &AppHandle) {
    let data_dir = &app.state::<Node>().data_dir;
    let is_free = data_dir.as_ref().is_some_and(|dir| {
        let found = block_on(Client::connect(dir));
        found.is_err_and(|failure| failure == Failure::NotRunning)
    });
    done(app, "node.start", is_free && service::start());
}

/// Ends what the menu says, and nothing else: the hostd that it shows, whoever started that one, or the service. The
/// first ends in order and with success, so the service does not start it again.
pub fn stop(app: &AppHandle) {
    let node = app.state::<Node>();
    let is_ok = if node.stops_service.load(Ordering::Relaxed) {
        service::stop()
    } else {
        node.data_dir
            .as_ref()
            .is_some_and(|dir| block_on(async { Client::connect(dir).await?.stop().await }).is_ok())
    };
    done(app, "node.stop", is_ok);
}

pub fn switch_at_login(app: &AppHandle) {
    // What the service says now, and not the tick in the menu: it may have changed in a terminal.
    let is_ok = match service::look() {
        Service::Installed(unit) => unit
            .at_login
            .is_some_and(|is_on| service::set_at_login(!is_on)),
        _ => false,
    };
    done(app, "node.at_login", is_ok);
}
