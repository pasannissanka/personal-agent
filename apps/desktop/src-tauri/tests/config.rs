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
    // A plugin brings commands. This list grows only with a capability that names each of them.
    assert_eq!(config.get("plugins"), None);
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
