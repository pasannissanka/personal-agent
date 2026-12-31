//! The exit of step A4: a user plans their days in the window of the app, with the installed hostd, agentd and engined
//! in the real jail. Only the model is a script (e2e/src/plan-my-days.ts). Needs a screen, as tests/app.rs.
//!
//! The test drives the page from inside this program. The app itself has no port and no switch for that (C-03, C-15).
#![cfg(all(target_os = "linux", feature = "app"))]
mod support;
mod web;

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use serde_json::{Value, json};
use support::service::{Service, systemctl};
use tauri::AppHandle;
use web::{wait_for, with_page};

const HN: &str = "/usr/local/bin/hn";

fn repo(path: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .join(path)
}

struct Model(Child);

impl Model {
    /// Also sets the node up to use it.
    fn start(data: &Path) -> Model {
        let mut model = Command::new("bun")
            .arg(repo("e2e/src/plan-my-days.ts"))
            .arg(data)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .expect("bun is installed");
        let output = model.stdout.take().unwrap();
        let model = Model(model);
        let mut line = String::new();
        BufReader::new(output).read_line(&mut line).unwrap();
        assert_eq!(line, "ready\n");
        model
    }
}

impl Drop for Model {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// No build brings the day planner, so the user adds it.
fn add_the_day_planner(data: &Path) {
    let mut adding = Command::new(HN)
        .args(["agents", "add"])
        .arg(repo("specs/fixtures/packs/day-planner.agent.json"))
        .env("HN_DATA_DIR", data)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    adding.stdin.take().unwrap().write_all(b"yes\n").unwrap();
    assert!(adding.wait().unwrap().success());
}

struct Page<'a>(&'a AppHandle);

impl Page<'_> {
    fn shows(&self, text: &str) {
        let text = json!(text);
        let shown = format!("document.querySelector('main')?.textContent.includes({text}) || null");
        wait_for(self.0, "main", &shown);
    }

    fn press(&self, label: &str) {
        let label = json!(label);
        // The number of calls that wait can stand behind the name of a place.
        let pressed = format!(
            "(() => {{ const button = [...document.querySelectorAll('button')].find((one) =>\
               one.textContent.replace(/\\d+$/, '') === {label} && one.getAttribute('aria-disabled') !== 'true');\
               button?.click(); return button ? true : null }})()"
        );
        wait_for(self.0, "main", &pressed);
    }

    /// Types it, and sends it.
    fn asks(&self, question: &str) {
        self.press("Ask");
        let typed = format!(
            "(() => {{ const field = document.querySelector('textarea[aria-label=\"Your question\"]');\
               if (!field) return null;\
               Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, {});\
               field.dispatchEvent(new Event('input', {{ bubbles: true }})); return true }})()",
            json!(question)
        );
        wait_for(self.0, "main", &typed);
        self.press("Send");
        self.shows("waits for your approval");
    }

    /// Says yes to the one call that waits, once it shows this.
    fn approves(&self, text: &str) {
        self.press("Approvals");
        self.shows(text);
        // A press right after the list has changed counts for nothing.
        std::thread::sleep(Duration::from_secs(1));
        self.press("Yes");
        let nothing_waits =
            "document.querySelector('[aria-current=page]').textContent === 'Approvals' || null";
        wait_for(self.0, "main", nothing_waits);
    }

    /// The lines of Today under this heading, each as its times and its words.
    fn lines(&self, heading: &str) -> Vec<Value> {
        let heading = json!(heading);
        let lines = format!(
            "(() => {{ const list = [...document.querySelectorAll('main [role=list]')]\
               .find((one) => one.getAttribute('aria-label') === {heading});\
               const lines = [...(list?.querySelectorAll('[role=listitem]') ?? [])].map((one) => one.textContent);\
               return lines.length ? lines : null }})()"
        );
        wait_for(self.0, "main", &lines).as_array().unwrap().clone()
    }
}

fn plans_the_days(app: &AppHandle) {
    let page = Page(app);
    page.shows("Nothing is planned.");

    page.asks("I work today from 9 to 15 and tomorrow from 14 to 22. Add my three tasks too.");
    page.approves("Early shift");
    page.press("Today");
    // The shift of tomorrow is not on it.
    assert_eq!(
        page.lines("Shifts and appointments"),
        ["09:00–15:00Early shift"]
    );
    assert_eq!(page.lines("Open tasks").len(), 3);

    page.asks("Plan my days around my shifts");
    page.approves("Wash the bike");
    page.press("Today");
    let blocks = page.lines("Plan");
    eprintln!("the plan: {blocks:?}");
    for block in &blocks {
        let block = block.as_str().unwrap();
        assert!(block.ends_with("task"), "{block}");
        // Text of the form 09:00 sorts as the time does.
        let (start, end) = (&block[..5], &block["09:00–".len()..][..5]);
        assert!(
            start < end && (end <= "09:00" || start >= "15:00"),
            "{block}"
        );
    }
    page.press("Ask");
    page.shows("Your days are planned.");
}

#[test]
#[ignore = "needs the installed service (service/linux/install.sh), a systemd user session and bun"]
fn a_user_plans_their_days_around_their_shifts() {
    let mut model = None;
    let service = Service::new(|data| model = Some(Model::start(data)));
    systemctl(&["start", "homenode"]);
    assert_eq!(systemctl(&["is-active", "homenode"]), "active");
    let data = service.data.clone();
    with_page(data.clone(), move |app| {
        wait_for(
            app,
            "main",
            "document.querySelector('[role=status]')?.textContent === '' || null",
        );
        add_the_day_planner(&data);
        plans_the_days(app);
    });
}
