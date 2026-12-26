//! CP-SAT against the truth: small requests, where every possible plan can be tried.
#![cfg(feature = "cpsat")]

mod common;

use serde_json::{Value, json};

use common::{run, solve};

struct Random(u64);

impl Random {
    fn below(&mut self, below: i64) -> i64 {
        self.0 = (self.0)
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as i64 % below
    }
}

const HORIZON: i64 = 9;

/// Up to 4 tasks in 9 minutes, so that there is often too little room.
fn small(random: &mut Random, seed: i64) -> Value {
    let mut span = |longest: i64| {
        let start = random.below(HORIZON);
        json!({ "start": start, "minutes": 1 + random.below(longest.min(HORIZON - start)) })
    };
    let mut fixed = [span(2), span(2)];
    let windows: Vec<[Value; 2]> = (0..4).map(|_| [span(9), span(9)]).collect();
    for (n, block) in fixed.iter_mut().enumerate() {
        block["id"] = json!(format!("f{n}"));
    }
    let tasks: Vec<Value> = (windows.iter().enumerate())
        .map(|(n, windows)| {
            json!({ "id": format!("t{n}"), "minutes": 1 + random.below(3), "windows": windows,
                "required": random.below(2) == 0, "priority": 1 + random.below(3) })
        })
        .collect();
    json!({ "engine": "schedule", "seed": seed, "horizon": HORIZON, "fixed": fixed, "tasks": tasks, "rules": [
        { "kind": "gap", "id": "gap", "tasks": ["t0", "t1", "t2"], "minutes": 1 + random.below(2) },
        { "kind": "order", "id": "order", "before": "t3", "after": "t0" },
    ] })
}

fn int(value: &Value) -> i64 {
    value.as_i64().expect("a number")
}

fn list(value: &Value) -> &Vec<Value> {
    value.as_array().expect("a list")
}

/// The sum of the priorities and, negative, of the starts. None when this is no plan.
fn value(request: &Value, starts: &[Option<i64>]) -> Option<(i64, i64)> {
    let tasks = list(&request["tasks"]);
    let named = |id: &Value| {
        let n = tasks.iter().position(|task| task["id"] == *id)?;
        Some((starts[n]?, starts[n]? + int(&tasks[n]["minutes"])))
    };
    let span = |of: &Value| (int(&of["start"]), int(&of["start"]) + int(&of["minutes"]));
    let apart = |a: (i64, i64), b: (i64, i64), gap: i64| a.1 + gap <= b.0 || b.1 + gap <= a.0;
    let all_apart = |spans: &[(i64, i64)], gap: i64| {
        (0..spans.len()).all(|n| (0..n).all(|m| apart(spans[n], spans[m], gap)))
    };
    let mut sum = (0, 0);
    let mut placed = Vec::new();
    for (task, start) in tasks.iter().zip(starts) {
        let Some(start) = *start else {
            if task["required"] == json!(true) {
                return None;
            }
            continue;
        };
        let place = (start, start + int(&task["minutes"]));
        let inside = |window: &Value| span(window).0 <= place.0 && place.1 <= span(window).1;
        let free = |block: &Value| apart(place, span(block), 0);
        if !list(&task["windows"]).iter().any(inside) || !list(&request["fixed"]).iter().all(free) {
            return None;
        }
        placed.push(place);
        sum = (sum.0 + int(&task["priority"]), sum.1 - start);
    }
    let holds = |rule: &Value| {
        if rule["kind"] == "order" {
            let (before, after) = (named(&rule["before"]), named(&rule["after"]));
            return before.is_none_or(|before| after.is_none_or(|after| before.1 <= after.0));
        }
        let spans: Vec<_> = list(&rule["tasks"]).iter().filter_map(named).collect();
        all_apart(&spans, int(&rule["minutes"]))
    };
    (all_apart(&placed, 0) && list(&request["rules"]).iter().all(holds)).then_some(sum)
}

/// The value of the best plan of all.
fn best(request: &Value) -> Option<(i64, i64)> {
    let tasks = list(&request["tasks"]).len() as u32;
    (0..(HORIZON + 1).pow(tasks))
        .filter_map(|code| {
            let digit = |n| code / (HORIZON + 1).pow(n) % (HORIZON + 1);
            let start = |n| Some(digit(n) - 1).filter(|start| *start >= 0);
            value(request, &(0..tasks).map(start).collect::<Vec<_>>())
        })
        .max()
}

/// The request with only these required tasks, fixed blocks and rules.
fn only(request: &Value, ids: &[&Value]) -> Value {
    let mut request = request.clone();
    for name in ["fixed", "tasks", "rules"] {
        request[name] = (list(&request[name]).iter())
            .filter(|item| ids.contains(&&item["id"]))
            .cloned()
            .collect();
    }
    request
}

#[test]
fn small_plans_are_the_best_ones_and_conflicts_the_smallest() {
    let mut random = Random(11);
    let (mut solved, mut conflicts) = (0, 0);
    for seed in 0..150 {
        let request = small(&mut random, seed);
        let result = solve(&request);
        let best_value = best(&request);
        if result["status"] == "solved" {
            solved += 1;
            let start = |task: &Value| {
                let item =
                    (list(&result["placed"]).iter()).find(|item| item["id"] == task["id"])?;
                Some(int(&item["start"]))
            };
            let starts: Vec<_> = list(&request["tasks"]).iter().map(start).collect();
            assert_eq!(result["optimal"], json!(true), "{request}");
            assert_eq!(value(&request, &starts), best_value, "{request} {result}");
            assert!(best_value.is_some(), "{request} {result}");
            continue;
        }
        conflicts += 1;
        assert_eq!(
            (&result["status"], best_value),
            (&json!("infeasible"), None),
            "{request}"
        );
        let ids: Vec<&Value> = list(&result["conflict"]).iter().collect();
        assert_eq!(best(&only(&request, &ids)), None, "{request} {result}");
        for left_out in &ids {
            let others: Vec<&Value> = ids.iter().filter(|id| id != &left_out).copied().collect();
            assert!(
                best(&only(&request, &others)).is_some(),
                "{request} {result}"
            );
        }
    }
    assert!(solved > 30 && conflicts > 30, "{solved} {conflicts}");
}

/// Too much to prove within the limit, which must not depend on how fast the machine is.
#[test]
fn a_request_that_ends_at_the_limit_gives_the_same_bytes() {
    let mut random = Random(5);
    let tasks: Vec<Value> = (0..30)
        .map(|n| {
            let start = random.below(1200);
            let window =
                json!({ "start": start, "minutes": 120 + random.below(1440 - start - 119) });
            json!({ "id": format!("t{n}"), "minutes": 20 + random.below(100), "windows": [window],
                "required": false, "priority": 1 + random.below(10) })
        })
        .collect();
    let request = json!({ "engine": "schedule", "seed": 3, "horizon": 1440, "fixed": [], "tasks": tasks,
        "rules": [{ "kind": "gap", "id": "gap", "tasks": ["t0", "t1", "t2", "t3"], "minutes": 60 }] })
    .to_string();
    // The second one has to share the machine with others.
    let output = run(request.as_bytes());
    assert_eq!(output.stderr, b""); // the C++ library could write there too (C-26)
    let first = output.stdout;
    let others: Vec<_> = (0..4)
        .map(|_| {
            let request = request.clone();
            std::thread::spawn(move || run(request.as_bytes()).stdout)
        })
        .collect();
    let answer: Value = serde_json::from_slice(&first).expect("JSON");
    assert_eq!(
        (&answer["status"], &answer["optimal"]),
        (&json!("solved"), &json!(false))
    );
    for other in others {
        assert_eq!(first, other.join().expect("an answer"));
    }
}
