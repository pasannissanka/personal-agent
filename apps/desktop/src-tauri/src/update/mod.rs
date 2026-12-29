//! Updates of the app and the node (C-22, ADR-0024). The user is asked in the menu. The installer puts the new version
//! beside the old one and switches nothing, so hostd and its agents go on (ADR-0054).
use serde_json::Value;

use crate::menu::Entry;

#[cfg(feature = "app")]
mod run;
#[cfg(feature = "app")]
pub use run::{can_install, install, look, plugin};

/// What `plugins.updater` in tauri.conf.json may hold. Everything else that Tauri knows makes updates less safe: older
/// versions, plain http, certificates that are not checked, arguments for the installer.
const SETTINGS: [&str; 3] = ["pubkey", "endpoints", "requireSignedVersion"];

/// Whether these settings switch the updater on, or why they may not be used. It is off without a key or an address.
pub fn is_on(settings: Option<&Value>) -> Result<bool, &'static str> {
    let settings = settings.and_then(Value::as_object).ok_or("no_settings")?;
    if settings.keys().any(|key| !SETTINGS.contains(&key.as_str())) {
        return Err("setting_not_allowed");
    }
    if settings.get("requireSignedVersion") != Some(&Value::Bool(true)) {
        return Err("signed_version_not_required");
    }
    let key = settings.get("pubkey").and_then(Value::as_str);
    let key = key.ok_or("no_key_setting")?;
    let endpoints = settings.get("endpoints").and_then(Value::as_array);
    let endpoints = endpoints.ok_or("no_endpoints_setting")?;
    let is_https = |url: &Value| url.as_str().is_some_and(|url| url.starts_with("https://"));
    if !endpoints.iter().all(is_https) {
        return Err("address_not_https");
    }
    Ok(!key.is_empty() && !endpoints.is_empty())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State<'a> {
    Off,
    Looking,
    Newest,
    CannotLook,
    Ready(&'a str),
    Installing(&'a str),
    Failed(&'a str),
}

/// The entry in the menu. Under it are [`NOTES`] and the button.
pub fn entry(state: State) -> Entry {
    let (label, enabled) = match state {
        State::Off => ("Updates (off in this build)".to_owned(), false),
        State::Looking => ("Updates (one moment)".to_owned(), false),
        State::Newest => ("Updates (no newer version)".to_owned(), false),
        State::CannotLook => ("Updates (could not look for one)".to_owned(), false),
        State::Ready(version) => (format!("Update to {version}"), true),
        State::Installing(version) => (format!("Update to {version} (one moment)"), false),
        State::Failed(version) => (format!("Update to {version} (it did not work)"), true),
    };
    Entry { label, enabled }
}

pub const NOTES: [&str; 2] = [
    "This app starts again, and your agents go on",
    "hostd takes the new version at its next start",
];

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn settings(name: &str, value: Value) -> Value {
        let mut settings = json!({
            "pubkey": "a key", "endpoints": ["https://example.com/{{target}}"], "requireSignedVersion": true
        });
        settings[name] = value;
        settings
    }

    #[test]
    fn c_22_only_safe_settings_switch_it_on() {
        let with = |name, value| is_on(Some(&settings(name, value)));
        assert_eq!(with("pubkey", json!("a key")), Ok(true));
        assert_eq!(with("pubkey", json!("")), Ok(false));
        assert_eq!(with("endpoints", json!([])), Ok(false));

        assert_eq!(is_on(None), Err("no_settings"));
        assert_eq!(with("pubkey", json!(null)), Err("no_key_setting"));
        assert_eq!(with("endpoints", json!(null)), Err("no_endpoints_setting"));
        for value in [json!(false), json!(null), json!("true")] {
            let refused = with("requireSignedVersion", value);
            assert_eq!(refused, Err("signed_version_not_required"));
        }
        for url in ["http://example.com", "HTTP://example.com", "ftp://x", ""] {
            let refused = with("endpoints", json!(["https://example.com", url]));
            assert_eq!(refused, Err("address_not_https"), "{url}");
        }
        // In both spellings that Tauri reads, and also when it is switched off.
        for name in [
            "allowDowngrades",
            "allow-downgrades",
            "dangerousInsecureTransportProtocol",
            "dangerous-insecure-transport-protocol",
            "dangerousAcceptInvalidCerts",
            "dangerousAcceptInvalidHostnames",
            "require-signed-version",
            "windows",
        ] {
            let refused = with(name, json!(false));
            assert_eq!(refused, Err("setting_not_allowed"), "{name}");
        }
    }

    #[test]
    fn only_a_version_that_is_there_can_be_clicked() {
        for state in [
            State::Off,
            State::Looking,
            State::Newest,
            State::CannotLook,
            State::Installing("1.2.3"),
        ] {
            assert!(!entry(state).enabled, "{state:?}");
        }
        assert_eq!(entry(State::Ready("1.2.3")).label, "Update to 1.2.3");
        assert!(entry(State::Ready("1.2.3")).enabled);
        assert!(entry(State::Failed("1.2.3")).enabled);
    }
}
