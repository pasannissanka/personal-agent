//! Starts the real app, and plays the tray of a desktop on Linux.
#![allow(dead_code)] // no test uses all of it
use std::ffi::{OsStr, OsString};
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

pub const WAIT: Duration = Duration::from_secs(60);

pub struct App {
    pub child: Child,
    pub events: Receiver<String>,
}

impl App {
    /// With this data directory, and more variables.
    pub fn start(data_dir: &Path, env: &[(&str, &OsStr)]) -> App {
        let mut child = Command::new(env!("CARGO_BIN_EXE_hn-desktop"))
            .env("HN_DATA_DIR", data_dir)
            .envs(env.iter().copied())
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
                // The page has a connection of its own, which says the same at any time between the others.
                if event.starts_with("bridge.") {
                    continue;
                }
                if send.send(event).is_err() {
                    break;
                }
            }
        });
        App { child, events }
    }

    pub fn expect(&self, event: &str) {
        assert_eq!(self.events.recv_timeout(WAIT).as_deref(), Ok(event));
    }

    pub fn end(&mut self) -> ExitStatus {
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

#[cfg(target_os = "linux")]
pub mod service;
#[cfg(target_os = "linux")]
pub mod tray {
    use std::cell::OnceCell;
    use std::collections::HashMap;
    use std::sync::mpsc::{Receiver, Sender, channel};
    use std::time::{Duration, Instant};

    use zbus::blocking::{Connection, Proxy, connection::Builder};
    use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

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
        item: OnceCell<String>,
    }

    pub struct Menu {
        proxy: Proxy<'static>,
        pub entries: Vec<Entry>,
    }

    /// An entry of the menu or of a menu in it. Separators are left out.
    #[derive(Debug)]
    pub struct Entry {
        id: i32,
        pub label: String,
        pub enabled: bool,
        pub checked: bool,
    }

    fn add_entries(children: Vec<OwnedValue>, entries: &mut Vec<Entry>) {
        type Node = (i32, HashMap<String, OwnedValue>, Vec<OwnedValue>);
        for child in children {
            let (id, properties, children) = Node::try_from(child).expect("an entry");
            let get = |name: &str| properties.get(name).map(|value| (**value).clone());
            if let Some(Value::Str(label)) = get("label") {
                entries.push(Entry {
                    id,
                    label: label.to_string(),
                    enabled: get("enabled") != Some(Value::Bool(false)),
                    checked: get("toggle-state") == Some(Value::I32(1)),
                });
            }
            add_entries(children, entries);
        }
    }

    impl Tray {
        pub fn new() -> Tray {
            let (send, items) = channel();
            let connection = Builder::session()
                .and_then(|b| b.name("org.kde.StatusNotifierWatcher"))
                .and_then(|b| b.serve_at("/StatusNotifierWatcher", Watcher(send)))
                .and_then(Builder::build)
                .expect("a session bus without a tray");
            Tray {
                connection,
                items,
                item: OnceCell::new(),
            }
        }

        pub fn menu(&self) -> Menu {
            let first = || self.items.recv_timeout(super::WAIT);
            let name = self
                .item
                .get_or_init(|| first().expect("an icon in the tray"));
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

            let proxy = Proxy::new(
                &self.connection,
                name.clone(),
                path,
                "com.canonical.dbusmenu",
            )
            .expect("the menu");
            type Layout = (i32, HashMap<String, OwnedValue>, Vec<OwnedValue>);
            let (_, (_, _, children)): (u32, Layout) = proxy
                .call("GetLayout", &(0i32, -1i32, Vec::<&str>::new()))
                .expect("the entries");
            let mut entries = Vec::new();
            add_entries(children, &mut entries);
            Menu { proxy, entries }
        }
    }

    impl Menu {
        pub fn labels(&self) -> Vec<&str> {
            self.entries
                .iter()
                .map(|entry| entry.label.as_str())
                .collect()
        }

        pub fn entry(&self, label: &str) -> &Entry {
            let mut entries = self.entries.iter();
            let found = entries.find(|entry| entry.label == label);
            found.unwrap_or_else(|| panic!("no {label} in {:?}", self.entries))
        }

        pub fn click(&self, label: &str) {
            let entry = self.entry(label);
            assert!(entry.enabled, "{entry:?}");
            // After Quit nobody is left to answer.
            self.proxy
                .call_noreply("Event", &(entry.id, "clicked", Value::from(0i32), 0u32))
                .expect("a click");
        }
    }

    impl Tray {
        /// The menu, once it has all of these entries.
        pub fn wait_for(&self, labels: &[&str]) -> Menu {
            let until = Instant::now() + super::WAIT;
            loop {
                let menu = self.menu();
                if labels.iter().all(|label| menu.labels().contains(label)) {
                    return menu;
                }
                assert!(Instant::now() < until, "{:?}", menu.entries);
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }
}

/// A PATH on which `systemctl` is this script.
pub fn path_with_systemctl(script: &str) -> OsString {
    let dir = std::env::temp_dir().join(format!("hn-app-bin-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = dir.join("systemctl");
        std::fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[cfg(windows)]
    let _ = script;
    let old = std::env::var_os("PATH").unwrap_or_default();
    std::env::join_paths(std::iter::once(dir).chain(std::env::split_paths(&old))).unwrap()
}
