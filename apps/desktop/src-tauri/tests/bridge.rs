//! What the page can ask of hostd and what it hears, against a false hostd. The page and its command: tests/window.rs.
mod node;

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use hn_desktop::hostd::{Bridge, Client, MAX_REQUEST_BYTES};
use node::*;
use serde_json::{Value, json};
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

/// All that the page may ask. Another one is a decision about the page: say so in the threat model (TB10).
const ALLOWED: [&str; 15] = [
    "approval.decide",
    "approval.list",
    "ask",
    "conversation.delete",
    "conversation.list",
    "conversation.read",
    "memory.discard",
    "memory.list",
    "memory.promote",
    "object.list",
    "question.answer",
    "question.list",
    "run.cancel",
    "status",
    "surface.read",
];
const RUN: &str = "01JZ0000000000000000000000";

/// The messages of a spec, by the names of their files.
fn fixtures(folder: &str) -> Vec<(String, Value)> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../specs/fixtures");
    let files = fs::read_dir(root.join(folder)).unwrap();
    let mut all: Vec<_> = files
        .map(|file| file.unwrap())
        .map(|file| (file.file_name().into_string().unwrap(), file.path()))
        .filter(|(name, _)| !name.ends_with(".expect.json"))
        .map(|(name, path)| {
            (
                name,
                serde_json::from_slice(&fs::read(path).unwrap()).unwrap(),
            )
        })
        .collect();
    all.sort_by(|a, b| a.0.cmp(&b.0));
    assert!(!all.is_empty());
    all
}

fn result_named(name: &str) -> Value {
    let all = fixtures("local-response/v1/valid");
    let found = all
        .into_iter()
        .find(|(file, _)| *file == format!("{name}.json"));
    found.unwrap().1["result"].take()
}

/// As the page sends it.
fn asked(message: &Value) -> String {
    json!({ "method": message["method"], "params": message["params"] }).to_string()
}

fn status() -> String {
    json!({ "method": "status", "params": {} }).to_string()
}

fn ask() -> String {
    json!({ "method": "ask", "params": { "text": "A synthetic question", "typed": true } })
        .to_string()
}

fn started(id: i64, run: &str) -> String {
    answer(id, json!({ "status": "started", "run_id": run }))
}

fn welcome_1_4() -> String {
    welcome_of(&key(), 1, 4)
}

struct Page {
    bridge: Bridge,
    heard: UnboundedReceiver<Value>,
}

impl Page {
    async fn open(data: &Data) -> Page {
        let (bridge, work) = Bridge::new(Some(data.0.clone()), |_| {});
        tokio::spawn(work);
        let heard = Page::listen(&bridge).await;
        Page { bridge, heard }
    }

    async fn listen(bridge: &Bridge) -> UnboundedReceiver<Value> {
        let (send, heard) = unbounded_channel();
        bridge
            .listen(Box::new(move |message| drop(send.send(message))))
            .await;
        heard
    }

    async fn connected(data: &Data) -> Page {
        let mut page = Page::open(data).await;
        page.expect_state("running").await;
        page
    }

    async fn hears(&mut self) -> Value {
        self.heard.recv().await.unwrap()
    }

    async fn expect_state(&mut self, state: &str) {
        assert_eq!(
            self.hears().await,
            json!({ "kind": "node", "state": state })
        );
    }

    async fn asks(&self, request: &str) -> Result<Value, &'static str> {
        self.bridge.request(request).await
    }
}

#[tokio::test]
async fn c_15_only_requests_on_the_list_reach_hostd() {
    let requests = fixtures("local-request/v1/valid");
    let passing: Vec<_> = requests
        .iter()
        .map(|(_, request)| request)
        .filter(|request| ALLOWED.contains(&request["method"].as_str().unwrap()))
        .collect();
    let mut answers = vec![welcome_1_4()];
    answers.extend((0..passing.len()).map(|at| refused(at as i64 + 2)));
    let data = Data::with_key();
    let hostd = false_hostd(&data, answers);
    let page = Page::connected(&data).await;

    let mut seen = Vec::new();
    for (name, request) in &requests {
        let method = request["method"].as_str().unwrap();
        let got = page.asks(&asked(request)).await;
        if ALLOWED.contains(&method) {
            assert_eq!(got.unwrap()["status"], "refused", "{name}");
            seen.push(method);
        } else {
            assert_eq!(got, Err("not_allowed"), "{name}");
        }
    }
    seen.sort_unstable();
    seen.dedup();
    assert_eq!(seen, ALLOWED);

    drop(page);
    let heard = hostd.await.unwrap();
    assert_eq!(heard.len(), passing.len() + 1);
    for (at, (got, sent)) in heard[1..].iter().zip(passing).enumerate() {
        let mut expected = sent.clone();
        expected["id"] = json!(at + 2);
        assert_eq!(got, &expected);
    }
}

#[tokio::test]
async fn a_request_that_breaks_the_contract_or_a_limit_is_not_sent() {
    let data = Data::with_key();
    let hostd = false_hostd(&data, vec![welcome_1_4()]);
    let page = Page::connected(&data).await;
    for (name, request) in fixtures("local-request/v1/invalid") {
        // What is wrong there is a field that the page cannot send.
        if name != "caller-field.json" {
            assert!(page.asks(&asked(&request)).await.is_err(), "{name}");
        }
    }
    let ask = |text: String| json!({ "method": "ask", "params": { "text": text, "typed": true } });
    let choice = |index: i64| {
        json!({ "method": "question.answer", "params": {
            "question_id": RUN, "answer": { "kind": "choice", "index": index }
        } })
    };
    for request in [
        "".to_owned(),
        "[]".to_owned(),
        "null".to_owned(),
        r#"{"method":"status"}"#.to_owned(),
        // The page chooses neither the id nor anything else around a request.
        r#"{"method":"status","params":{},"id":1}"#.to_owned(),
        r#"{"method":"status","params":{},"jsonrpc":"2.0"}"#.to_owned(),
        format!("{}\n{}", status(), status()),
        choice(8).to_string(),
        choice(-1).to_string(),
        ask("a".repeat(65537)).to_string(),
        // Each of these counts twice in hostd.
        ask("\u{1f512}".repeat(32769)).to_string(),
    ] {
        let start: String = request.chars().take(100).collect();
        assert_eq!(page.asks(&request).await, Err("invalid"), "{start}");
    }
    let long = ask("a".repeat(MAX_REQUEST_BYTES)).to_string();
    assert_eq!(page.asks(&long).await, Err("too_large"));
    drop(page);
    assert_eq!(methods(&hostd.await.unwrap()), ["hello"]);
}

#[tokio::test]
async fn the_longest_question_passes() {
    let data = Data::with_key();
    let hostd = false_hostd(&data, vec![welcome_1_4(), started(2, RUN)]);
    let page = Page::connected(&data).await;
    let text = "\u{1}".repeat(65536);
    let longest = json!({ "method": "ask", "params": { "text": text, "typed": true } });
    assert!(page.asks(&longest.to_string()).await.is_ok());
    drop(page);
    assert_eq!(hostd.await.unwrap()[1]["params"]["text"], text);
}

#[tokio::test]
async fn each_answer_goes_to_its_request_and_events_to_the_page() {
    let data = Data::with_key();
    let events = fixtures("local-event/v1/valid");
    let lines: String = events
        .iter()
        .map(|(_, event)| format!("{event}\n"))
        .collect();
    let host = result_named("host");
    let list = result_named("approvals");
    let answers = vec![
        welcome_1_4(),
        String::new(),
        // The second first.
        answer(3, list.clone()) + &lines + &answer(2, host.clone()),
    ];
    let _hostd = false_hostd(&data, answers);
    let mut page = Page::connected(&data).await;
    let list_request = json!({ "method": "approval.list", "params": {} }).to_string();
    let status = status();
    let (first, second) = tokio::join!(page.asks(&status), page.asks(&list_request));
    assert_eq!(first, Ok(host));
    assert_eq!(second, Ok(list));
    for (name, event) in events {
        let event = json!({ "method": event["method"], "params": event["params"] });
        assert_eq!(
            page.hears().await,
            json!({ "kind": "run", "event": event }),
            "{name}"
        );
    }
}

/// Everything that hostd could say to a request, and only what belongs to it passes.
#[tokio::test]
async fn c_21_the_page_never_gets_the_key_or_an_answer_to_something_else() {
    let mut said: Vec<_> = fixtures("local-response/v1/valid")
        .into_iter()
        .map(|(name, mut answer)| (name, answer["result"].take()))
        .filter(|(_, result)| !["host", "refused"].contains(&result["status"].as_str().unwrap()))
        .collect();
    let mut welcome: Value = serde_json::from_str(&welcome_1_4()).unwrap();
    said.push(("own key".to_owned(), welcome["result"].take()));
    said.push((
        "no answer".to_owned(),
        json!({ "status": "other", "key": key() }),
    ));
    for (name, result) in said {
        let data = Data::with_key();
        let hostd = false_hostd(&data, vec![welcome_1_4(), answer(2, result)]);
        let mut page = Page::connected(&data).await;
        assert_eq!(page.asks(&status()).await, Err("no_answer"), "{name}");
        page.expect_state("bad_answer").await;
        drop(page);
        assert_eq!(methods(&hostd.await.unwrap()), ["hello", "status"]);
    }
}

#[tokio::test]
async fn what_breaks_the_contract_ends_the_connection() {
    for said in [
        "not JSON\n".to_owned(),
        // An answer that nobody waits for.
        host(9),
        r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid request"}}"#
            .to_owned()
            + "\n",
    ] {
        let data = Data::with_key();
        let _hostd = false_hostd(&data, vec![welcome_1_4(), said.clone()]);
        let mut page = Page::connected(&data).await;
        assert_eq!(page.asks(&status()).await, Err("no_answer"), "{said}");
        page.expect_state("bad_answer").await;
    }
}

#[tokio::test]
async fn when_hostd_cannot_do_one_request_the_connection_stays() {
    let failed = json!({
        "jsonrpc": "2.0", "id": 2,
        "error": { "code": -32603, "message": "Internal error", "hn_code": "IPC_INTERNAL" }
    });
    let data = Data::with_key();
    let answers = vec![welcome_1_4(), format!("{failed}\n"), host(3)];
    let _hostd = false_hostd(&data, answers);
    let page = Page::connected(&data).await;
    assert_eq!(page.asks(&status()).await, Err("failed"));
    assert!(page.asks(&status()).await.is_ok());
}

#[tokio::test]
async fn open_requests_have_a_limit_and_all_hear_of_the_end() {
    let data = Data::with_key();
    // It answers no request, and ends at the last.
    let hostd = false_hostd(&data, vec![welcome_1_4()]);
    let mut page = Page::connected(&data).await;
    let mut open = Vec::new();
    for _ in 0..8 {
        let bridge = page.bridge.clone();
        open.push(tokio::spawn(async move { bridge.request(&status()).await }));
        tokio::task::yield_now().await;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(page.asks(&status()).await, Err("busy"));
    hostd.abort();
    for request in open {
        assert_eq!(request.await.unwrap(), Err("no_answer"));
    }
    page.expect_state("no_answer").await;
}

/// Each can be 2 MiB, and hostd drops a client that has too much to read.
#[tokio::test]
async fn one_surface_is_asked_for_at_a_time() {
    let read = json!({ "method": "surface.read", "params": { "id": "today" } }).to_string();
    let data = Data::with_key();
    let surface = result_named("surface");
    // It answers the first one only when it has heard the status too.
    let answers = answer(2, surface.clone()) + &refused(3);
    let hostd = false_hostd(
        &data,
        vec![
            welcome_1_4(),
            String::new(),
            answers,
            answer(4, surface.clone()),
        ],
    );
    let page = Page::connected(&data).await;
    let first = tokio::spawn({
        let (bridge, read) = (page.bridge.clone(), read.clone());
        async move { bridge.request(&read).await }
    });
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(page.asks(&read).await, Err("busy"));
    // Others still pass.
    assert_eq!(page.asks(&status()).await.unwrap()["status"], "refused");
    assert_eq!(first.await.unwrap(), Ok(surface.clone()));
    assert_eq!(page.asks(&read).await, Ok(surface));
    drop(page);
    assert_eq!(
        methods(&hostd.await.unwrap()),
        ["hello", "surface.read", "status", "surface.read"]
    );
}

#[tokio::test(start_paused = true)]
async fn a_hostd_that_does_not_answer_is_given_up() {
    let data = Data::with_key();
    let _hostd = false_hostd(&data, vec![welcome_1_4()]);
    let mut page = Page::connected(&data).await;
    assert_eq!(page.asks(&status()).await, Err("no_answer"));
    page.expect_state("no_answer").await;
}

#[tokio::test]
async fn open_runs_have_a_limit_until_one_ends() {
    let run = |at: usize| format!("01JZ00000000000000000000{at:02}");
    let mut answers = vec![welcome_1_4()];
    answers.extend((0..32).map(|at| started(at as i64 + 2, &run(at))));
    let ended = json!({ "jsonrpc": "2.0", "method": "run.ended",
        "params": { "run_id": run(7), "end": { "outcome": "cancelled" } } });
    // The decision that lets one of them go on.
    answers.push(started(34, &run(7)));
    answers.push(format!("{ended}\n{}", host(35)));
    answers.push(started(36, &run(32)));
    let data = Data::with_key();
    let _hostd = false_hostd(&data, answers);
    let page = Page::connected(&data).await;
    for _ in 0..32 {
        assert!(page.asks(&ask()).await.is_ok());
    }
    assert_eq!(page.asks(&ask()).await, Err("busy"));
    // Everything else goes on.
    let decide = json!({ "method": "approval.decide",
        "params": { "approval_id": RUN, "decision": "rejected" } });
    assert!(page.asks(&decide.to_string()).await.is_ok());
    assert!(page.asks(&status()).await.is_ok());
    assert!(page.asks(&ask()).await.is_ok());
    assert_eq!(page.asks(&ask()).await, Err("busy"));
}

#[tokio::test]
async fn it_tells_hostd_that_it_reads() {
    let end = json!({ "outcome": "completed", "text": "a".repeat(8192) });
    let event = json!({ "jsonrpc": "2.0", "method": "run.ended",
        "params": { "run_id": RUN, "end": end } });
    let many = format!("{event}\n").repeat(130);
    let data = Data::with_key();
    let answers = vec![welcome_1_4(), started(2, RUN) + &many, host(3), host(4)];
    let hostd = false_hostd(&data, answers);
    let mut page = Page::connected(&data).await;
    page.asks(&ask()).await.unwrap();
    for _ in 0..130 {
        assert_eq!(page.hears().await["event"]["method"], "run.ended");
    }
    assert!(page.asks(&status()).await.is_ok());
    drop(page);
    let heard = hostd.await.unwrap();
    assert_eq!(methods(&heard), ["hello", "ask", "status", "status"]);
}

#[tokio::test]
async fn c_26_the_log_gets_the_states_and_nothing_that_was_said() {
    static LOG: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let canary = "a synthetic secret";
    let bad = answer(3, json!({ "status": "other", "text": canary }));
    let data = Data::with_key();
    let first = false_hostd(&data, vec![welcome_1_4(), started(2, RUN), bad]);
    let log = |code: &str| LOG.lock().unwrap().push(code.to_owned());
    let (bridge, work) = Bridge::new(Some(data.0.clone()), log);
    tokio::spawn(work);
    let heard = Page::listen(&bridge).await;
    let mut page = Page { bridge, heard };
    page.expect_state("running").await;
    let question = json!({ "method": "ask", "params": { "text": canary, "typed": true } });
    assert!(page.asks(&question.to_string()).await.is_ok());
    assert!(page.asks(&status()).await.is_err());
    page.expect_state("bad_answer").await;
    first.await.unwrap();
    let _second = false_hostd(&data, vec![welcome_1_4()]);
    loop {
        if page.hears().await["state"] == "running" {
            break;
        }
    }
    let mut log = LOG.lock().unwrap().clone();
    // It may have looked before the second was there.
    log.retain(|code| code != "bridge.not_running");
    let expected = ["bridge.running", "bridge.bad_answer", "bridge.running"];
    assert_eq!(log, expected);
}

#[tokio::test]
async fn it_connects_only_for_a_page_and_again_after_hostd_has_ended() {
    let data = Data::with_key();
    let (bridge, work) = Bridge::new(Some(data.0.clone()), |_| {});
    tokio::spawn(work);
    let first = false_hostd(&data, vec![welcome_1_4()]);
    assert_eq!(bridge.request(&status()).await, Err("not_running"));
    assert!(!first.is_finished());

    let heard = Page::listen(&bridge).await;
    let mut page = Page { bridge, heard };
    page.expect_state("running").await;
    first.abort();
    page.expect_state("no_answer").await;
    page.expect_state("not_running").await;
    assert_eq!(page.asks(&status()).await, Err("not_running"));

    let _second = false_hostd(&data, vec![welcome_1_4(), host(2)]);
    page.expect_state("running").await;
    assert!(page.asks(&status()).await.is_ok());

    // The page was loaded again. It hears at once what the one before knew, which hears no more.
    let mut old = std::mem::replace(&mut page.heard, Page::listen(&page.bridge).await);
    page.expect_state("running").await;
    assert_eq!(old.recv().await, None);
}

#[tokio::test]
async fn right_after_an_update_the_tray_works_and_the_page_hears_too_old() {
    let data = Data::with_key();
    let _hostd = false_hostd(&data, vec![welcome_of(&key(), 1, 2)]);
    let mut page = Page::open(&data).await;
    page.expect_state("too_old").await;
    assert_eq!(page.asks(&status()).await, Err("too_old"));
    let _hostd = false_hostd(&data, vec![welcome_of(&key(), 1, 2)]);
    // The next try of the page can take the one place.
    drop(page);
    assert!(Client::connect(&data.0).await.is_ok());
}

#[tokio::test]
async fn whoever_does_not_show_the_key_hears_nothing_of_the_page() {
    let data = Data::with_key();
    let hostd = false_hostd(&data, vec![welcome_of(&"cd".repeat(32), 1, 4)]);
    let mut page = Page::open(&data).await;
    page.expect_state("wrong_key").await;
    assert_eq!(page.asks(&ask()).await, Err("wrong_key"));
    assert_eq!(methods(&hostd.await.unwrap()), ["hello"]);
}
