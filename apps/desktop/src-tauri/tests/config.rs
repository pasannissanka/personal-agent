//! What the app may do is decided in `tauri.conf.json` and in the pages (C-15).
use std::{fs, path::Path};

use serde_json::{Value, json};

fn root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn config() -> Value {
    serde_json::from_str(&fs::read_to_string(root().join("tauri.conf.json")).unwrap()).unwrap()
}

#[test]
fn c_15_no_page_may_call_the_app() {
    let config = config();
    assert_eq!(config["app"]["security"]["capabilities"], json!([]));
    assert_eq!(config["app"]["withGlobalTauri"], json!(false));
    // An empty list stands for every file in this folder.
    assert!(!root().join("capabilities").exists());
    // A plugin brings commands. Without a capability no page can call them, as tests/update.rs shows for this one.
    let plugins: Vec<_> = config["plugins"].as_object().unwrap().keys().collect();
    assert_eq!(plugins, ["updater"]);
}

#[test]
fn c_22_release_config_pins_updater_2_12_0_with_require_signed_version() {
    // Tauri would merge the settings of `tauri.linux.conf.json` and the like over these.
    let mut names = fs::read_dir(root())
        .unwrap()
        .map(|file| file.unwrap().file_name().into_string().unwrap())
        .filter(|name| name.to_lowercase().starts_with("tauri"));
    assert_eq!(names.next().as_deref(), Some("tauri.conf.json"));
    assert_eq!(names.next(), None);

    // Refuses each setting that would allow a downgrade, plain http or an unchecked certificate.
    let is_on = hn_desktop::update::is_on(config()["plugins"].get("updater"));
    // Off in every build. The maintainer makes the key offline, and adds it here with the addresses (WS10-P0-06, C-21).
    // This then becomes Ok(true).
    assert_eq!(is_on, Ok(false));

    let lock = fs::read_to_string(root().join("../../../Cargo.lock")).unwrap();
    let mut versions = lock
        .split("[[package]]")
        .filter(|package| package.contains("name = \"tauri-plugin-updater\"\n"))
        .map(|package| package.split('"').nth(3).unwrap());
    let version = versions.next().unwrap();
    assert_eq!(versions.next(), None);
    let mut parts = version.split('.').map(|part| part.parse::<u32>());
    let major_minor = [parts.next(), parts.next()].map(|part| part.unwrap().unwrap());
    // Before 2.12.0 an old signed version could be announced as new (CVE-2026-95625).
    assert!(major_minor >= [2, 12], "{version}");
}

/// The updater compares the version of the app, and the user gets the one of the node.
#[test]
fn c_22_the_app_has_the_version_of_the_node() {
    let host = fs::read_to_string(root().join("../../host/package.json")).unwrap();
    let host: Value = serde_json::from_str(&host).unwrap();
    assert_eq!(host["version"], json!(env!("CARGO_PKG_VERSION")));
    assert_eq!(config().get("version"), None);
}

#[test]
fn c_22_no_code_loosens_the_updater() {
    fn check(folder: &Path) {
        for file in fs::read_dir(folder).unwrap() {
            let path = file.unwrap().path();
            if path.is_dir() {
                check(&path);
                continue;
            }
            let text = fs::read_to_string(&path).unwrap();
            // The updater's own ways around the settings.
            for unwanted in [
                "version_comparator",
                "danger_",
                "dangerous_",
                ".endpoints(",
                ".pubkey(",
                ".restore_update(",
                "config_mut",
                "add_root_certificate",
                ".proxy(",
                ".installer_arg",
            ] {
                assert!(!text.contains(unwanted), "{unwanted} in {}", path.display());
            }
        }
    }
    check(&root().join("src"));
    // Only a test looks without https.
    let updates = fs::read_to_string(root().join("src/updates.rs")).unwrap();
    let looks: Vec<_> = updates.matches("look(").collect();
    assert_eq!(looks.len(), 1);
    assert!(updates.contains("update::look(&app, true)"));
    let main = fs::read_to_string(root().join("src/main.rs")).unwrap();
    assert!(!main.contains("look("));
    // Without another file of settings.
    assert!(main.contains("tauri::generate_context!()"));
}

#[test]
fn c_15_the_window_shows_files_of_the_app_only() {
    let config = config();
    assert_eq!(config["build"], json!({ "frontendDist": "page" }));
    // Windows are made in main.rs, which guards where they go.
    assert_eq!(config["app"]["windows"], json!([]));
    let csp = config["app"]["security"]["csp"].as_str().unwrap();
    assert!(csp.starts_with("default-src 'none';"));
    for allowed in [
        "http",
        "unsafe",
        "script-src",
        "connect-src",
        "*",
        "data:",
        "blob:",
    ] {
        assert!(!csp.contains(allowed), "{allowed}");
    }
}

#[test]
fn c_15_the_pages_have_no_script_and_no_address() {
    for file in fs::read_dir(root().join("page")).unwrap() {
        let path = file.unwrap().path();
        let text = fs::read_to_string(&path)
            .unwrap()
            .replace("xmlns=\"http://www.w3.org/2000/svg\"", "");
        for unwanted in ["<script", "://", "javascript:", "style=", " onload="] {
            assert!(!text.contains(unwanted), "{unwanted} in {}", path.display());
        }
    }
}
