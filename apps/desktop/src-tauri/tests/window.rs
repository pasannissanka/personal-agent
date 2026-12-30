//! The page of the app and the real hostd that HN_HOSTD names, through the real web view. Needs a screen, as tests/app.rs.
mod node;
mod web;

use hn_desktop::hostd::Client;
use node::{Data, Hostd};
use serde_json::{Value, json};
use tauri::AppHandle;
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
    ] {
        let empty = json!({ "status": status, "items": [], "more": false });
        assert_eq!(request(app, method, json!({})), empty);
    }
    // No model is set up here, and the page hears it.
    let question = json!({ "text": "A synthetic question", "typed": true });
    let refused = request(app, "ask", question);
    assert_eq!(refused["status"], "refused", "{refused}");
    assert_eq!(
        request(app, "stop", json!({})),
        json!({ "error": "not_allowed" })
    );
}

#[test]
#[ignore = "needs HN_HOSTD, the path of a built hostd"]
fn the_page_talks_to_the_real_hostd_and_to_the_next_one() {
    let data = Data::empty();
    with_page(data.0.clone(), move |app| {
        notice_is(app, "Your node is not running");
        let mut first = Hostd::start(&data);
        notice_is(app, "");
        answers(app);
        // As the tray does it.
        let stopped = async { Client::connect(&data.0).await?.stop().await };
        assert_eq!(tauri::async_runtime::block_on(stopped), Ok(()));
        assert!(first.0.wait().unwrap().success());
        notice_is(app, "Your node is not running");
        let _next = Hostd::start(&data);
        notice_is(app, "");
        answers(app);
    });
}
