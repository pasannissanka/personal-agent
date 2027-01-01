//! What the small window for the setup can ask of hostd (ADR-0055), against a false hostd. The window: tests/page.rs, and
//! with the real hostd tests/window.rs.
mod node;

use std::fs;
use std::path::PathBuf;

use hn_desktop::hostd::Setup;
use node::*;
use serde_json::{Value, json};

const ALLOWED: [&str; 3] = ["setup.apply", "setup.preview", "setup.read"];

/// The valid messages of a spec, by the names of their files.
fn fixtures(spec: &str) -> Vec<(String, Value)> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../specs/fixtures");
    let files = fs::read_dir(root.join(spec).join("v1/valid")).unwrap();
    let all: Vec<_> = files
        .map(|file| file.unwrap())
        .map(|file| (file.file_name().into_string().unwrap(), file.path()))
        .map(|(name, path)| {
            let message = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
            (name, message)
        })
        .collect();
    assert!(!all.is_empty());
    all
}

/// As the page sends it.
fn asked(message: &Value) -> String {
    json!({ "method": message["method"], "params": message["params"] }).to_string()
}

fn welcome_1_4() -> String {
    welcome_of(&key(), 1, 4)
}

const READ: &str = r#"{"method":"setup.read","params":{}}"#;

async fn ask(answers: Vec<String>, request: &str) -> (Result<Value, &'static str>, Vec<Value>) {
    let data = Data::with_key();
    let hostd = false_hostd(&data, answers);
    let got = Setup::new(Some(data.0.clone())).request(request).await;
    (got, hostd.await.unwrap())
}

#[tokio::test]
async fn c_15_only_requests_for_the_setup_reach_hostd() {
    let mut seen = Vec::new();
    for (name, request) in fixtures("local-request") {
        let method = request["method"].as_str().unwrap().to_owned();
        if !ALLOWED.contains(&method.as_str()) {
            let got = Setup::new(None).request(&asked(&request)).await;
            assert_eq!(got, Err("not_allowed"), "{name}");
            continue;
        }
        let (got, heard) = ask(vec![welcome_1_4(), refused(2)], &asked(&request)).await;
        assert_eq!(got.unwrap()["status"], "refused", "{name}");
        let mut expected = request;
        expected["id"] = json!(2);
        assert_eq!(heard[1..], [expected], "{name}");
        seen.push(method);
    }
    seen.sort_unstable();
    seen.dedup();
    assert_eq!(seen, ALLOWED);
}

/// A request with a key, as the window sends it, and the key.
fn with_key() -> (Value, String) {
    let all = fixtures("local-request");
    let (_, request) = all
        .into_iter()
        .find(|(name, _)| name == "setup-apply-new-key.json")
        .unwrap();
    let key = request["params"]["key"].as_str().unwrap().to_owned();
    (request, key)
}

#[tokio::test]
async fn c_21_a_key_goes_only_to_a_hostd_that_has_shown_its_own() {
    let (request, _) = with_key();
    for (welcome, code) in [
        (welcome_of(&"cd".repeat(32), 1, 4), "wrong_key"),
        // It would not know the request.
        (welcome_of(&key(), 1, 3), "too_old"),
        (welcome_of(&key(), 2, 0), "too_new"),
    ] {
        let (got, heard) = ask(vec![welcome], &asked(&request)).await;
        assert_eq!(got, Err(code));
        assert_eq!(methods(&heard), ["hello"]);
    }
}

#[tokio::test]
async fn a_request_that_breaks_the_contract_is_not_sent() {
    let (request, _) = with_key();
    let with = |path: &str, value: Value| {
        let mut request = request.clone();
        *request["params"].pointer_mut(path).unwrap() = value;
        asked(&request)
    };
    for request in [
        "".to_owned(),
        r#"{"method":"setup.read"}"#.to_owned(),
        r#"{"method":"setup.read","params":{},"id":1}"#.to_owned(),
        with("/key", json!("two words")),
        with("/key", json!("")),
        with("/change/cloud/window_usd", json!(-1)),
        with("/change/cloud/week_usd", json!(1_000_000_001)),
        with("/change/cloud/small/input_usd", json!(-0.1)),
        with("/change/cloud/url", json!("http://api.example.com/v1")),
        with("/change/local", json!({ "model": "a", "port": 65536 })),
        with("/change/local", json!({ "model": "a", "port": 0 })),
    ] {
        // No data directory: what passes the check says `not_running`.
        let got = Setup::new(None).request(&request).await;
        assert_eq!(got, Err("invalid"));
    }
    let got = Setup::new(None).request(&asked(&request)).await;
    assert_eq!(got, Err("not_running"));
    let long = with("/key", json!("a".repeat(32 * 1024)));
    assert_eq!(Setup::new(None).request(&long).await, Err("too_large"));
}

/// Everything that hostd could say, and only what belongs to the request passes.
#[tokio::test]
async fn c_21_the_page_gets_only_the_answer_to_its_request() {
    for (name, mut said) in fixtures("local-response") {
        let result = said["result"].take();
        let is_right = ["setup", "refused"].contains(&result["status"].as_str().unwrap());
        let (got, _) = ask(vec![welcome_1_4(), answer(2, result.clone())], READ).await;
        let expected = if is_right {
            Ok(result)
        } else {
            Err("bad_answer")
        };
        assert_eq!(got, expected, "{name}");
    }
    for (line, code) in [
        ("not JSON\n".to_owned(), "bad_answer"),
        (refused(3), "bad_answer"),
        (
            json!({
                "jsonrpc": "2.0", "id": 2,
                "error": { "code": -32603, "message": "Internal error", "hn_code": "IPC_INTERNAL" }
            })
            .to_string()
                + "\n",
            "failed",
        ),
    ] {
        let (got, _) = ask(vec![welcome_1_4(), line], READ).await;
        assert_eq!(got, Err(code));
    }
}

/// hostd checks up to two servers, and waits up to 2 minutes for each.
#[tokio::test(start_paused = true)]
async fn a_change_may_take_minutes_and_ends_at_some_time() {
    let data = Data::with_key();
    let (request, _) = with_key();
    for (request, limit) in [(asked(&request), 300), (READ.to_owned(), 10)] {
        let _hostd = false_hostd(&data, vec![welcome_1_4(), String::new()]);
        let setup = Setup::new(Some(data.0.clone()));
        let start = tokio::time::Instant::now();
        assert_eq!(setup.request(&request).await, Err("no_answer"));
        assert_eq!(start.elapsed().as_secs(), limit);
    }
}
