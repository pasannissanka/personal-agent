//! The client of hostd against a false hostd, and with `--ignored` against the real one that HN_HOSTD names.
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use hn_desktop::hostd::{Client, Failure, Overview, Refusal, Watch, code_of};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::task::JoinHandle;

macro_rules! fixture {
    ($file:literal) => {
        include_str!(concat!("../../../../specs/fixtures/", $file))
    };
}

const HOST: &str = fixture!("local-response/v1/valid/host.json");
const APPROVALS: &str = fixture!("local-response/v1/valid/approvals.json");
const QUESTIONS: &str = fixture!("local-response/v1/valid/questions.json");
const EVENT: &str = fixture!("local-event/v1/valid/run-progress-model.json");
const HOLD_LOCK: &str = "HN_TEST_HOLD_LOCK";

fn key() -> String {
    "ab".repeat(32)
}

/// A data directory of its own, which goes when the test ends.
struct Data(PathBuf);

impl Data {
    fn empty() -> Data {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let count = COUNT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("hn-app-{}-{count}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        make_private(&dir);
        Data(dir)
    }

    /// As a hostd leaves it that has written its key.
    fn with_key() -> Data {
        let data = Data::empty();
        make_private(&data.local(""));
        fs::write(data.local("key"), key()).unwrap();
        data
    }

    fn local(&self, name: &str) -> PathBuf {
        self.0.join("local").join(name)
    }
}

impl Drop for Data {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn make_private(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    set_mode(dir, 0o700);
}

#[cfg(unix)]
fn set_mode(dir: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(dir, fs::Permissions::from_mode(mode)).unwrap();
}
#[cfg(windows)]
fn set_mode(_: &Path, _: u32) {}

/// A false hostd for one client. It answers each line with the next of `answers`, and at the end waits until the
/// client leaves. It gives back all that it has heard.
#[cfg(unix)]
fn false_hostd(data: &Data, answers: Vec<String>) -> JoinHandle<Vec<Value>> {
    let listener = tokio::net::UnixListener::bind(data.local("hostd.sock")).unwrap();
    tokio::spawn(async move { talk(listener.accept().await.unwrap().0, answers).await })
}

#[cfg(windows)]
fn false_hostd(data: &Data, answers: Vec<String>) -> JoinHandle<Vec<Value>> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let id =
        (u128::from(std::process::id()) << 32) | u128::from(COUNT.fetch_add(1, Ordering::Relaxed));
    let name = format!(r"\\.\pipe\homenode-{id:032x}");
    let server = tokio::net::windows::named_pipe::ServerOptions::new()
        .first_pipe_instance(true)
        .create(&name)
        .unwrap();
    fs::write(data.local("pipe"), name).unwrap();
    tokio::spawn(async move {
        server.connect().await.unwrap();
        talk(server, answers).await
    })
}

async fn talk(
    stream: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    answers: Vec<String>,
) -> Vec<Value> {
    let mut stream = BufReader::new(stream);
    let mut heard = Vec::new();
    for answer in answers {
        let mut line = String::new();
        if stream.read_line(&mut line).await.unwrap_or(0) == 0 {
            return heard;
        }
        heard.push(serde_json::from_str(&line).unwrap());
        // The client may have left on purpose.
        let _ = stream.write_all(answer.as_bytes()).await;
    }
    let mut rest = String::new();
    let _ = stream.read_to_string(&mut rest).await;
    heard.extend(rest.lines().map(|line| serde_json::from_str(line).unwrap()));
    heard
}

fn answer(id: i64, result: Value) -> String {
    format!(
        "{}\n",
        json!({ "jsonrpc": "2.0", "id": id, "result": result })
    )
}

fn welcome_of(key: &str, major: i64, minor: i64) -> String {
    let version = json!({ "major": major, "minor": minor });
    let result =
        json!({ "status": "welcome", "version": version, "host_version": "1.2.3", "key": key });
    answer(1, result)
}

fn welcome() -> String {
    welcome_of(&key(), 1, 1)
}

fn refused(id: i64) -> String {
    answer(id, json!({ "status": "refused", "code": "busy" }))
}

fn result_of(fixture: &str) -> Value {
    serde_json::from_str::<Value>(fixture).unwrap()["result"].take()
}

fn host(id: i64) -> String {
    answer(id, result_of(HOST))
}

fn methods(heard: &[Value]) -> Vec<&str> {
    heard
        .iter()
        .map(|line| line["method"].as_str().unwrap())
        .collect()
}

/// Why a client cannot use a hostd that answers `hello` like this, and what that hostd has heard.
async fn meets(answer: String) -> (Option<Failure>, Vec<Value>) {
    let data = Data::with_key();
    let hostd = false_hostd(&data, vec![answer]);
    let failure = Client::connect(&data.0).await.err();
    (failure, hostd.await.unwrap())
}

#[tokio::test]
async fn whoever_does_not_show_the_key_hears_nothing_but_hello() {
    let hello = json!({
        "jsonrpc": "2.0", "id": 1, "method": "hello", "params": { "version": { "major": 1, "minor": 1 } }
    });
    let event: Value = serde_json::from_str(EVENT).unwrap();
    let redirect =
        json!({ "status": "moved", "to": r"\\.\pipe\homenode-00000000000000000000000000000000" });
    for (said, expected) in [
        (welcome_of(&"cd".repeat(32), 1, 1), Failure::WrongKey),
        // Its version counts only once the key is right.
        (welcome_of(&"cd".repeat(32), 2, 0), Failure::WrongKey),
        (welcome_of("", 1, 1), Failure::BadAnswer),
        (
            welcome().replace("\"id\":1", "\"id\":2"),
            Failure::BadAnswer,
        ),
        (host(1), Failure::BadAnswer),
        (refused(1), Failure::BadAnswer),
        (answer(1, redirect), Failure::BadAnswer),
        (format!("{event}\n{}", welcome()), Failure::BadAnswer),
        ("not JSON\n".to_owned(), Failure::BadAnswer),
        ("x".repeat(100_000), Failure::BadAnswer),
    ] {
        let start: String = said.chars().take(200).collect();
        let (failure, heard) = meets(said).await;
        assert_eq!(failure, Some(expected), "{start}");
        assert_eq!(heard, std::slice::from_ref(&hello), "{start}");
    }
}

#[tokio::test]
async fn an_older_and_a_newer_hostd_are_two_states() {
    let unsupported = |major: i64| {
        let version = json!({ "major": major, "minor": 0 });
        answer(
            1,
            json!({ "status": "unsupported_version", "version": version }),
        )
    };
    for (said, expected) in [
        (welcome_of(&key(), 1, 0), Failure::TooOld),
        (unsupported(0), Failure::TooOld),
        (unsupported(2), Failure::TooNew),
        (welcome_of(&key(), 2, 0), Failure::TooNew),
    ] {
        let (failure, heard) = meets(said).await;
        assert_eq!(failure, Some(expected));
        assert_eq!(methods(&heard), ["hello"]);
    }
    // A newer minor only adds to the contract.
    let (failure, _) = meets(welcome_of(&key(), 1, 9)).await;
    assert_eq!(failure, None);
}

#[tokio::test(start_paused = true)]
async fn a_hostd_that_says_nothing_does_not_hold_the_app() {
    let data = Data::with_key();
    let hostd = false_hostd(&data, Vec::new());
    let failure = Client::connect(&data.0).await.err();
    assert_eq!(failure, Some(Failure::NoAnswer));
    assert_eq!(methods(&hostd.await.unwrap()), ["hello"]);
}

#[tokio::test]
async fn without_hostd_or_with_what_a_crash_left_it_is_not_running() {
    let data = Data::empty();
    let failure = async |dir: &Path| Client::connect(dir).await.err();
    assert_eq!(
        failure(&data.0.join("none")).await,
        Some(Failure::NotRunning)
    );
    assert_eq!(failure(&data.0).await, Some(Failure::NotRunning));
    // A database that nobody has locked.
    fs::write(data.0.join("lock.db-shm"), [0; 32768]).unwrap();
    assert_eq!(failure(&data.0).await, Some(Failure::NotRunning));

    let left = Data::with_key();
    fs::write(left.local("hostd.sock"), "").unwrap();
    let unused = format!(r"\\.\pipe\homenode-{}", "f".repeat(32));
    fs::write(left.local("pipe"), unused).unwrap();
    assert_eq!(failure(&left.0).await, Some(Failure::NotRunning));
}

/// Not a test of its own: the process below runs it to hold the lock, because no process sees its own on Linux.
#[test]
fn holds_the_lock_when_asked() {
    let Some(path) = std::env::var_os(HOLD_LOCK) else {
        return;
    };
    let file = fs::File::options().read(true).write(true).open(path);
    let file = file.unwrap();
    #[cfg(unix)]
    rustix::fs::fcntl_lock(&file, rustix::fs::FlockOperation::LockExclusive).unwrap();
    #[cfg(windows)]
    file.lock().unwrap();
    println!("locked");
    // Until the test lets go of the other end.
    let _ = std::io::stdin().read_line(&mut String::new());
    drop(file);
}

#[tokio::test]
async fn a_hostd_that_has_the_directory_and_does_not_listen_is_starting() {
    use std::io::{BufRead, BufReader};
    let data = Data::with_key();
    let lock = data.0.join("lock.db-shm");
    fs::write(&lock, [0; 32768]).unwrap();
    let mut holder = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "holds_the_lock_when_asked", "--nocapture"])
        .env(HOLD_LOCK, &lock)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(holder.stdout.take().unwrap()).lines();
    assert!(lines.any(|line| line.unwrap().contains("locked")));
    let failure = Client::connect(&data.0).await.err();
    drop(holder.stdin.take());
    holder.wait().unwrap();
    assert_eq!(failure, Some(Failure::Starting));
    let failure = Client::connect(&data.0).await.err();
    assert_eq!(failure, Some(Failure::NotRunning));
}

#[cfg(unix)]
#[tokio::test]
async fn a_directory_that_others_can_change_is_refused_before_connecting() {
    let data = Data::with_key();
    let hostd = false_hostd(&data, vec![welcome()]);
    let local = data.local("");
    for (dir, mode) in [(&data.0, 0o720), (&data.0, 0o702), (&local, 0o750)] {
        set_mode(dir, mode);
        let failure = Client::connect(&data.0).await.err();
        assert_eq!(failure, Some(Failure::UnsafeDirectory), "{mode:o}");
        set_mode(dir, 0o700);
    }
    // Judged before anything in it is looked at.
    let bare = Data::empty();
    set_mode(&bare.0, 0o770);
    let failure = Client::connect(&bare.0).await.err();
    assert_eq!(failure, Some(Failure::UnsafeDirectory));

    let other = Data::empty();
    std::os::unix::fs::symlink(data.local(""), other.0.join("local")).unwrap();
    let failure = Client::connect(&other.0).await.err();
    assert_eq!(failure, Some(Failure::UnsafeDirectory));
    assert!(!hostd.is_finished());
    assert_eq!(Client::connect(&data.0).await.err(), None);
    assert_eq!(methods(&hostd.await.unwrap()), ["hello"]);
}

#[tokio::test]
async fn it_asks_for_the_status_and_stops_hostd() {
    let data = Data::with_key();
    let ack = answer(4, json!({ "status": "ack" }));
    let hostd = false_hostd(&data, vec![welcome(), refused(2), host(3), ack]);
    let mut client = Client::connect(&data.0).await.unwrap();
    // A no leaves the connection as it is.
    let refusal = Failure::Refused(Refusal::Busy);
    assert_eq!(client.status().await, Err(refusal));
    assert_eq!(client.status().await.unwrap().host_version, "0.1.0");
    assert_eq!(client.stop().await, Ok(()));
    let heard = hostd.await.unwrap();
    assert_eq!(methods(&heard), ["hello", "status", "status", "stop"]);
}

#[tokio::test]
async fn it_reads_the_lists_page_by_page() {
    let approvals = result_of(APPROVALS);
    let questions = result_of(QUESTIONS);
    let page = |id: i64, list: &Value, more: bool| {
        let mut page = list.clone();
        page["more"] = more.into();
        answer(id, page)
    };
    let data = Data::with_key();
    let answers = vec![
        welcome(),
        page(2, &approvals, true),
        page(3, &approvals, false),
        page(4, &questions, true),
        page(5, &questions, false),
    ];
    let hostd = false_hostd(&data, answers);
    let mut client = Client::connect(&data.0).await.unwrap();
    let count = |list: &Value| list["items"].as_array().unwrap().len();
    assert_eq!(
        client.approvals().await.unwrap().len(),
        2 * count(&approvals)
    );
    assert_eq!(
        client.questions().await.unwrap().len(),
        2 * count(&questions)
    );
    drop(client);
    let heard = hostd.await.unwrap();
    let last = |list: &Value| list["items"].as_array().unwrap().last().unwrap()["id"].clone();
    let after: Vec<_> = heard[1..]
        .iter()
        .map(|line| line["params"].clone())
        .collect();
    let expected = [
        json!({}),
        json!({ "after": last(&approvals) }),
        json!({}),
        json!({ "after": last(&questions) }),
    ];
    assert_eq!(after, expected);
}

#[tokio::test]
async fn an_answer_that_breaks_the_contract_ends_the_connection() {
    let data = Data::with_key();
    let hostd = false_hostd(&data, vec![welcome(), host(9)]);
    let mut client = Client::connect(&data.0).await.unwrap();
    assert_eq!(client.status().await, Err(Failure::BadAnswer));
    assert_eq!(client.status().await, Err(Failure::NoAnswer));
    assert_eq!(methods(&hostd.await.unwrap()), ["hello", "status"]);
}

#[tokio::test]
async fn it_counts_what_waits_for_the_user() {
    let data = Data::with_key();
    let answers = vec![
        welcome(),
        host(2),
        answer(3, result_of(APPROVALS)),
        answer(4, result_of(QUESTIONS)),
    ];
    let hostd = false_hostd(&data, answers);
    let mut watch = Watch::new(data.0.clone());
    let seen = watch.look().await.unwrap();
    assert_eq!((seen.approvals, seen.questions), (Some(1), Some(1)));
    drop(watch);
    let heard = hostd.await.unwrap();
    // It asks and shows. It decides nothing (C-13).
    let expected = ["hello", "status", "approval.list", "question.list"];
    assert_eq!(methods(&heard), expected);
}

#[tokio::test]
async fn a_list_that_hostd_refuses_does_not_hide_its_state() {
    let data = Data::with_key();
    let answers = vec![
        welcome(),
        host(2),
        refused(3),
        answer(4, result_of(QUESTIONS)),
    ];
    let _hostd = false_hostd(&data, answers);
    let seen = Watch::new(data.0.clone()).look().await.unwrap();
    assert_eq!((seen.approvals, seen.questions), (None, Some(1)));
}

/// Ends when `program` does, and ends it with the test.
struct Hostd(std::process::Child);

impl Drop for Hostd {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Follows the state until it has this code.
async fn wait_for(data: &Data, code: &str) -> Result<Overview, Failure> {
    let mut watch = Watch::new(data.0.clone());
    let until = Instant::now() + Duration::from_secs(60);
    loop {
        let state = watch.look().await;
        if code_of(&state) == code {
            return state;
        }
        assert!(Instant::now() < until, "{} and not {code}", code_of(&state));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
#[ignore = "needs HN_HOSTD, the path of a built hostd"]
async fn it_works_with_the_real_hostd() {
    let program = std::env::var_os("HN_HOSTD").expect("HN_HOSTD names a hostd");
    let data = Data::empty();
    assert_eq!(
        code_of(&wait_for(&data, "node.not_running").await),
        "node.not_running"
    );
    let start = || {
        let mut command = Command::new(&program);
        // A runner has no keychain.
        command
            .env("HN_DATA_DIR", &data.0)
            .env("HN_NODE_KEY_PLACE", "file");
        Hostd(command.stdin(Stdio::null()).spawn().unwrap())
    };
    let mut hostd = start();
    let seen = wait_for(&data, "node.running").await.unwrap();
    assert!(!seen.status.host_version.is_empty());
    assert!(seen.status.budget.is_some());
    assert_eq!((seen.approvals, seen.questions), (Some(0), Some(0)));

    let mut client = Client::connect(&data.0).await.unwrap();
    assert_eq!(client.approvals().await.unwrap().len(), 0);
    assert_eq!(client.questions().await.unwrap().len(), 0);

    // The key of another hostd.
    let own = fs::read_to_string(data.local("key")).unwrap();
    fs::write(data.local("key"), key()).unwrap();
    assert_eq!(
        Client::connect(&data.0).await.err(),
        Some(Failure::WrongKey)
    );
    // As in the time before it listens: it holds the lock and has no key there.
    fs::remove_file(data.local("key")).unwrap();
    assert_eq!(
        Client::connect(&data.0).await.err(),
        Some(Failure::Starting)
    );
    fs::write(data.local("key"), own).unwrap();

    // The app sees that this hostd ends and that the next one is there.
    let mut watch = Watch::new(data.0.clone());
    assert_eq!(code_of(&watch.look().await), "node.running");
    client.stop().await.unwrap();
    assert!(hostd.0.wait().unwrap().success());
    assert_eq!(watch.look().await.err(), Some(Failure::NotRunning));
    let _next = start();
    let until = Instant::now() + Duration::from_secs(60);
    while watch.look().await.is_err() {
        assert!(Instant::now() < until);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}
