//! The real page in the real web view, with the app around it. It is asked from the outside, as a debugger would.
use std::path::PathBuf;
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use hn_desktop::{page, window};
use serde_json::Value;
use tauri::{AppHandle, Manager};

pub const WAIT: Duration = Duration::from_secs(60);

/// What this expression gives in the page of the window. Null too while the page still loads.
pub fn ask(app: &AppHandle, window: &str, expression: &str) -> Value {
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

/// The address and the text, in which a web view also says why it could not load. Then whether the scripts of Tauri and
/// of the page have run.
const WHAT_IT_HOLDS: &str = "[location.href, document.readyState, document.title, \
     document.body?.innerText.slice(0, 500), typeof window.__TAURI_INTERNALS__, \
     document.getElementById('root')?.childElementCount]";

/// Asks until the answer is not null.
pub fn wait_for(app: &AppHandle, window: &str, expression: &str) -> Value {
    let until = Instant::now() + WAIT;
    loop {
        let answer = ask(app, window, expression);
        if !answer.is_null() {
            return answer;
        }
        if Instant::now() >= until {
            // On Windows the page has stayed away twice, and nobody knows why.
            // Each line at once, because `ask` itself gives up when the web view does not answer.
            eprintln!("never came: {expression}");
            eprintln!("the page: {}", ask(app, window, WHAT_IT_HOLDS));
            ask(app, window, "(location.reload(), true)");
            std::thread::sleep(Duration::from_secs(5));
            eprintln!("after a reload: {}", ask(app, window, WHAT_IT_HOLDS));
            panic!("{expression}");
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Starts the app as main.rs does, but without a tray, and runs the test beside it. A program has one Tauri app, so a
/// file has one such test.
pub fn with_page(data_dir: PathBuf, test: impl FnOnce(&AppHandle) + Send + 'static) {
    let app = tauri::Builder::default()
        .any_thread()
        .invoke_handler(page::commands())
        .build(tauri::generate_context!())
        .unwrap();
    page::connect(app.handle(), Some(data_dir), |code| eprintln!("{code}"));
    let size = (960.0, 640.0);
    window::show(app.handle(), "main", "index.html", "Home Node", size).unwrap();
    let handle = app.handle().clone();
    let test = std::thread::spawn(move || {
        let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| test(&handle)));
        handle.exit(0);
        checked
    });
    app.run_return(|_, _| {});
    if let Err(panic) = test.join().unwrap() {
        std::panic::resume_unwind(panic);
    }
}
