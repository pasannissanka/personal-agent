//! TEMPORARY: opens the window many times and says what it holds when it stays blank. Goes before the review.
#[allow(dead_code)]
mod web;

use std::process::Command;
use std::time::{Duration, Instant};

use hn_desktop::{page, window};
use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};
use web::ask;

const DRAWN: &str = "document.querySelector('main h1')?.textContent";
const HOLDS: &str = "[location.href, document.readyState, document.title, performance.now(), \
                     document.documentElement?.outerHTML.slice(0, 300), document.body?.innerText.slice(0, 700)]";

fn drawn_in(app: &AppHandle, limit: u64) -> Option<Duration> {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(limit) {
        if !ask(app, "main", DRAWN).is_null() {
            return Some(start.elapsed());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    None
}

fn look(app: &AppHandle) {
    if let Some(time) = drawn_in(app, 12) {
        eprintln!("RESULT drawn {}", time.as_millis());
        return;
    }
    eprintln!("RESULT blank {}", ask(app, "main", HOLDS));
    eprintln!("later by itself: {:?}", drawn_in(app, 20));
    eprintln!("holds {}", ask(app, "main", HOLDS));
    ask(app, "main", "(location.reload(), true)");
    eprintln!("after a reload: {:?}", drawn_in(app, 10));
    eprintln!("holds {}", ask(app, "main", HOLDS));
    ask(
        app,
        "main",
        "(location.href = 'http://tauri.localhost/index.html', true)",
    );
    eprintln!("after going there again: {:?}", drawn_in(app, 10));
    eprintln!("holds {}", ask(app, "main", HOLDS));
}

#[test]
#[ignore = "one window, for the test below"]
fn one() {
    let start = Instant::now();
    let data = std::env::temp_dir().join(format!("hn-blank-{}", std::process::id()));
    let app = tauri::Builder::default()
        .any_thread()
        .invoke_handler(page::commands())
        .on_page_load(move |_, load| {
            eprintln!(
                "{} ms {:?} {}",
                start.elapsed().as_millis(),
                load.event(),
                load.url()
            );
        })
        .build(tauri::generate_context!())
        .unwrap();
    page::connect(app.handle(), Some(data.clone()), |code| eprintln!("{code}"));
    if std::env::var("HN_BLANK").as_deref() == Ok("plain") {
        // The same window without our browser arguments and the script, in a folder of its own.
        WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into()))
            .data_directory(std::env::temp_dir().join("hn-blank-plain"))
            .on_navigation(move |url| {
                eprintln!("{} ms goes to {url}", start.elapsed().as_millis());
                true
            })
            .build()
            .unwrap();
    } else {
        window::show(
            app.handle(),
            "main",
            "index.html",
            "Home Node",
            (960.0, 640.0),
        )
        .unwrap();
    }
    eprintln!("{} ms window made", start.elapsed().as_millis());
    let handle = app.handle().clone();
    let test = std::thread::spawn(move || {
        look(&handle);
        handle.exit(0);
    });
    app.run_return(|_, _| {});
    test.join().unwrap();
}

#[test]
fn many() {
    let times = std::env::var("HN_BLANK_TIMES").map_or(240, |times| times.parse().unwrap());
    let mut report = Vec::new();
    for kind in ["ours", "plain"] {
        let (mut blank, mut slowest, mut done) = (0, 0, 0);
        let start = Instant::now();
        for nth in 0..times {
            // The job has 30 minutes for everything.
            if start.elapsed() > Duration::from_secs(420) {
                break;
            }
            done += 1;
            let out = Command::new(std::env::current_exe().unwrap())
                .args(["one", "--exact", "--ignored", "--nocapture"])
                .env("HN_BLANK", kind)
                .output()
                .unwrap();
            let said = String::from_utf8_lossy(&out.stderr);
            match said.split_once("RESULT drawn ") {
                Some((_, time)) => {
                    let time: u32 = time.lines().next().unwrap().trim().parse().unwrap();
                    slowest = slowest.max(time);
                }
                None => {
                    blank += 1;
                    eprintln!("--- {kind} {nth} {}\n{said}", out.status);
                }
            }
        }
        report.push(format!(
            "{kind}: {blank} of {done} blank, slowest other {slowest} ms"
        ));
    }
    panic!("{report:#?}");
}
