//! The page of apps/client in the real web view: WebKitGTK on Linux, WebView2 on Windows. Needs a screen, as
//! tests/app.rs. The page can tell the app nothing (C-15), so the test asks it from the outside, as a debugger would.
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use hn_desktop::window;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

const WAIT: Duration = Duration::from_secs(60);

/// What this expression gives in the page of the window. Null too while the page still loads.
fn ask(app: &AppHandle, window: &str, expression: &str) -> Value {
    let (send, answer) = channel();
    let window = app.get_webview_window(window).expect("a window");
    // As text, because the web views differ in what else they give back. An error is an answer too.
    let script = format!(
        "(() => {{ try {{ return JSON.stringify({expression}) ?? 'null' }} \
         catch (error) {{ return JSON.stringify(String(error)) }} }})()"
    );
    window
        .eval_with_callback(script, move |answer| {
            let _ = send.send(answer);
        })
        .expect("a script");
    let answer = match answer.recv_timeout(WAIT) {
        Err(RecvTimeoutError::Timeout) => panic!("no answer to {expression}"),
        answer => answer.unwrap_or_default(),
    };
    let text: String = serde_json::from_str(&answer).unwrap_or(answer);
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

/// Asks until the answer is not null.
fn wait_for(app: &AppHandle, window: &str, expression: &str) -> Value {
    let until = Instant::now() + WAIT;
    loop {
        let answer = ask(app, window, expression);
        if !answer.is_null() {
            return answer;
        }
        assert!(Instant::now() < until, "{expression}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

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

fn opens_a_place(app: &AppHandle) {
    ask(
        app,
        "main",
        "document.querySelectorAll('nav button')[2].click()",
    );
    let open = "document.querySelector('main h1').textContent === 'Approvals' || null";
    wait_for(app, "main", open);
    let current = "document.querySelector('[aria-current=page]').textContent";
    assert_eq!(ask(app, "main", current), json!("Approvals"));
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
  put("command", window.__TAURI_INTERNALS__.invoke("plugin:event|listen", { event: "a", target: { kind: "Any" }, handler: 0 }));
  return true;
})()
"#;

fn c_15_the_page_loads_and_runs_nothing_else(app: &AppHandle) {
    let own = "performance.getEntriesByType('resource').every(({ name }) => name.startsWith(location.origin + '/'))";
    assert_eq!(ask(app, "main", own), json!(true));
    // It would hear of anything that gets out.
    #[allow(clippy::disallowed_types)] // the side of the server, not of the app
    let outside = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", outside.local_addr().unwrap());
    let tries = TRIES.trim().replace("OUTSIDE", &address);
    assert_eq!(ask(app, "main", &tries), json!(true));
    let done = "Object.keys(window.tries).length === 9 ? window.tries : null";
    let mut tries = wait_for(app, "main", done);
    outside.set_nonblocking(true).unwrap();
    assert!(outside.accept().is_err(), "a request got out");
    // The page can still ask the app for nothing.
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

// One test: a program has one Tauri app.
#[test]
fn c_15_the_page_works_in_the_real_web_view_and_nothing_else_does() {
    let app = tauri::Builder::default()
        .any_thread()
        .build(tauri::generate_context!())
        .unwrap();
    window::show(
        app.handle(),
        "main",
        "index.html",
        "Home Node",
        (960.0, 640.0),
    )
    .unwrap();
    let handle = app.handle().clone();
    let test = std::thread::spawn(move || {
        let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            is_laid_out(&handle);
            opens_a_place(&handle);
            c_15_the_page_loads_and_runs_nothing_else(&handle);
            about_is_laid_out(&handle);
        }));
        handle.exit(0);
        checked
    });
    app.run_return(|_, _| {});
    if let Err(panic) = test.join().unwrap() {
        std::panic::resume_unwind(panic);
    }
}
