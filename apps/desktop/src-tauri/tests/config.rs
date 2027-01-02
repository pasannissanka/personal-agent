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
fn c_15_c_21_each_window_has_only_the_commands_that_it_needs() {
    let config = config();
    // No address: it holds for the pages of the app only.
    let capabilities = json!([
        { "identifier": "page", "windows": ["main"], "permissions": ["hostd", "open-setup"] },
        // The only one that can send a key (ADR-0055).
        { "identifier": "setup", "windows": ["setup"], "permissions": ["setup"] },
    ]);
    assert_eq!(config["app"]["security"]["capabilities"], capabilities);
    assert_eq!(config["app"]["withGlobalTauri"], json!(false));
    // Tauri would read more of them there.
    assert!(!root().join("capabilities").exists());
    // A plugin brings commands. No capability names them, so no page can call them, as tests/update.rs shows for this one.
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
    assert!(main.contains(".build(hn_desktop::context())"));
    let lib = fs::read_to_string(root().join("src/lib.rs")).unwrap();
    assert!(lib.contains("tauri::generate_context!()\n"));
}

/// Two crates of one build that take in the files of the page can disturb each other, and a window stays blank.
#[test]
fn one_place_takes_in_the_page() {
    fn count(folder: &Path) -> usize {
        let paths = fs::read_dir(folder)
            .unwrap()
            .map(|file| file.unwrap().path());
        paths
            .map(|path| {
                if path.is_dir() {
                    return count(&path);
                }
                let text = fs::read_to_string(&path).unwrap();
                text.matches(concat!("generate_", "context!(")).count()
            })
            .sum()
    }
    assert_eq!(count(&root().join("src")), 1);
    // One more is in the test above, as text.
    assert_eq!(count(&root().join("tests")), 1);
}

#[test]
fn c_15_the_window_shows_files_of_the_app_only() {
    let config = config();
    // The web export of apps/client.
    let build = json!({ "frontendDist": "../../client/dist/web" });
    assert_eq!(config["build"], build);
    // Windows are made in src/window.rs, which guards where they go.
    assert_eq!(config["app"]["windows"], json!([]));
    // All of it, so that nothing is added unseen: no inline script, no eval, and no address outside. react-native-web
    // adds an empty style element and fills it by script: the hash is that of nothing.
    let empty = "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='";
    let rules = [
        "default-src 'none'",
        "script-src 'self'",
        &format!("style-src 'self' {empty}"),
        "img-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
    ];
    let security = config["app"]["security"].as_object().unwrap();
    assert_eq!(security["csp"], json!(rules.join("; ")));
    // The other settings of Tauri could loosen it, such as `devCsp`.
    let names: Vec<_> = security.keys().collect();
    assert_eq!(names, ["capabilities", "csp", "freezePrototype"]);
}

/// Every file of the web export, by its path in it. `pnpm --filter @hn/client build` makes it.
#[cfg(feature = "app")]
fn export() -> Vec<(String, String)> {
    fn read(folder: &Path, inside: &str, files: &mut Vec<(String, String)>) {
        for file in fs::read_dir(folder).unwrap() {
            let file = file.unwrap();
            let name = format!("{inside}/{}", file.file_name().to_str().unwrap());
            if file.path().is_dir() {
                read(&file.path(), &name, files);
            } else {
                files.push((name, fs::read_to_string(file.path()).unwrap()));
            }
        }
    }
    let mut files = Vec::new();
    read(&root().join("../../client/dist/web"), "", &mut files);
    files
}

#[cfg(feature = "app")]
#[test]
fn c_15_the_pages_have_one_script_file_and_no_address() {
    let is_script = |(name, _): &(String, String)| name.ends_with(".js");
    let (scripts, others): (Vec<_>, Vec<_>) = export().into_iter().partition(is_script);
    let [(name, script)] = &scripts[..] else {
        panic!("{} scripts", scripts.len());
    };
    let element = format!("<script src=\"{name}\" defer></script>");

    // The names of XML and JSON Schema, a link in React's errors, and what Zod puts around an IPv6 address to check it.
    // The rules of the window let it load none of them.
    let known = [
        "http://www.w3.org/",
        "http://json-schema.org/draft-",
        "https://json-schema.org/draft/",
        "https://react.dev/errors/",
        "http://[${",
    ];
    for (at, _) in script.match_indices("://") {
        let start = script[..at].rfind(|c: char| !c.is_ascii_alphabetic());
        let address = &script[start.map_or(0, |start| start + 1)..];
        let is_known = known.iter().any(|known| address.starts_with(known));
        assert!(is_known, "{:?}", address.get(..60));
    }

    let mut names: Vec<_> = others.iter().map(|(name, _)| name.as_str()).collect();
    names.sort_unstable();
    let expected = [
        "about.css",
        "about.html",
        "app.css",
        "icon.svg",
        "index.html",
        "setup.html",
    ];
    assert_eq!(names, expected.map(|name| format!("/{name}")));
    for (name, text) in &others {
        let count = usize::from(name == "/index.html" || name == "/setup.html");
        assert_eq!(text.matches(&element).count(), count, "{name}");
        let text = text
            .replace(&element, "")
            .replace("xmlns=\"http://www.w3.org/2000/svg\"", "");
        for unwanted in [
            "<script",
            "<style",
            "://",
            "javascript:",
            "style=",
            " onload=",
        ] {
            assert!(!text.contains(unwanted), "{unwanted} in {name}");
        }
    }
}
