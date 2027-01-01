//! The page of the app and the real hostd that HN_HOSTD names, through the real web view. Needs a screen, as tests/app.rs.
mod node;
mod web;

use hn_desktop::hostd::Client;
use node::{Data, Hostd};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};
use web::{ask, wait_for, with_page};

/// What the page gets for this request.
fn request(app: &AppHandle, method: &str, params: Value) -> Value {
    let request = json!({ "method": method, "params": params }).to_string();
    let invoke = format!(
        "(delete window.got, window.__TAURI_INTERNALS__.invoke('hostd', {{ request: {request:?} }})\
         .then((result) => {{ window.got = result }}, (error) => {{ window.got = {{ error }} }}), true)"
    );
    assert_eq!(ask(app, "main", &invoke), json!(true));
    wait_for(app, "main", "window.got ?? null")
}

fn notice_is(app: &AppHandle, start: &str) {
    let text = "document.querySelector('[role=status]')?.textContent";
    let is_there = if start.is_empty() {
        format!("{text} === '' || null")
    } else {
        format!("{text}?.startsWith('{start}') || null")
    };
    wait_for(app, "main", &is_there);
}

fn answers(app: &AppHandle) {
    let host = request(app, "status", json!({}));
    assert_eq!(host["status"], "host", "{host}");
    assert!(!host["host_version"].as_str().unwrap().is_empty());
    for (method, status) in [
        ("approval.list", "approvals"),
        ("question.list", "questions"),
        ("conversation.list", "conversations"),
        ("memory.list", "memory"),
    ] {
        let empty = json!({ "status": status, "items": [], "more": false });
        assert_eq!(request(app, method, json!({})), empty);
    }
    // The agents that come with this hostd.
    let agents = request(app, "object.list", json!({ "kind": "agent" }));
    assert_eq!(agents["status"], "objects", "{agents}");
    assert!(!agents["items"].as_array().unwrap().is_empty());
    // No model is set up here, and the page hears it.
    let question = json!({ "text": "A synthetic question", "typed": true });
    let refused = request(app, "ask", question);
    assert_eq!(refused["status"], "refused", "{refused}");
    assert_eq!(
        request(app, "stop", json!({})),
        json!({ "error": "not_allowed" })
    );
}

/// Of a node without records. Each list has its words for that, and only an answer of hostd brings them.
fn draws_today(app: &AppHandle) {
    let lists = json!([
        ["Plan", "Nothing is planned."],
        ["Shifts and appointments", "No shifts or appointments."],
        ["Open tasks", "Nothing to do."],
    ]);
    let drawn = format!(
        "{lists}.every(([title, empty]) =>\
           document.querySelector(`main [role=region][aria-label=\"${{title}}\"]`)?.textContent.includes(empty)) || null"
    );
    wait_for(app, "main", &drawn);
}

/// The page checks each agent whole, and shows none in part. So this fails when it does not know a field of them.
fn reads_the_agents_of_this_hostd(app: &AppHandle) {
    let open = "[...document.querySelectorAll('nav button')].find((one) => one.textContent === 'Settings').click()";
    ask(app, "main", &format!("({open}, true)"));
    let agents = "document.querySelector('main [role=region][aria-label=Agents]')?.textContent";
    let read = format!("{agents}?.includes('coordinator') ? {agents} : null");
    let text = wait_for(app, "main", &read);
    let text = text.as_str().unwrap();
    assert!(text.contains("May use these tools"), "{text}");
    assert!(!text.contains("cannot read"), "{text}");
}

/// Types into a field as the keyboard does.
fn fill(app: &AppHandle, label: &str, text: &str) {
    let script = format!(
        "((input) => {{ Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, {text:?}); \
         input.dispatchEvent(new Event('input', {{ bubbles: true }})); return true }})\
         (document.querySelector('input[aria-label=\"{label}\"]'))"
    );
    assert_eq!(ask(app, "setup", &script), json!(true), "{label}");
}

fn press(app: &AppHandle, label: &str) {
    let button = format!(
        "[...document.querySelectorAll('button, [role=checkbox]')]\
         .find((one) => (one.ariaLabel || one.textContent) === '{label}')"
    );
    wait_for(app, "setup", &format!("{button} ? true : null"));
    // A press right after something moved counts for nothing.
    std::thread::sleep(std::time::Duration::from_millis(700));
    assert_eq!(
        ask(app, "setup", &format!("({button}.click(), true)")),
        json!(true)
    );
}

fn setup_says(app: &AppHandle, text: &str) {
    let has = format!("document.body.textContent.includes({text:?}) || null");
    wait_for(app, "setup", &has);
}

/// Whether a file in this folder holds the text.
fn is_in_a_file(folder: &std::path::Path, text: &str) -> bool {
    std::fs::read_dir(folder).unwrap().any(|file| {
        let path = file.unwrap().path();
        if path.is_dir() {
            return is_in_a_file(&path, text);
        }
        let is_socket = path.file_name().is_some_and(|name| name == "hostd.sock");
        if is_socket {
            return false;
        }
        let bytes = match std::fs::read(&path) {
            // A temporary file of the database, which is gone again.
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return false,
            read => read.unwrap_or_else(|error| panic!("{path:?}: {error}")),
        };
        bytes
            .windows(text.len())
            .any(|part| part == text.as_bytes())
    })
}

/// From no setup to one, without a terminal and without a call to a provider: no budget allows one here.
fn c_21_the_small_window_changes_the_setup(app: &AppHandle, data: &std::path::Path) {
    let open = "(window.__TAURI_INTERNALS__.invoke('open_setup', {}), true)";
    assert_eq!(ask(app, "main", open), json!(true));
    wait_for(app, "main", "window.__TAURI_INTERNALS__ ? true : null");
    let until = std::time::Instant::now() + web::WAIT;
    while app.get_webview_window("setup").is_none() {
        assert!(std::time::Instant::now() < until, "no window");
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    setup_says(app, "No model is set up yet.");

    // Nobody listens at this port: the check fails, and there is still no setup.
    press(app, "Use a model on this computer");
    fill(app, "Name of the model", "synthetic-local");
    fill(app, "Port of the model server", "1");
    press(app, "Show what changes");
    setup_says(app, "goes to port 1 of this computer.");
    press(app, "Check and save");
    setup_says(app, "Nothing can be reached on port 1");
    let routing = |app: &AppHandle| request(app, "status", json!({}))["routing"].clone();
    assert_eq!(routing(app), Value::Null);

    press(app, "Back");
    press(app, "Use a model on this computer");
    press(app, "Use a cloud provider");
    for (label, text) in [
        ("A short name for the provider", "example-cloud"),
        ("Address of its API", "https://api.example.com/v1"),
        ("Model for everyday questions", "synthetic-small"),
        ("USD for a million input tokens", "1"),
        ("USD for a million output tokens", "5"),
    ] {
        fill(app, label, text);
    }
    press(app, "Show what changes");
    setup_says(app, "stays unchecked, because no budget allows a call.");
    let key = "synthetic-key-for-the-window";
    fill(app, "Key of example-cloud", key);
    press(app, "Save");
    setup_says(
        app,
        "The key of example-cloud is in the vault of your node.",
    );
    for window in ["main", "setup"] {
        let has = format!("document.documentElement.outerHTML.includes('{key}')");
        assert_eq!(ask(app, window, &has), json!(false));
    }
    assert!(!is_in_a_file(data, key));
    let now = routing(app).to_string();
    assert!(now.contains("example-cloud"), "{now}");
    // hostd knows the key, and gives nothing of it.
    press(app, "Change something");
    setup_says(app, "Replace the stored key");
}

#[test]
#[ignore = "needs HN_HOSTD, the path of a built hostd"]
fn the_page_talks_to_the_real_hostd_and_to_the_next_one() {
    let data = Data::empty();
    with_page(data.0.clone(), move |app| {
        notice_is(app, "Your node is not running");
        let mut first = Hostd::start(&data);
        notice_is(app, "");
        draws_today(app);
        reads_the_agents_of_this_hostd(app);
        answers(app);
        // As the tray does it.
        let stopped = async { Client::connect(&data.0).await?.stop().await };
        assert_eq!(tauri::async_runtime::block_on(stopped), Ok(()));
        assert!(first.0.wait().unwrap().success());
        notice_is(app, "Your node is not running");
        let _next = Hostd::start(&data);
        notice_is(app, "");
        answers(app);
        c_21_the_small_window_changes_the_setup(app, &data.0);
    });
}
