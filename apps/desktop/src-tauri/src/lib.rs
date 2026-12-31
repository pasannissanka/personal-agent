//! What the desktop app decides without a window or a tray, so that it can be tested anywhere.

pub mod hostd;
pub mod menu;
#[cfg(feature = "app")]
pub mod page;
pub mod service;
pub mod update;
#[cfg(feature = "app")]
pub mod window;

/// The settings of the app and the files of its page. Only here: each place with this macro writes the files to the
/// same directory, and cargo compiles the app beside its tests, so that one could take in half a file of the other. The
/// window then stays blank. Not in the tests of this library, which cargo compiles beside it too.
#[cfg(all(feature = "app", not(test)))]
pub fn context() -> tauri::Context {
    tauri::generate_context!()
}

/// The entries of the tray menu that do something. Every action of the app is here: on Linux a click on the icon
/// itself sends no event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Open,
    About,
    Start,
    StopNow,
    AtLogin,
    Update,
    Quit,
}

impl Action {
    const ALL: [Action; 7] = [
        Action::Open,
        Action::About,
        Action::Start,
        Action::StopNow,
        Action::AtLogin,
        Action::Update,
        Action::Quit,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Action::Open => "open",
            Action::About => "about",
            Action::Start => "start",
            Action::StopNow => "stop-now",
            Action::AtLogin => "at-login",
            Action::Update => "update",
            Action::Quit => "quit",
        }
    }

    pub fn from_id(id: &str) -> Option<Action> {
        Action::ALL.into_iter().find(|action| action.id() == id)
    }
}

/// Whether the window may show this address: a page inside the app and nothing else (C-15). Tauri serves these
/// under `tauri://localhost`, and on Windows under `http://tauri.localhost`.
pub fn is_own_page(scheme: &str, host: Option<&str>, port: Option<u16>) -> bool {
    let own = if cfg!(windows) {
        ("http", "tauri.localhost")
    } else {
        ("tauri", "localhost")
    };
    (scheme, host, port) == (own.0, Some(own.1), None)
}

/// One line for the log: a code and nothing about the user (C-26).
pub fn event_line(event: &str) -> String {
    serde_json::json!({ "level": "info", "event": event }).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_menu_entry_is_found_by_its_id() {
        for action in Action::ALL {
            assert_eq!(Action::from_id(action.id()), Some(action));
        }
        assert_eq!(Action::from_id("other"), None);
    }

    #[test]
    fn c_15_the_window_goes_to_no_other_address() {
        let (scheme, host, other) = if cfg!(windows) {
            ("http", "tauri.localhost", "tauri")
        } else {
            ("tauri", "localhost", "http")
        };
        assert!(is_own_page(scheme, Some(host), None));
        assert!(!is_own_page(scheme, Some(host), Some(8080)));
        assert!(!is_own_page(scheme, Some("example.com"), None));
        assert!(!is_own_page(scheme, None, None));
        for scheme in [
            other,
            "https",
            "file",
            "data",
            "javascript",
            "blob",
            "about",
        ] {
            assert!(!is_own_page(scheme, Some(host), None), "{scheme}");
        }
    }
}
