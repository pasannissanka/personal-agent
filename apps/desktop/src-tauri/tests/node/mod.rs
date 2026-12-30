//! A data directory with a false hostd, or with the real one that HN_HOSTD names.
#![allow(dead_code)] // no test uses all of it
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::task::JoinHandle;

const HOST: &str = include_str!("../../../../../specs/fixtures/local-response/v1/valid/host.json");

pub fn key() -> String {
    "ab".repeat(32)
}

/// A data directory of its own, which goes when the test ends.
pub struct Data(pub PathBuf);

impl Data {
    pub fn empty() -> Data {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let count = COUNT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("hn-app-{}-{count}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        make_private(&dir);
        Data(dir)
    }

    /// As a hostd leaves it that has written its key.
    pub fn with_key() -> Data {
        let data = Data::empty();
        make_private(&data.local(""));
        fs::write(data.local("key"), key()).unwrap();
        data
    }

    pub fn local(&self, name: &str) -> PathBuf {
        self.0.join("local").join(name)
    }
}

impl Drop for Data {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn make_private(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    set_mode(dir, 0o700);
}

#[cfg(unix)]
pub fn set_mode(dir: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(dir, fs::Permissions::from_mode(mode)).unwrap();
}
#[cfg(windows)]
pub fn set_mode(_: &Path, _: u32) {}

/// A false hostd for one client. It answers each line with the next of `answers`, and at the end waits until the
/// client leaves. It gives back all that it has heard.
#[cfg(unix)]
pub fn false_hostd(data: &Data, answers: Vec<String>) -> JoinHandle<Vec<Value>> {
    let _ = fs::remove_file(data.local("hostd.sock"));
    let listener = tokio::net::UnixListener::bind(data.local("hostd.sock")).unwrap();
    tokio::spawn(async move { talk(listener.accept().await.unwrap().0, answers).await })
}

#[cfg(windows)]
pub fn false_hostd(data: &Data, answers: Vec<String>) -> JoinHandle<Vec<Value>> {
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

pub async fn talk(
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

pub fn answer(id: i64, result: Value) -> String {
    format!(
        "{}\n",
        json!({ "jsonrpc": "2.0", "id": id, "result": result })
    )
}

pub fn welcome_of(key: &str, major: i64, minor: i64) -> String {
    let version = json!({ "major": major, "minor": minor });
    let result =
        json!({ "status": "welcome", "version": version, "host_version": "1.2.3", "key": key });
    answer(1, result)
}

pub fn welcome() -> String {
    welcome_of(&key(), 1, 1)
}

pub fn refused(id: i64) -> String {
    answer(id, json!({ "status": "refused", "code": "busy" }))
}

pub fn result_of(fixture: &str) -> Value {
    serde_json::from_str::<Value>(fixture).unwrap()["result"].take()
}

pub fn host(id: i64) -> String {
    answer(id, result_of(HOST))
}

pub fn methods(heard: &[Value]) -> Vec<&str> {
    heard
        .iter()
        .map(|line| line["method"].as_str().unwrap())
        .collect()
}

/// Ends with the test.
pub struct Hostd(pub std::process::Child);

impl Hostd {
    /// The real one, that HN_HOSTD names.
    pub fn start(data: &Data) -> Hostd {
        let program = std::env::var_os("HN_HOSTD").expect("HN_HOSTD names a hostd");
        let mut command = Command::new(program);
        // A runner has no keychain.
        command
            .env("HN_DATA_DIR", &data.0)
            .env("HN_NODE_KEY_PLACE", "file");
        Hostd(command.stdin(Stdio::null()).spawn().unwrap())
    }
}

impl Drop for Hostd {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
