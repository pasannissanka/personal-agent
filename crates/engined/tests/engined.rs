//! The real program against the contract's fixtures, its limits, and random requests.

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

use hn_specs::generated::solve_result::SolveResult;
use serde_json::{Value, json};

fn run(request: &[u8]) -> Output {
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

fn solve(request: &Value) -> Value {
    let output = run(request.to_string().as_bytes());
    assert!(output.status.success());
    assert_eq!(output.stderr, b"");
    serde_json::from_slice::<SolveResult>(&output.stdout).expect("a solve-result");
    serde_json::from_slice(&output.stdout).expect("JSON")
}

fn read(path: &str) -> Value {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../specs/fixtures");
    serde_json::from_slice(&fs::read(root.join(path)).expect("a fixture")).expect("JSON")
}

fn refused(code: &str) -> Value {
    json!({ "status": "refused", "code": code })
}

fn window(start: i64, minutes: i64) -> Value {
    json!({ "start": start, "minutes": minutes })
}

fn task(id: &str, minutes: i64, required: bool) -> Value {
    json!({ "id": id, "minutes": minutes, "windows": [window(0, 1440)], "required": required, "priority": 5 })
}

fn request(tasks: Value) -> Value {
    json!({ "engine": "schedule", "seed": 0, "horizon": 1440, "fixed": [], "tasks": tasks, "rules": [] })
}

#[test]
fn plans_the_fixture_with_its_reasons() {
    let mut want = read("solve-result/v0/valid/two-days-with-rules.json");
    want["optimal"] = json!(false); // this engine cannot tell
    let request = read("solve-request/v0/valid/two-days-with-rules.json");
    assert_eq!(solve(&request), want);
}

#[test]
fn c_18_refuses_every_invalid_fixture() {
    let dir = "solve-request/v0/invalid";
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../specs/fixtures");
    let mut count = 0;
    for entry in fs::read_dir(root.join(dir)).expect("fixtures") {
        let name = entry
            .expect("an entry")
            .file_name()
            .into_string()
            .expect("UTF-8");
        if !name.ends_with(".expect.json") {
            count += 1;
            assert_eq!(
                solve(&read(&format!("{dir}/{name}"))),
                refused("invalid_request"),
                "{name}"
            );
        }
    }
    assert!(count >= 20);
}

#[test]
fn c_08_refuses_a_request_one_over_each_limit() {
    let blocks = |n: usize| {
        (0..n)
            .map(|n| json!({ "id": format!("f{n}"), "start": 0, "minutes": 1 }))
            .collect()
    };
    let tasks = |n: usize| (0..n).map(|n| task(&format!("t{n}"), 1, false)).collect();
    let windows = |n: usize| (0..n).map(|_| window(0, 1440)).collect();
    let rules = |n: usize| {
        (0..n).map(|n| json!({ "kind": "order", "id": format!("r{n}"), "before": "t0", "after": "t1" })).collect()
    };
    let gap = |minutes: i64| json!([{ "kind": "gap", "id": "r", "tasks": ["t0", "t1"], "minutes": minutes }]);
    let base = request(tasks(128));
    let cases: [(&str, Value, Value); 10] = [
        ("/seed", json!(2_147_483_647), json!(2_147_483_648_i64)),
        ("/horizon", json!(44_640), json!(44_641)),
        ("/fixed", blocks(512), blocks(513)),
        ("/tasks", tasks(128), tasks(129)),
        ("/tasks/0/windows", windows(64), windows(65)),
        ("/tasks/0/priority", json!(10), json!(11)),
        ("/tasks/0/minutes", json!(44_640), json!(44_641)),
        ("/tasks/0/windows/0/start", json!(0), json!(i64::MAX)),
        ("/rules", rules(64), rules(65)),
        ("/rules", gap(44_640), gap(44_641)),
    ];
    for (path, most, over) in cases {
        for (value, status) in [(most, "solved"), (over, "refused")] {
            let mut request = base.clone();
            *request.pointer_mut(path).expect("the path") = value;
            assert_eq!(solve(&request)["status"], status, "{path}");
        }
    }
}

#[test]
fn c_26_refuses_what_is_no_request_and_says_nothing_of_it() {
    let base = read("solve-request/v0/valid/one-task.json").to_string();
    let padded = |bytes: usize| format!("{base}{}", " ".repeat(bytes - base.len()));
    let limit = 4 << 20;
    assert_eq!(
        run(padded(limit).as_bytes()).stdout,
        run(base.as_bytes()).stdout
    );
    let canary = base.replace("schedule", "zz-synthetic-canary");
    let long = padded(limit + 1);
    for text in [
        "",
        "null",
        "zz-synthetic-canary",
        &canary,
        &format!("{base}{base}"),
        &long,
    ] {
        let output = run(text.as_bytes());
        assert!(output.status.success());
        assert_eq!(output.stderr, b"");
        let answer: Value = serde_json::from_slice(&output.stdout).expect("JSON");
        assert_eq!(answer, refused("invalid_request"));
    }
}

#[test]
fn a_required_task_goes_first_and_without_a_place_there_is_no_plan() {
    let result = solve(&request(json!([
        task("a", 1000, false),
        task("b", 1000, true)
    ])));
    assert_eq!(
        (&result["placed"][0]["id"], &result["unplaced"][0]["id"]),
        (&json!("b"), &json!("a"))
    );
    let result = solve(&request(json!([
        task("a", 1000, true),
        task("b", 1000, true)
    ])));
    assert_eq!(result, refused("limit"));
}

#[test]
fn an_order_rule_decides_what_goes_first() {
    let mut late = task("late", 60, true);
    late["priority"] = json!(10);
    let mut request = request(json!([late, task("early", 60, true)]));
    request["rules"] = json!([{ "kind": "order", "id": "r", "before": "early", "after": "late" }]);
    let result = solve(&request);
    assert_eq!(
        (&result["placed"][0]["start"], &result["placed"][1]["start"]),
        (&json!(60), &json!(0))
    );
    // The one that is not required cannot push out the one that is.
    request["tasks"][1]["required"] = json!(false);
    assert_eq!(solve(&request)["unplaced"], json!([{ "id": "early" }]));
    // A circle has no plan.
    request["tasks"][1]["required"] = json!(true);
    request["rules"]
        .as_array_mut()
        .expect("a list")
        .push(json!({ "kind": "order", "id": "r2", "before": "late", "after": "early" }));
    assert_eq!(solve(&request), refused("limit"));
}

#[test]
fn gives_the_first_16_reasons() {
    let mut request = request(json!([task("t", 10, true)]));
    request["fixed"] = (0..20)
        .map(|n| json!({ "id": format!("f{n}"), "start": 0, "minutes": 30 }))
        .collect();
    let result = solve(&request);
    let reasons = result["placed"][0]["reasons"]
        .as_array()
        .expect("a list")
        .clone();
    assert_eq!(
        (reasons.len(), &reasons[15]),
        (16, &json!({ "code": "blocked", "id": "f15" }))
    );
}

#[test]
fn the_same_request_gives_the_same_bytes_and_the_seed_decides_between_equal_tasks() {
    let mut request = request(json!([
        task("a", 10, false),
        task("b", 10, false),
        task("c", 10, false)
    ]));
    let mut results = Vec::new();
    for seed in 0..20 {
        request["seed"] = json!(seed);
        let text = request.to_string();
        let first = run(text.as_bytes()).stdout;
        assert_eq!(first, run(text.as_bytes()).stdout);
        results.push(first);
    }
    results.sort();
    results.dedup();
    assert!(results.len() > 1);
}

#[test]
fn random_plans_hold_and_every_start_has_a_reason() {
    let mut state = 7_u64;
    let mut random = |below: i64| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) as i64 % below
    };
    let int = |value: &Value| value.as_i64().expect("a number");
    let mut placed = 0;
    for seed in 0..200 {
        let mut fixed = window(random(80), 1 + random(20));
        fixed["id"] = json!("f");
        let tasks: Vec<Value> = (0..6)
            .map(|n| {
                let windows = [
                    window(random(50), 1 + random(50)),
                    window(random(50), 1 + random(50)),
                ];
                json!({ "id": format!("t{n}"), "minutes": 1 + random(20), "windows": windows,
                    "required": false, "priority": 1 + random(3) })
            })
            .collect();
        let request = json!({ "engine": "schedule", "seed": seed, "horizon": 100, "fixed": [fixed], "tasks": tasks,
            "rules": [
                { "kind": "gap", "id": "gap", "tasks": ["t0", "t1", "t2"], "minutes": 1 + random(20) },
                { "kind": "order", "id": "order", "before": "t3", "after": "t0" },
            ] });
        let result = solve(&request);
        // [start, end] of each task in the plan.
        let mut spans = [None; 6];
        for item in result["placed"].as_array().expect("a list") {
            let n = tasks
                .iter()
                .position(|task| task["id"] == item["id"])
                .expect("a task");
            spans[n] = Some([
                int(&item["start"]),
                int(&item["start"]) + int(&tasks[n]["minutes"]),
            ]);
            assert_ne!(item["reasons"], json!([]), "{request} {result}");
            placed += 1;
        }
        let block = [
            int(&fixed["start"]),
            int(&fixed["start"]) + int(&fixed["minutes"]),
        ];
        let gap = int(&request["rules"][0]["minutes"]);
        let apart = |a: [i64; 2], b: [i64; 2], gap: i64| a[1] + gap <= b[0] || b[1] + gap <= a[0];
        for (n, span) in spans.iter().enumerate() {
            let Some(span) = *span else { continue };
            let windows = tasks[n]["windows"].as_array().expect("a list");
            let inside = |w: &Value| {
                int(&w["start"]) <= span[0] && span[1] <= int(&w["start"]) + int(&w["minutes"])
            };
            assert!(
                windows.iter().any(inside) && apart(span, block, 0),
                "{request} {result}"
            );
            for (m, other) in spans.iter().enumerate().take(n) {
                let gap = if n < 3 { gap } else { 0 };
                assert!(
                    other.is_none_or(|other| apart(span, other, gap)),
                    "{m} {request} {result}"
                );
            }
        }
        if let (Some(before), Some(after)) = (spans[3], spans[0]) {
            assert!(before[1] <= after[0], "{request} {result}");
        }
    }
    assert!(placed > 400, "{placed}");
}
