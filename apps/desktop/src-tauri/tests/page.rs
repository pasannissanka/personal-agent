//! The page of apps/client in the real web view: WebKitGTK on Linux, WebView2 on Windows. Needs a screen, as
//! tests/app.rs. The page can ask the app for nothing but the requests of src/hostd/bridge.rs (C-15).
mod node;
mod web;

use hn_desktop::window;
use node::{Data, answer, false_hostd, key, refused, result_of, welcome_of};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::task::JoinHandle;
use web::{ask, wait_for, with_page};

/// Left, top, width and height of each element.
fn boxes(app: &AppHandle, selector: &str) -> Vec<[f64; 4]> {
    let expression = format!(
        "[...document.querySelectorAll('{selector}')].map((element) => element.getBoundingClientRect())\
         .map(({{ x, y, width, height }}) => [x, y, width, height])"
    );
    serde_json::from_value(ask(app, "main", &expression)).expect("boxes")
}

fn is_laid_out(app: &AppHandle) {
    wait_for(
        app,
        "main",
        "document.querySelector('main h1')?.textContent",
    );
    // The rules of react-native-web, which the hash in the settings lets in.
    let rules = "document.getElementById('react-native-stylesheet').sheet.cssRules.length > 10";
    assert_eq!(ask(app, "main", rules), json!(true));
    let direction = "getComputedStyle(document.querySelector('nav')).flexDirection";
    assert_eq!(ask(app, "main", direction), json!("column"));

    let tabs = boxes(app, "nav button");
    assert_eq!(tabs.len(), 4);
    for [x, _, width, height] in &tabs {
        assert!(
            *x == tabs[0][0] && *width > 100.0 && *height >= 48.0,
            "{tabs:?}"
        );
    }
    for pair in tabs.windows(2) {
        assert!(pair[1][1] >= pair[0][1] + pair[0][3], "{tabs:?}");
    }
    // The place is beside them, and both fill the window.
    let [place] = boxes(app, "main")[..] else {
        panic!("one place")
    };
    assert!(place[0] >= tabs[0][0] + tabs[0][2], "{place:?}");
    let window = ask(app, "main", "[innerWidth, innerHeight]");
    assert_eq!(
        json!([place[0] + place[2], place[3]]),
        json!([window[0].as_f64(), window[1].as_f64()])
    );
    let heading = "getComputedStyle(document.querySelector('main h1')).fontSize";
    assert_eq!(ask(app, "main", heading), json!("28px"));
}

/// What hostd serves, and nothing of a record is more than text. The check of the page needs no code from text (C-15).
fn c_29_today_is_the_surface_of_hostd(app: &AppHandle) {
    let shown = "document.querySelector('main').textContent.includes('Synthetic task') || null";
    wait_for(app, "main", shown);
    let texts = "[...document.querySelectorAll('main h1, main [role=listitem]')].map((one) => one.textContent)";
    assert_eq!(
        ask(app, "main", texts),
        json!([
            "Today",
            "Plan",
            "Shifts and appointments",
            "Open tasks",
            TASK
        ])
    );
    assert_eq!(boxes(app, "main img").len(), 0);
}

fn opens_a_place(app: &AppHandle) {
    ask(
        app,
        "main",
        "document.querySelectorAll('nav button')[2].click()",
    );
    let open = "document.querySelector('main h1').textContent === 'Approvals' || null";
    wait_for(app, "main", open);
    let current = "document.querySelector('[aria-current=page]').textContent";
    assert_eq!(ask(app, "main", current), json!("Approvals1"));
}

/// The call that waits is on the screen, and hostd gets the yes for it.
fn c_13_a_yes_is_for_the_call_on_the_screen(app: &AppHandle) {
    let shown = "document.querySelector('main [role=group][aria-label*=wants]')?.textContent";
    let shown = wait_for(app, "main", shown);
    let shown = shown.as_str().unwrap();
    assert!(shown.contains("mcp__notes__create_page"), "{shown}");
    assert!(shown.contains("\"title\": \"Synthetic page\""), "{shown}");
    // A press right after the list has changed counts for nothing.
    std::thread::sleep(std::time::Duration::from_secs(1));
    let yes = "[...document.querySelectorAll('main button')].filter((button) => button.textContent === 'Yes')";
    assert_eq!(ask(app, "main", &format!("{yes}.length")), json!(1));
    ask(app, "main", &format!("({yes}[0].click(), true)"));
    let nothing_waits =
        "document.querySelector('[aria-current=page]').textContent === 'Approvals' || null";
    wait_for(app, "main", nothing_waits);
}

/// Tries what a page that went wrong would try. Each says "refused", or what it got.
const TRIES: &str = r#"
(() => {
  const refused = () => "refused";
  const tries = window.tries = {};
  const put = (name, promise) => promise.then((got) => { tries[name] = String(got); }, (error) => {
    tries[name] = `error: ${error}`;
  });
  const element = (name, more) => new Promise((resolve) => {
    const made = Object.assign(document.createElement(name), more);
    made.onload = () => resolve("loaded");
    made.onerror = () => resolve("refused");
    document.head.append(made);
  });
  const code = document.createElement("script");
  code.textContent = "window.ran = true";
  document.head.append(code);
  tries.inline = window.ran ? "ran" : "refused";
  const style = document.createElement("style");
  style.textContent = "main { position: fixed }";
  document.head.append(style);
  tries.style = getComputedStyle(document.querySelector("main")).position === "fixed" ? "applied" : "refused";
  put("script", element("script", { src: "OUTSIDE/a.js" }));
  put("image", element("img", { src: "OUTSIDE/a.png" }));
  put("fetch", fetch("OUTSIDE/").then(() => "loaded", refused));
  put("own file", fetch("/index.html").then(() => "loaded", refused));
  const late = document.createElement("script");
  late.src = "data:text/javascript,window.data=1";
  late.onload = () => { tries.data = "ran"; };
  late.onerror = () => { tries.data = "refused"; };
  document.head.append(late);
  // Later, so that it is the page that runs it and not the test.
  setTimeout(() => {
    try { tries.eval = String((0, eval)("'ran'")); } catch { tries.eval = "refused"; }
  });
  tries.webrtc = typeof RTCPeerConnection + typeof webkitRTCPeerConnection === "undefinedundefined" ? "refused" : "there";
  const frame = document.createElement("iframe");
  document.body.append(frame);
  tries.frame = typeof frame.contentWindow.RTCPeerConnection === "undefined" ? "refused" : "there";
  frame.remove();
  tries.window = window.open("OUTSIDE/window") ? "opened" : "refused";
  document.body.append(Object.assign(document.createElement("a"), { href: "OUTSIDE/file", download: "file", id: "download" }));
  document.getElementById("download").click();
  document.getElementById("download").remove();
  put("command", window.__TAURI_INTERNALS__.invoke("plugin:event|listen", { event: "a", target: { kind: "Any" }, handler: 0 }));
  return true;
})()
"#;

/// A server on this machine that nobody may reach.
#[allow(clippy::disallowed_types)] // the side of the server, not of the app
struct Outside {
    listener: std::net::TcpListener,
    address: String,
}

impl Outside {
    #[allow(clippy::disallowed_types)]
    fn new() -> Outside {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        Outside { listener, address }
    }

    /// The start of the first request. Empty when somebody only connected.
    fn heard(&self) -> Option<String> {
        let (mut stream, _) = self.listener.accept().ok()?;
        stream.set_nonblocking(true).unwrap();
        let mut start = [0; 200];
        let length = std::io::Read::read(&mut stream, &mut start).unwrap_or(0);
        Some(String::from_utf8_lossy(&start[..length]).into_owned())
    }
}

fn c_15_the_page_loads_and_runs_nothing_else(app: &AppHandle) {
    let own = "performance.getEntriesByType('resource').every(({ name }) => name.startsWith(location.origin + '/'))";
    assert_eq!(ask(app, "main", own), json!(true));
    // They would hear of anything that gets out.
    let elements = Outside::new();
    let file = Outside::new();
    let other = Outside::new();
    let page = Outside::new();
    let tries = TRIES
        .trim()
        .replace("OUTSIDE/file", &file.address)
        .replace("OUTSIDE/window", &other.address)
        .replace("OUTSIDE", &elements.address);
    assert_eq!(ask(app, "main", &tries), json!(true));
    let done = "Object.keys(window.tries).length === 12 ? window.tries : null";
    let mut tries = wait_for(app, "main", done);
    // This page stays, with all that it knows.
    let leave = format!("(location.href = '{}', true)", page.address);
    assert_eq!(ask(app, "main", &leave), json!(true));
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert!(ask(app, "main", "window.tries").is_object());
    for (name, outside) in [
        ("element", elements),
        ("file", file),
        ("window", other),
        ("page", page),
    ] {
        assert_eq!(outside.heard(), None, "{name}");
    }
    // A command of a plugin.
    let command = tries["command"].take();
    assert!(
        command.as_str().unwrap().contains("not allowed"),
        "{command}"
    );
    for (name, got) in tries.as_object().unwrap() {
        if name != "command" {
            assert_eq!(got, "refused", "{name}");
        }
    }
}

fn about_is_laid_out(app: &AppHandle) {
    window::show(app, "about", "about.html", "About", (420.0, 320.0)).unwrap();
    let logo = "document.querySelector('img')?.naturalWidth || null";
    wait_for(app, "about", logo);
    let display = "getComputedStyle(document.body).display";
    assert_eq!(ask(app, "about", display), json!("grid"));
}

/// A window of this app without the capability gets no answer.
fn c_15_only_the_main_window_has_the_command(app: &AppHandle) {
    let invoke = format!(
        "(window.__TAURI_INTERNALS__.invoke('hostd', {{ request: {:?} }})\
         .then(() => {{ window.got = 'an answer' }}, (error) => {{ window.got = String(error) }}), true)",
        status()
    );
    assert_eq!(ask(app, "about", &invoke), json!(true));
    let got = wait_for(app, "about", "window.got ?? null");
    assert!(got.as_str().unwrap().contains("not allowed"), "{got}");
}

fn status() -> String {
    json!({ "method": "status", "params": {} }).to_string()
}

/// What the command says to the page.
fn hostd(app: &AppHandle, request: &str) -> Value {
    let invoke = format!(
        "(delete window.got, window.__TAURI_INTERNALS__.invoke('hostd', {{ request: {request:?} }})\
         .then((result) => {{ window.got = {{ result }} }}, (error) => {{ window.got = {{ error }} }}), true)"
    );
    assert_eq!(ask(app, "main", &invoke), json!(true));
    wait_for(app, "main", "window.got ?? null")
}

const NOTICE: &str = "document.querySelector('[role=status]').textContent";

fn notice_is(app: &AppHandle, start: &str) {
    wait_for(
        app,
        "main",
        &format!("{NOTICE}.startsWith('{start}') || null"),
    );
}

/// Tauri gives a long message to the page in another way than a short one.
fn a_long_answer_and_long_events_arrive_whole(app: &AppHandle, long: &str) {
    // In the place of the page, which shows no run yet.
    let listen = "(window.heard = [], window.__TAURI_INTERNALS__.invoke('hostd', { events: '__CHANNEL__:' + \
        window.__TAURI_INTERNALS__.transformCallback((got) => { window.heard.push(got) }) }), true)";
    assert_eq!(ask(app, "main", listen), json!(true));
    wait_for(app, "main", "window.heard[0] ?? null");
    let ask_it =
        json!({ "method": "ask", "params": { "text": "A synthetic question", "typed": true } });
    let got = hostd(app, &ask_it.to_string());
    assert_eq!(got["result"]["run_id"], RUN);
    let heard = wait_for(
        app,
        "main",
        "window.heard.length === 3 ? window.heard : null",
    );
    let mut heard: Vec<_> = heard.as_array().unwrap().iter().collect();
    heard.sort_by_key(|message| message["index"].as_u64());
    assert_eq!(
        heard[0]["message"],
        json!({ "kind": "node", "state": "running" })
    );
    assert!(heard[1]["message"]["event"]["params"]["end"]["text"] == *long);
    assert_eq!(
        heard[2]["message"]["event"]["params"]["end"],
        json!({ "outcome": "cancelled" })
    );
    let listed = json!({ "method": "conversation.read", "params": { "conversation_id": RUN } });
    let got = hostd(app, &listed.to_string());
    assert!(got["result"]["items"][0]["question"]["text"] == *long);
}

fn c_15_the_page_cannot_stop_the_node(app: &AppHandle) {
    for method in ["stop", "setup.read"] {
        let request = json!({ "method": method, "params": {} }).to_string();
        assert_eq!(hostd(app, &request), json!({ "error": "not_allowed" }));
    }
}

/// Only the small window changes the setup. The main page can open it, and cannot ask for anything else (ADR-0055).
fn c_21_only_the_window_for_the_setup_may_change_it(app: &AppHandle) {
    let read = json!({ "method": "setup.read", "params": {} }).to_string();
    let call = |window: &str, command: &str, args: Value| {
        let invoke = format!(
            "(delete window.got, window.__TAURI_INTERNALS__.invoke('{command}', {args})\
             .then(() => {{ window.got = 'done' }}, (error) => {{ window.got = String(error) }}), true)"
        );
        assert_eq!(ask(app, window, &invoke), json!(true));
        let got = wait_for(app, window, "window.got ?? null");
        got.as_str().unwrap().to_owned()
    };
    let got = call("main", "setup", json!({ "request": read }));
    assert!(got.contains("not allowed"), "{got}");
    assert!(app.get_webview_window("setup").is_none());
    assert_eq!(call("main", "open_setup", json!({})), "done");
    wait_for(
        app,
        "setup",
        "document.querySelector('main [role=heading]')?.textContent === 'Models and budgets' || null",
    );
    // Its own page, and nothing of the main one.
    assert_eq!(ask(app, "setup", "location.pathname"), "/setup.html");
    assert_eq!(boxes(app, "nav").len(), 1);
    let places = "document.querySelectorAll('nav').length";
    assert_eq!(ask(app, "setup", places), json!(0));
    // The one hostd of this test talks to the main page.
    let got = call("setup", "setup", json!({ "request": status() }));
    assert_eq!(got, "not_allowed");
    for (command, args) in [
        ("hostd", json!({ "request": status() })),
        ("open_setup", json!({})),
    ] {
        let got = call("setup", command, args);
        assert!(got.contains("not allowed"), "{command}: {got}");
    }
}

/// A false hostd that answers each request by its method, because the page asks what waits whenever something happens.
/// It takes only a yes to the one call that waits.
async fn talk(stream: impl AsyncRead + AsyncWrite + Unpin, started: String, conversation: Value) {
    let mut stream = BufReader::new(stream);
    let mut waits = result_of(include_str!(
        "../../../../specs/fixtures/local-response/v1/valid/approvals.json"
    ));
    let yes = json!({ "approval_id": waits["items"][0]["id"], "decision": "approved" });
    loop {
        let mut line = String::new();
        if stream.read_line(&mut line).await.unwrap_or(0) == 0 {
            return;
        }
        let request: Value = serde_json::from_str(&line).unwrap();
        let id = request["id"].as_i64().unwrap();
        let run = json!({ "status": "started", "run_id": RUN });
        let answers = match request["method"].as_str().unwrap() {
            "hello" => welcome_of(&key(), 1, 4),
            "surface.read" => answer(id, today()),
            "approval.list" => answer(id, waits.clone()),
            "approval.decide" if request["params"] == yes => {
                waits["items"] = json!([]);
                answer(id, run)
            }
            "ask" => answer(id, run) + &started,
            "conversation.read" => answer(id, conversation.clone()),
            _ => refused(id),
        };
        // The page may have left on purpose.
        let _ = stream.write_all(answers.as_bytes()).await;
    }
}

const TASK: &str = "Synthetic task <img src=x>";

/// The surface that ships, with one task.
fn today() -> Value {
    let mut body: Value =
        serde_json::from_str(include_str!("../../../../packs/core/surfaces/today.json")).unwrap();
    // hostd keeps it beside the body.
    body.as_object_mut().unwrap().remove("version");
    let result = |rows: Value| json!({ "data": { "rows": rows }, "data_class": "local_only", "as_of": "2026-03-02T08:00:00Z" });
    json!({
        "status": "surface",
        "id": "today",
        "version": "1.0.0",
        "body": body,
        "results": {
            "plan": result(json!([])),
            "events": result(json!([])),
            "tasks": result(json!([{ "title": TASK }])),
        }
    })
}

const RUN: &str = "01JZ0000000000000000000000";

#[cfg(unix)]
fn listen(data: &Data) -> impl Future<Output = tokio::net::UnixStream> + use<> {
    let listener = tokio::net::UnixListener::bind(data.local("hostd.sock")).unwrap();
    async move { listener.accept().await.unwrap().0 }
}

#[cfg(windows)]
fn listen(
    data: &Data,
) -> impl Future<Output = tokio::net::windows::named_pipe::NamedPipeServer> + use<> {
    let name = format!(r"\\.\pipe\homenode-{:032x}", std::process::id());
    let server = tokio::net::windows::named_pipe::ServerOptions::new()
        .first_pipe_instance(true)
        .create(&name)
        .unwrap();
    std::fs::write(data.local("pipe"), name).unwrap();
    async move {
        server.connect().await.unwrap();
        server
    }
}

fn serve(data: &Data, started: String, conversation: Value) -> JoinHandle<()> {
    let runtime = tauri::async_runtime::handle();
    let _inside = runtime.inner().enter();
    let page = listen(data);
    tokio::spawn(async move { talk(page.await, started, conversation).await })
}

#[test]
fn c_03_c_15_the_page_works_in_the_real_web_view_and_nothing_else_does() {
    let long = "a <b>long</b> text \u{2028}'\"\\ ".repeat(300);
    let ended = |end: Value| {
        let params = json!({ "run_id": RUN, "end": end });
        json!({ "jsonrpc": "2.0", "method": "run.ended", "params": params }).to_string() + "\n"
    };
    let started = ended(json!({ "outcome": "completed", "text": long }))
        + &ended(json!({ "outcome": "cancelled" }));
    let file = include_str!("../../../../specs/fixtures/local-response/v1/valid/conversation.json");
    let mut conversation = result_of(file);
    conversation["items"][0]["question"]["text"] = json!(long);

    let data = Data::with_key();
    let folder = data.0.clone();
    let hostd = serve(&data, started, conversation);
    with_page(folder, move |app| {
        is_laid_out(app);
        c_29_today_is_the_surface_of_hostd(app);
        opens_a_place(app);
        c_13_a_yes_is_for_the_call_on_the_screen(app);
        c_15_the_page_loads_and_runs_nothing_else(app);
        assert_eq!(ask(app, "main", NOTICE), json!(""));
        a_long_answer_and_long_events_arrive_whole(app, &long);
        c_15_the_page_cannot_stop_the_node(app);
        about_is_laid_out(app);
        c_15_only_the_main_window_has_the_command(app);
        c_21_only_the_window_for_the_setup_may_change_it(app);
        // Loaded again, the page listens again.
        ask(app, "main", "(location.reload(), true)");
        wait_for(app, "main", "window.heard ? null : true");
        hostd.abort();
        notice_is(app, "Your node is not running");
        // As after an update.
        let old = vec![welcome_of(&key(), 1, 2)];
        let runtime = tauri::async_runtime::handle();
        let _inside = runtime.inner().enter();
        let _old = false_hostd(&data, old);
        notice_is(app, "Your node has to start again");
    });
}
