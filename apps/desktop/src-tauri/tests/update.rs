//! The updater with a key that the test makes and throws away (C-21, C-22). Needs a screen, as tests/app.rs. On Linux
//! only: Windows starts a test that links Tauri only with a manifest, which only the app gets. The check is the same code.
#![cfg(target_os = "linux")]
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use hn_desktop::update;
use ring::signature::{Ed25519KeyPair, KeyPair};
use serde_json::json;
use tauri::async_runtime::block_on;
use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_updater::Error;

const PACKAGE: &[u8] = b"a new version";
const OLD_PACKAGE: &[u8] = b"an old version";

/// A key in the format of minisign.
struct Key(Ed25519KeyPair);

impl Key {
    fn new() -> Key {
        let secret = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new()).unwrap();
        Key(Ed25519KeyPair::from_pkcs8(secret.as_ref()).unwrap())
    }

    fn public(&self) -> String {
        let key = [b"Ed", &[7; 8][..], self.0.public_key().as_ref()].concat();
        STANDARD.encode(format!(
            "untrusted comment: test\n{}\n",
            STANDARD.encode(key)
        ))
    }

    /// As the Tauri CLI signs. Its comment says the version, and is signed too.
    fn sign(&self, package: &[u8], comment: &str) -> String {
        let signature = self.0.sign(package);
        let line = STANDARD.encode([b"Ed", &[7; 8][..], signature.as_ref()].concat());
        let all = self
            .0
            .sign(&[signature.as_ref(), comment.as_bytes()].concat());
        let all = STANDARD.encode(all.as_ref());
        STANDARD.encode(format!(
            "untrusted comment: test\n{line}\ntrusted comment: {comment}\n{all}\n"
        ))
    }
}

type Files = Arc<Mutex<HashMap<&'static str, Vec<u8>>>>;

/// Serves these files on this machine, and gives its address.
#[allow(clippy::disallowed_types)] // the side of the server, not of the app
fn serve(files: Files) -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = BufReader::new(stream.unwrap());
            let mut request = String::new();
            while stream.read_line(&mut request).unwrap() > 2 {}
            let path = request.split(' ').nth(1).unwrap();
            let file = files.lock().unwrap().get(path).cloned();
            let status = if file.is_some() { 200 } else { 404 };
            let file = file.unwrap_or_default();
            let stream = stream.get_mut();
            let head = format!(
                "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                file.len()
            );
            let _ = stream.write_all(&[head.as_bytes(), &file].concat());
        }
    });
    address
}

struct Server {
    app: AppHandle,
    address: String,
    files: Files,
}

impl Server {
    fn announce(&self, version: &str, file: &str, signature: Option<&str>) {
        let mut release = json!({ "version": version, "url": format!("{}{file}", self.address) });
        if let Some(signature) = signature {
            release["signature"] = json!(signature);
        }
        let release = release.to_string().into_bytes();
        self.files.lock().unwrap().insert("/latest", release);
    }

    /// Why this announced file is refused after the user has said yes.
    fn refusal(&self, version: &str, file: &str, signature: &str) -> Error {
        self.announce(version, file, Some(signature));
        let found = block_on(update::look(&self.app, false)).expect("an answer");
        let found = found.expect("a newer version");
        block_on(update::install(&found)).expect_err("it is refused")
    }
}

fn c_22_it_takes_only_a_signed_newer_version(server: &Server, key: &Key) {
    let look = || block_on(update::look(&server.app, false));
    let good = key.sign(PACKAGE, "timestamp:1\tfile:new\tversion:1.2.0");

    // So that the refusals below mean something.
    server.announce("1.2.0", "/new", Some(&good));
    let found = look().unwrap().expect("a newer version");
    assert_eq!(found.version, "1.2.0");
    assert_eq!(block_on(found.download(|_, _| {}, || {})).unwrap(), PACKAGE);

    // A wrong signature: of another key, of another file, and with a comment that was changed later.
    let other = Key::new().sign(PACKAGE, "version:1.2.0");
    assert!(matches!(
        server.refusal("1.2.0", "/new", &other),
        Error::Minisign(_)
    ));
    assert!(matches!(
        server.refusal("1.2.0", "/old", &good),
        Error::Minisign(_)
    ));
    let text = String::from_utf8(STANDARD.decode(&good).unwrap()).unwrap();
    let changed = STANDARD.encode(text.replace("version:1.2.0", "version:1.3.0"));
    assert!(matches!(
        server.refusal("1.3.0", "/new", &changed),
        Error::Minisign(_)
    ));

    // No signature.
    server.announce("1.2.0", "/new", None);
    assert!(look().is_err());
    assert!(matches!(
        server.refusal("1.2.0", "/new", ""),
        Error::Minisign(_)
    ));

    // An older version, and the one that runs.
    let old = key.sign(OLD_PACKAGE, "timestamp:0\tfile:old\tversion:1.0.0");
    for version in ["1.0.0", "1.1.0", "1.1.0-rc.1"] {
        server.announce(version, "/old", Some(&old));
        assert!(look().unwrap().is_none(), "{version}");
    }

    // An old signed file that is announced as new, and one from before signatures named the version.
    assert!(matches!(
        server.refusal("1.2.0", "/old", &old),
        Error::SignedVersionMismatch { .. }
    ));
    let nameless = key.sign(OLD_PACKAGE, "timestamp:0\tfile:old");
    assert!(matches!(
        server.refusal("1.2.0", "/old", &nameless),
        Error::MissingSignedVersion
    ));

    // As the app looks: not over plain http.
    server.announce("1.2.0", "/new", Some(&good));
    let Err(Error::Reqwest(error)) = block_on(update::look(&server.app, true)) else {
        panic!("plain http is refused");
    };
    assert!(error.is_builder(), "{error:?}");
}

/// Asks for each command of the updater from the window of the app, and sends the answers as the title.
const ASK: &str = r#"
const ask = (command) => window.__TAURI_INTERNALS__.invoke(`plugin:updater|${command}`, { rid: 0 })
  .then(() => "done", (error) => String(error));
Promise.all(["check", "download", "install", "download_and_install"].map(ask))
  .then((answers) => { document.title = JSON.stringify(answers); });
"#;

fn open_window(app: &AppHandle, answers: Sender<Vec<String>>) {
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .on_document_title_changed(move |_, title| {
            if let Ok(title) = serde_json::from_str(&title) {
                let _ = answers.send(title);
            }
        })
        .on_page_load(|window, _| window.eval(ASK).unwrap())
        .build()
        .unwrap();
}

// One test: a program has one Tauri app.
#[test]
fn c_22_the_updater_refuses_what_is_not_signed_and_newer_and_every_page() {
    let key = Key::new();
    let files = Files::default();
    files.lock().unwrap().insert("/new", PACKAGE.to_vec());
    files.lock().unwrap().insert("/old", OLD_PACKAGE.to_vec());
    let address = serve(files.clone());

    // The settings of the app, with the key and the address that they lack.
    let mut context = tauri::generate_context!();
    // Nothing was merged over the file that tests/config.rs checks.
    let file: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let merged = serde_json::to_value(context.config()).unwrap();
    assert_eq!(merged["plugins"], file["plugins"]);
    let security = |config: &serde_json::Value| config["app"]["security"]["capabilities"].clone();
    assert_eq!(security(&merged), security(&file));

    let settings = context.config_mut().plugins.0.get_mut("updater").unwrap();
    settings["pubkey"] = json!(key.public());
    settings["endpoints"] = json!([format!("{address}/latest")]);
    context.package_info_mut().version = "1.1.0".parse().unwrap();

    let app = tauri::Builder::default()
        .any_thread()
        .plugin(update::plugin())
        .build(context)
        .unwrap();
    let server = Server {
        app: app.handle().clone(),
        address,
        files,
    };
    c_22_it_takes_only_a_signed_newer_version(&server, &key);

    let (send, answers) = channel();
    open_window(app.handle(), send);
    let handle = app.handle().clone();
    let asked = std::thread::spawn(move || {
        let answers = answers.recv_timeout(Duration::from_secs(60));
        handle.exit(0);
        answers.expect("the page has asked")
    });
    app.run_return(|_, _| {});
    let answers = asked.join().unwrap();
    assert_eq!(answers.len(), 4);
    for answer in answers {
        assert!(answer.contains("not allowed"), "{answer}");
    }
}
