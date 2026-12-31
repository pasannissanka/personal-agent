//! TEMPORARY: opens the window many times and says what it holds when it stays blank. Goes before the review.
#[allow(dead_code)]
mod web;

use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use hn_desktop::{page, window};
use tauri::AppHandle;
use web::ask;

const FOLDER: &str = "org.homenode.desktop";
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
    window::show(
        app.handle(),
        "main",
        "index.html",
        "Home Node",
        (960.0, 640.0),
    )
    .unwrap();
    eprintln!("{} ms window made", start.elapsed().as_millis());
    let handle = app.handle().clone();
    let test = std::thread::spawn(move || {
        look(&handle);
        handle.exit(0);
    });
    app.run_return(|_, _| {});
    test.join().unwrap();
}

fn browsers() -> bool {
    let list = Command::new("tasklist")
        .args(["/fi", "imagename eq msedgewebview2.exe", "/nh"])
        .output();
    list.is_ok_and(|list| String::from_utf8_lossy(&list.stdout).contains("msedgewebview2"))
}

/// Ends the open browser processes of the last window by waiting: the next window then starts a new one.
fn wait_for_the_end() -> Duration {
    let start = Instant::now();
    while browsers() && start.elapsed() < Duration::from_secs(20) {
        std::thread::sleep(Duration::from_millis(100));
    }
    start.elapsed()
}

/// All cores have more to do than they can.
fn load(stop: &Arc<AtomicBool>) {
    for _ in 0..2 * std::thread::available_parallelism().unwrap().get() {
        let stop = stop.clone();
        std::thread::spawn(move || while !stop.load(Ordering::Relaxed) {});
    }
}

#[test]
fn many() {
    let mut report = Vec::new();
    // Each a new browser: with the folder that is there, with a new folder, and on a busy machine.
    for kind in ["cold", "new", "busy"] {
        let stop = Arc::new(AtomicBool::new(false));
        if kind == "busy" {
            load(&stop);
        }
        let (mut blank, mut slowest, mut done, mut ending) = (0, 0, 0, 0);
        let start = Instant::now();
        // The job has 30 minutes for everything.
        while start.elapsed() < Duration::from_secs(limit()) {
            ending = ending.max(wait_for_the_end().as_millis());
            if kind == "new" && cfg!(windows) {
                let folder = std::env::var("LOCALAPPDATA").unwrap() + "/" + FOLDER;
                let removed = std::fs::remove_dir_all(folder + "/EBWebView");
                if done == 1 {
                    eprintln!("the folder: {removed:?}");
                }
            }
            done += 1;
            let out = Command::new(std::env::current_exe().unwrap())
                .args(["one", "--exact", "--ignored", "--nocapture"])
                .output()
                .unwrap();
            let said = String::from_utf8_lossy(&out.stderr);
            if done == 2 {
                eprintln!("--- a usual one, {kind}\n{said}");
            }
            match said.split_once("RESULT drawn ") {
                Some((_, time)) => {
                    let time: u32 = time.lines().next().unwrap().trim().parse().unwrap();
                    slowest = slowest.max(time);
                }
                None => {
                    blank += 1;
                    eprintln!("--- {kind} {done} {}\n{said}", out.status);
                }
            }
        }
        stop.store(true, Ordering::Relaxed);
        report.push(format!(
            "{kind}: {blank} of {done} blank, slowest other {slowest} ms, longest end {ending} ms"
        ));
    }
    panic!("{report:#?}");
}

fn limit() -> u64 {
    std::env::var("HN_BLANK_SECONDS").map_or(330, |seconds| seconds.parse().unwrap())
}
