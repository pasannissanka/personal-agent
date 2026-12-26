//! engined with CP-SAT in the real jail, with the limits that hostd's launcher gives it (C-08). The CI job `jail` runs
//! this with `--include-ignored`, and `HN_JAIL_BIN` and `HN_TEST_CGROUP` set.
#![cfg(all(feature = "cpsat", target_os = "linux"))]

mod common;

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Instant;

use common::{read, run};
use serde_json::{Value, json};

/// As in apps/host/src/launcher/index.ts, `KINDS`.
const LIMITS: [(&str, &str); 5] = [
    ("memory.max", "1073741824"),
    ("memory.swap.max", "0"),
    ("memory.oom.group", "1"),
    ("pids.max", "64"),
    ("cpu.max", "100000 100000"),
];

fn var(name: &str) -> PathBuf {
    std::env::var_os(name)
        .unwrap_or_else(|| panic!("{name} is not set"))
        .into()
}

struct Jail {
    base: PathBuf,
    group: PathBuf,
}

impl Jail {
    fn new() -> Self {
        let name = format!("engined-{}", std::process::id());
        let parent = var("HN_TEST_CGROUP");
        fs::write(parent.join("cgroup.subtree_control"), "+memory +pids +cpu").expect("a cgroup");
        let group = parent.join(&name);
        fs::create_dir(&group).expect("a new cgroup");
        for (file, value) in LIMITS {
            fs::write(group.join(file), value).expect("a limit");
        }
        let base = std::env::temp_dir()
            .canonicalize()
            .expect("a directory")
            .join(name);
        for dir in ["own", "tmp"] {
            fs::create_dir_all(base.join(dir)).expect("a directory");
        }
        Self { base, group }
    }

    fn run(&self, request: &[u8]) -> Vec<u8> {
        let status = self.base.join("status");
        let mut child = Command::new("/bin/sh")
            .arg("-c")
            .arg("s=$1 c=$2; shift 2; exec \"$@\" 3>\"$s\" 4</dev/null 5>\"$c\"")
            .arg("sh")
            .args([&status, &self.group.join("cgroup.procs")])
            .arg(var("HN_JAIL_BIN"))
            .args(["run", "engined", env!("CARGO_BIN_EXE_engined")])
            .args([self.base.join("own"), self.base.join("tmp"), var("HOME")])
            .arg("--")
            .env_remove("CI")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("hn-jail starts");
        let _ = child.stdin.take().expect("stdin").write_all(request);
        let output = child.wait_with_output().expect("engined ends");
        assert_eq!(
            fs::read_to_string(status).expect("a status"),
            "{\"status\":\"started\"}\n"
        );
        assert!(output.status.success(), "{:?}", output.status);
        assert_eq!(output.stderr, b"");
        output.stdout
    }

    fn peak(&self, file: &str) -> String {
        fs::read_to_string(self.group.join(file))
            .unwrap_or_default()
            .trim()
            .to_owned()
    }
}

impl Drop for Jail {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.group);
        let _ = fs::remove_dir_all(&self.base);
    }
}

/// The most of everything that the contract allows. When all tasks are required, there is no plan.
fn largest(required: bool) -> Value {
    let id = |kind: &str, n: i64| format!("{kind}{n}");
    let fixed: Vec<Value> = (0..512)
        .map(|n| json!({ "id": id("f", n), "start": n * 87, "minutes": 5 + n * 7 % 40 }))
        .collect();
    let tasks: Vec<Value> = (0..128)
        .map(|n| {
            let windows: Vec<Value> = (0..64)
                .map(|w| json!({ "start": (n * 331 + w * 677) % 40_000, "minutes": 100 + n * w % 900 }))
                .collect();
            json!({ "id": id("t", n), "minutes": 30 + n * 37 % 300, "windows": windows, "required": required,
                "priority": 1 + n * 7 % 10 })
        })
        .collect();
    let rules: Vec<Value> = (0..64)
        .map(|n| {
            let named: Vec<String> = (0..32).map(|t| id("t", (n + t * 3) % 128)).collect();
            json!({ "kind": "gap", "id": id("r", n), "tasks": named, "minutes": 10 + n })
        })
        .collect();
    json!({ "engine": "schedule", "seed": 1, "horizon": 44_640, "fixed": fixed, "tasks": tasks, "rules": rules })
}

#[test]
fn the_limits_are_those_of_the_launcher() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let launcher = fs::read_to_string(root.join("apps/host/src/launcher/index.ts")).expect("it");
    let limits = "[\"engined\", { socket: false, limits: { memMb: 1024, pids: 64, cpus: 1 } }]";
    assert!(launcher.contains(limits), "change LIMITS too");
}

#[test]
#[ignore = "needs the real jail"]
fn c_08_engined_solves_in_its_jail_within_its_limits() {
    let jail = Jail::new();
    let small = read("solve-request/v0/valid/two-days-with-rules.json");
    let cases = [
        (small, "solved"),
        (largest(false), "solved"),
        (largest(true), "infeasible"),
    ];
    for (request, status) in cases {
        let request = request.to_string();
        let start = Instant::now();
        let inside = jail.run(request.as_bytes());
        eprintln!("{} bytes, {status}: {:?}", request.len(), start.elapsed());
        let answer: Value = serde_json::from_slice(&inside).expect("JSON");
        assert_eq!(answer["status"], status);
        assert_eq!(inside, run(request.as_bytes()).stdout);
    }
    let events = fs::read_to_string(jail.group.join("memory.events")).expect("memory.events");
    assert!(events.contains("\noom_kill 0\n"), "{events}");
    eprintln!(
        "most memory: {} bytes, most processes: {}",
        jail.peak("memory.peak"),
        jail.peak("pids.peak")
    );
}
