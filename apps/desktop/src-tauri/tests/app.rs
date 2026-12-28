//! Starts the real app. Needs a screen, and on Linux a session bus without a tray of its own:
//! `dbus-run-session -- xvfb-run cargo test -p hn-desktop --features app`.
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

const WAIT: Duration = Duration::from_secs(60);

struct App {
    child: Child,
    events: Receiver<String>,
}

impl App {
    fn start() -> App {
        let mut child = Command::new(env!("CARGO_BIN_EXE_hn-desktop"))
            // No hostd is there. That must not hold the app.
            .env(
                "HN_DATA_DIR",
                std::env::temp_dir().join("hn-app-without-hostd"),
            )
            .stderr(Stdio::piped())
            .spawn()
            .expect("the app starts");
        let output = BufReader::new(child.stderr.take().expect("a pipe"));
        let (send, events) = channel();
        std::thread::spawn(move || {
            for line in output.lines().map_while(Result::ok) {
                eprintln!("{line}");
                // GTK writes lines of its own.
                let Ok(line) = serde_json::from_str::<serde_json::Value>(&line) else {
                    continue;
                };
                let event = line["event"].as_str().expect("an event").to_owned();
                if send.send(event).is_err() {
                    break;
                }
            }
        });
        App { child, events }
    }

    fn expect(&self, event: &str) {
        assert_eq!(self.events.recv_timeout(WAIT).as_deref(), Ok(event));
    }

    fn end(&mut self) -> ExitStatus {
        let start = Instant::now();
        while start.elapsed() < WAIT {
            if let Some(status) = self.child.try_wait().expect("a status") {
                return status;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("the app did not end");
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn c_15_a_command_of_the_app_would_need_a_capability() {
    let file = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/gen/schemas/acl-manifests.json"
    );
    let manifests: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(file).expect("the build writes it")).unwrap();
    // Without this entry Tauri lets the pages call any command of the app.
    let permissions = &manifests["__app-acl__"]["permissions"];
    let names: Vec<_> = permissions
        .as_object()
        .expect("the app's own")
        .keys()
        .collect();
    assert_eq!(names, ["no-command"]);
}

// One test: the app allows one instance for each user.
#[test]
fn one_instance_with_a_tray_and_a_menu() {
    #[cfg(target_os = "linux")]
    let tray = tray::Tray::new();

    let mut app = App::start();
    app.expect("tray.ready");
    app.expect("window.main.shown");
    app.expect("node.not_running");

    // Starting it again opens the window of the first, also where a desktop shows no tray.
    let mut second = App::start();
    assert!(second.end().success());
    assert!(
        second.events.recv_timeout(WAIT).is_err(),
        "it did nothing itself"
    );
    app.expect("window.main.shown");

    #[cfg(target_os = "linux")]
    {
        let menu = tray.menu();
        let labels: Vec<_> = menu
            .entries
            .iter()
            .map(|(_, label)| label.as_str())
            .collect();
        assert_eq!(labels, ["Open Home Node", "About Home Node", "Quit"]);
        menu.click("Open Home Node");
        app.expect("window.main.shown");
        menu.click("About Home Node");
        app.expect("window.about.shown");
        menu.click("Quit");
        app.expect("app.ended");
        assert!(app.end().success());
    }
    #[cfg(not(target_os = "linux"))]
    assert!(
        app.child.try_wait().expect("a status").is_none(),
        "it still runs"
    );
}

#[cfg(target_os = "linux")]
mod tray {
    use std::collections::HashMap;
    use std::sync::mpsc::{Receiver, Sender, channel};

    use zbus::blocking::{Connection, Proxy, connection::Builder};
    use zbus::zvariant::{OwnedObjectPath, OwnedValue, Structure, Value};

    struct Watcher(Sender<String>);

    #[zbus::interface(name = "org.kde.StatusNotifierWatcher")]
    impl Watcher {
        fn register_status_notifier_item(
            &self,
            service: &str,
            #[zbus(header)] header: zbus::message::Header<'_>,
        ) {
            // The name of the item's connection, or only its path.
            let name = match header.sender() {
                Some(sender) if service.starts_with('/') => sender.to_string(),
                _ => service.to_owned(),
            };
            let _ = self.0.send(name);
        }
        #[zbus(property)]
        fn is_status_notifier_host_registered(&self) -> bool {
            true
        }
    }

    /// The tray of a desktop such as KDE.
    pub struct Tray {
        connection: Connection,
        items: Receiver<String>,
    }

    pub struct Menu<'a> {
        proxy: Proxy<'a>,
        pub entries: Vec<(i32, String)>,
    }

    impl Tray {
        pub fn new() -> Tray {
            let (send, items) = channel();
            let connection = Builder::session()
                .and_then(|b| b.name("org.kde.StatusNotifierWatcher"))
                .and_then(|b| b.serve_at("/StatusNotifierWatcher", Watcher(send)))
                .and_then(Builder::build)
                .expect("a session bus without a tray");
            Tray { connection, items }
        }

        pub fn menu(&self) -> Menu<'_> {
            let name = self
                .items
                .recv_timeout(super::WAIT)
                .expect("an icon in the tray");
            let item = Proxy::new(
                &self.connection,
                name.clone(),
                "/StatusNotifierItem",
                "org.kde.StatusNotifierItem",
            )
            .expect("the item");
            let path: OwnedObjectPath = item.get_property("Menu").expect("a menu");
            let icon: Vec<(i32, i32, Vec<u8>)> = item.get_property("IconPixmap").expect("an icon");
            assert!(!icon.is_empty());

            let proxy = Proxy::new(&self.connection, name, path, "com.canonical.dbusmenu")
                .expect("the menu");
            type Layout = (i32, HashMap<String, OwnedValue>, Vec<OwnedValue>);
            let (_, (_, _, children)): (u32, Layout) = proxy
                .call("GetLayout", &(0i32, -1i32, Vec::<&str>::new()))
                .expect("the entries");
            let entries = children
                .into_iter()
                .map(|child| {
                    let entry = Structure::try_from(child).expect("an entry");
                    let [Value::I32(id), Value::Dict(properties), _] = entry.fields() else {
                        panic!("another entry: {entry:?}");
                    };
                    let label: Option<String> = properties.get(&"label").expect("a text");
                    (*id, label.expect("a label"))
                })
                .collect();
            Menu { proxy, entries }
        }
    }

    impl Menu<'_> {
        pub fn click(&self, label: &str) {
            let (id, _) = self
                .entries
                .iter()
                .find(|(_, l)| l == label)
                .expect("the entry");
            let _: () = self
                .proxy
                .call("Event", &(*id, "clicked", Value::from(0i32), 0u32))
                .expect("a click");
        }
    }
}
