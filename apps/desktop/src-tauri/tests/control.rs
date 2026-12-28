//! The tray controls a real hostd. Both tests start the app, of which only one can run, so they run one by one and only
//! when asked, on Linux with a screen and a session bus without a tray of its own.
#![cfg(target_os = "linux")]
mod support;

use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{Receiver, Sender, channel};

use hn_desktop::hostd::Client;
use support::tray::Tray;
use support::{App, WAIT};

const RUN_START: &str =
    include_str!("../../../../specs/fixtures/ipc-host-request/v2/valid/run-start.json");
const QUIET: &str = "Waiting for you: nothing";
const NOT_RUNNING: &str = "hostd: not running";
const RUNNING: &str = concat!("hostd: running, version ", env!("CARGO_PKG_VERSION"));

fn private_dir(name: &str) -> PathBuf {
    use std::os::unix::fs::DirBuilderExt;
    let dir = std::env::temp_dir().join(format!("hn-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
    dir
}

/// Stops the hostd of this directory, as `hn` could. An error says that there is none.
fn stop(data: &Path) -> bool {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build();
    let stop = async { Client::connect(data).await?.stop().await };
    runtime.unwrap().block_on(stop).is_ok()
}

/// Leaves no hostd behind when a test fails.
struct Data(PathBuf);

impl Drop for Data {
    fn drop(&mut self) {
        stop(&self.0);
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
#[ignore = "needs HN_HOSTD, the path of a built hostd"]
fn the_menu_starts_and_stops_hostd() {
    let hostd = std::env::var_os("HN_HOSTD").expect("HN_HOSTD names a hostd");
    let data = Data(private_dir("control"));
    // It does for this one unit what systemd does, and keeps its state in the folder.
    let path = support::path_with_systemctl(
        r#"[ "$1" = --user ] || exit 1
unit="$HN_DATA_DIR/unit"
case "$2" in
  show)
    echo LoadState=loaded
    if kill -0 "$(cat "$unit.pid" 2>/dev/null)" 2>/dev/null; then echo ActiveState=active; else echo ActiveState=inactive; fi
    echo "UnitFileState=$(cat "$unit.login" 2>/dev/null || echo disabled)"
    ;;
  start) "$HN_HOSTD" </dev/null >/dev/null 2>&1 & echo $! > "$unit.pid" ;;
  enable) echo enabled > "$unit.login" ;;
  disable) echo disabled > "$unit.login" ;;
esac"#,
    );
    let env = [
        ("PATH", path.as_os_str()),
        ("HN_HOSTD", &hostd),
        ("HN_NODE_KEY_PLACE", OsStr::new("file")),
    ];
    let tray = Tray::new();
    let mut app = App::start(&data.0, &env);
    let menu = tray.wait_for(&[NOT_RUNNING, "Start", "Start with my session"]);
    assert!(!menu.entry("Start with my session").checked);

    menu.click("Start");
    let menu = tray.wait_for(&[RUNNING, QUIET, "Start (it runs)", "Stop"]);
    let agents = menu.labels()[1];
    assert!(
        agents.starts_with("Agents: cannot start ("),
        "no jail here: {agents}"
    );

    menu.click("Start with my session");
    let until = std::time::Instant::now() + WAIT;
    while !tray.menu().entry("Start with my session").checked {
        assert!(
            std::time::Instant::now() < until,
            "the tick follows systemd"
        );
        std::thread::sleep(std::time::Duration::from_millis(100));
    }

    tray.menu().click("Stop now");
    tray.wait_for(&[NOT_RUNNING, "Start"]).click("Start");
    tray.wait_for(&[RUNNING]).click("Quit");
    assert!(app.end().success());
    assert!(stop(&data.0), "hostd goes on without the app");
}

/// A model that answers with this text, but only once it may. It tells when a question has arrived.
#[allow(clippy::disallowed_types)] // the side of the model, not of the app
fn model(answer: &str) -> (u16, Receiver<()>, Sender<()>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let message = serde_json::json!({ "role": "assistant", "content": answer });
    let body = serde_json::json!({
        "id": "chatcmpl-1", "object": "chat.completion", "created": 0, "model": "local:example-text",
        "choices": [{ "index": 0, "message": message, "finish_reason": "stop" }],
        "usage": { "prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15 }
    })
    .to_string();
    let (arrived, arrivals) = channel();
    let (allow, allowed) = channel();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = BufReader::new(stream.unwrap());
            let (mut length, mut line) = (0, String::new());
            while stream.read_line(&mut line).unwrap() > 2 {
                if let Some((name, value)) = line.split_once(':')
                    && name.eq_ignore_ascii_case("content-length")
                {
                    length = value.trim().parse().unwrap();
                }
                line.clear();
            }
            stream.read_exact(&mut vec![0; length]).unwrap();
            let _ = arrived.send(());
            // The other end is gone when the test is over.
            if allowed.recv().is_err() {
                return;
            }
            let length = body.len();
            let head = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {length}\r\nconnection: close\r\n\r\n"
            );
            let _ = stream.get_mut().write_all((head + &body).as_bytes());
        }
    });
    (port, arrivals, allow)
}

fn systemctl(words: &[&str]) -> String {
    let output = Command::new("systemctl")
        .arg("--user")
        .args(words)
        .output()
        .unwrap();
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

/// The unit runs with the data of the test as long as this lives.
struct Service {
    data: PathBuf,
    drop_in: PathBuf,
}

impl Service {
    fn new(port: u16) -> Service {
        let is = |question| systemctl(&[question, "homenode"]);
        let found = [is("is-active"), is("is-enabled")];
        assert_eq!(
            found,
            ["inactive", "disabled"],
            "this test would stop your own node"
        );
        let data = private_dir("service");
        let start: serde_json::Value = serde_json::from_str(RUN_START).unwrap();
        let mut routing = start["params"]["routing"].clone();
        let mut job = routing["jobs"]["main_agent"].clone();
        job["tier"] = "local".into();
        routing["jobs"]["main_agent"] = job.clone();
        routing["jobs"]["subagent_default"] = job;
        let settings = serde_json::json!({ "nodeKeyPlace": "file", "llamaServerPort": port });
        std::fs::write(data.join("model-routing.json"), routing.to_string()).unwrap();
        std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();

        let units = std::env::home_dir().unwrap().join(".config/systemd/user");
        let drop_in = units.join("homenode.service.d/tray-test.conf");
        std::fs::create_dir_all(drop_in.parent().unwrap()).unwrap();
        let text = format!("[Service]\nEnvironment=HN_DATA_DIR={}\n", data.display());
        std::fs::write(&drop_in, text).unwrap();
        systemctl(&["daemon-reload"]);
        Service { data, drop_in }
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        systemctl(&["disable", "--now", "homenode"]);
        let _ = std::fs::remove_file(&self.drop_in);
        systemctl(&["daemon-reload"]);
        let _ = std::fs::remove_dir_all(&self.data);
    }
}

#[test]
#[ignore = "needs the installed service (service/linux/install.sh) and a systemd user session"]
fn a_run_goes_on_and_finishes_when_the_tray_quits() {
    let (port, questions, allow) = model("The gym is at 15:30.");
    let service = Service::new(port);
    let tray = Tray::new();
    let mut app = App::start(&service.data, &[]);
    tray.wait_for(&[NOT_RUNNING, "Start", "Start with my session"])
        .click("Start");
    let menu = tray.wait_for(&[RUNNING, "Agents: can start"]);
    assert_eq!(systemctl(&["is-active", "homenode"]), "active");

    for (state, checked) in [("enabled", true), ("disabled", false)] {
        menu.click("Start with my session");
        let until = std::time::Instant::now() + WAIT;
        while tray.menu().entry("Start with my session").checked != checked
            || systemctl(&["is-enabled", "homenode"]) != state
        {
            assert!(std::time::Instant::now() < until, "not {state}");
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }

    let asking = Command::new("/usr/local/bin/hn")
        .args(["ask", "When is the gym?"])
        .env("HN_DATA_DIR", &service.data)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    questions
        .recv_timeout(WAIT)
        .expect("the agent asks the model");
    tray.menu().click("Quit");
    assert!(app.end().success());

    allow.send(()).unwrap();
    let output = asking.wait_with_output().unwrap();
    assert!(output.status.success());
    let answer = String::from_utf8(output.stdout).unwrap();
    assert_eq!(answer.trim(), "The gym is at 15:30.");
    assert_eq!(systemctl(&["is-active", "homenode"]), "active");
    // In order, so systemd does not start it again.
    assert!(stop(&service.data));
}
