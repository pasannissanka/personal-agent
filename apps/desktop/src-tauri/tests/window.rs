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
    });
}
