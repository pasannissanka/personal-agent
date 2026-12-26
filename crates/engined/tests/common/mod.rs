//! Runs the real program.
#![allow(dead_code, reason = "each test file uses a part of it")]

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

use hn_specs::generated::solve_result::SolveResult;
use serde_json::{Value, json};

pub fn run(request: &[u8]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_engined"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("engined starts");
    // It stops reading at its limit, so this write can fail.
    let _ = child.stdin.take().expect("stdin").write_all(request);
    child.wait_with_output().expect("engined ends")
}

pub fn solve(request: &Value) -> Value {
    let output = run(request.to_string().as_bytes());
    assert!(output.status.success());
    assert_eq!(output.stderr, b"");
    serde_json::from_slice::<SolveResult>(&output.stdout).expect("a solve-result");
    serde_json::from_slice(&output.stdout).expect("JSON")
}

pub fn read(path: &str) -> Value {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../specs/fixtures");
    serde_json::from_slice(&fs::read(root.join(path)).expect("a fixture")).expect("JSON")
}

pub fn refused(code: &str) -> Value {
    json!({ "status": "refused", "code": code })
}

pub fn window(start: i64, minutes: i64) -> Value {
    json!({ "start": start, "minutes": minutes })
}

pub fn task(id: &str, minutes: i64, required: bool) -> Value {
    json!({ "id": id, "minutes": minutes, "windows": [window(0, 1440)], "required": required, "priority": 5 })
}

pub fn request(tasks: Value) -> Value {
    json!({ "engine": "schedule", "seed": 0, "horizon": 1440, "fixed": [], "tasks": tasks, "rules": [] })
}
