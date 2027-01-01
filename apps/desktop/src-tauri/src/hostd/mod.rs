//! A client of hostd's local endpoint, on the types that are generated from the contract (ADR-0046). Each wait
//! for hostd has a time limit. The few small files are read directly, so run it beside the window, not in its thread.
//!
//! `TooOld` and `TooNew` can come from someone who has not shown the key. Show them, and do nothing else on them.
mod bridge;
mod marks;
mod places;
mod setup;

use std::path::{Path, PathBuf};
use std::time::Duration;

use hn_specs::generated::local_event::LocalEvent;
use hn_specs::generated::local_request as request;
use hn_specs::generated::local_response as response;
use request::LocalRequest;
use response::{LocalResponse, LocalResponseResult};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::time::timeout;

pub use bridge::{Bridge, MAX_REQUEST_BYTES, Sink};
pub use marks::{FailedVersion, failed_version};
pub use places::data_dir;
pub use response::{
    LocalResponseApprovalsItemsItem as Approval, LocalResponseHostAgents as Agents,
    LocalResponseHostBudget as Budget, LocalResponseQuestionsItemsItem as Question,
    LocalResponseRefusedCode as Refusal,
};
pub use setup::Setup;

/// The version of the contract that the tray needs: `question.list` came with 1.1. hostd can know a later minor
/// version, and sends nothing of it to this app. The page needs a later one (bridge.rs).
const VERSION: request::LocalRequestHelloParamsVersion =
    request::LocalRequestHelloParamsVersion { major: 1, minor: 1 };

const HELLO_LIMIT: Duration = Duration::from_secs(5);
const REQUEST_LIMIT: Duration = Duration::from_secs(10);
/// One message of hostd, such as a page of a list.
const MAX_MESSAGE_BYTES: usize = 16 * 1024 * 1024;
/// Before it has shown the key: whoever listens there could send anything.
const MAX_WELCOME_BYTES: usize = 4096;
/// Of a list. hostd puts up to 50 entries on a page.
const MAX_PAGES: usize = 100;

/// Why there is no connection, or no answer. It holds nothing from a message (C-26).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    NotRunning,
    /// A hostd has the data directory, but does not listen: it starts, or it is about to end.
    Starting,
    /// hostd is older than this app can use.
    TooOld,
    /// hostd is newer than this app knows.
    TooNew,
    /// What answers is not the hostd of this data directory.
    WrongKey,
    /// Another user could have changed the data directory.
    UnsafeDirectory,
    /// It took too long, or the connection ended.
    NoAnswer,
    /// It broke the contract.
    BadAnswer,
    /// hostd understood and said no.
    Refused(Refusal),
}

/// What `status` says, as far as the app shows it.
#[derive(Clone, Debug, PartialEq)]
pub struct Status {
    pub host_version: String,
    pub agents: Agents,
    pub budget: Option<Budget>,
}

/// All that the app shows of a running hostd.
#[derive(Clone, Debug, PartialEq)]
pub struct Overview {
    pub status: Status,
    /// How many calls wait for the user's yes, and how many questions for an answer. None when hostd did not tell.
    pub approvals: Option<usize>,
    pub questions: Option<usize>,
}

/// A connection to a hostd that has shown its key.
pub struct Client {
    /// None after a failure or a request that was given up: a late answer would be taken for the next one.
    lines: Option<Lines>,
    last_id: i64,
}

impl Client {
    /// Connects to the hostd of this data directory. Sends nothing but `hello` before hostd has shown its key.
    pub async fn connect(data_dir: &Path) -> Result<Client, Failure> {
        let lines = Some(connect(data_dir, VERSION).await?);
        let last_id = HELLO_ID;
        Ok(Client { lines, last_id })
    }

    /// Sends one request and waits for its answer. After a failure the connection is closed.
    async fn ask(
        &mut self,
        request: impl FnOnce(i64) -> LocalRequest,
    ) -> Result<LocalResponseResult, Failure> {
        let mut lines = self.lines.take().ok_or(Failure::NoAnswer)?;
        self.last_id += 1;
        let id = self.last_id;
        let request = request(id);
        let exchange = async {
            lines.send(&request).await?;
            loop {
                let line = lines.next(MAX_MESSAGE_BYTES).await?;
                // About a run of this connection. The tray asks for none.
                if serde_json::from_slice::<LocalEvent>(&line).is_err() {
                    return answer_to(id, &line);
                }
            }
        };
        let result = timeout(REQUEST_LIMIT, exchange)
            .await
            .unwrap_or(Err(Failure::NoAnswer))?;
        self.lines = Some(lines);
        match result {
            LocalResponseResult::Refused { code, .. } => Err(Failure::Refused(code)),
            result => Ok(result),
        }
    }

    pub async fn status(&mut self) -> Result<Status, Failure> {
        let status = |id| LocalRequest::Status {
            id,
            jsonrpc: request::LocalRequestStatusJsonrpc::X20,
            params: request::LocalRequestStatusParams {},
        };
        match self.ask(status).await? {
            LocalResponseResult::Host {
                host_version,
                agents,
                budget,
                ..
            } => Ok(Status {
                host_version: host_version.to_string(),
                agents,
                budget,
            }),
            _ => Err(Failure::BadAnswer),
        }
    }

    /// Stops hostd, and with it every run that is not paused.
    pub async fn stop(mut self) -> Result<(), Failure> {
        let stop = |id| LocalRequest::Stop {
            id,
            jsonrpc: request::LocalRequestStopJsonrpc::X20,
            params: request::LocalRequestStopParams {},
        };
        match self.ask(stop).await? {
            LocalResponseResult::Ack => Ok(()),
            _ => Err(Failure::BadAnswer),
        }
    }

    /// All that wait for the user's yes. A model wrote the arguments: show them as plain text.
    pub async fn approvals(&mut self) -> Result<Vec<Approval>, Failure> {
        let mut all: Vec<Approval> = Vec::new();
        for _ in 0..MAX_PAGES {
            let after = all.last().map(|last| last.id.parse()).transpose();
            let after = after.map_err(|_| Failure::BadAnswer)?;
            let list = |id| LocalRequest::ApprovalList {
                id,
                jsonrpc: request::LocalRequestApprovalListJsonrpc::X20,
                params: request::LocalRequestApprovalListParams { after },
            };
            match self.ask(list).await? {
                LocalResponseResult::Approvals { items, more } => {
                    let is_last = !more || items.is_empty();
                    all.extend(items);
                    if is_last {
                        return Ok(all);
                    }
                }
                _ => return Err(Failure::BadAnswer),
            }
        }
        Err(Failure::BadAnswer)
    }

    /// All that runs ask the user. A model wrote the questions and the choices: show them as plain text.
    pub async fn questions(&mut self) -> Result<Vec<Question>, Failure> {
        let mut all: Vec<Question> = Vec::new();
        for _ in 0..MAX_PAGES {
            let after = all.last().map(|last| last.id.parse()).transpose();
            let after = after.map_err(|_| Failure::BadAnswer)?;
            let list = |id| LocalRequest::QuestionList {
                id,
                jsonrpc: request::LocalRequestQuestionListJsonrpc::X20,
                params: request::LocalRequestQuestionListParams { after },
            };
            match self.ask(list).await? {
                LocalResponseResult::Questions { items, more } => {
                    let is_last = !more || items.is_empty();
                    all.extend(items);
                    if is_last {
                        return Ok(all);
                    }
                }
                _ => return Err(Failure::BadAnswer),
            }
        }
        Err(Failure::BadAnswer)
    }
}

/// Every hostd starts the ids of a connection anew, so the first is always the one of `hello`.
const HELLO_ID: i64 = 1;

/// A connection to the hostd of this data directory that has shown its key and knows this version of the contract.
async fn connect(
    data_dir: &Path,
    version: request::LocalRequestHelloParamsVersion,
) -> Result<Lines, Failure> {
    let result = timeout(HELLO_LIMIT, greet(data_dir, version)).await;
    match result.unwrap_or(Err(Failure::NoAnswer)) {
        Err(Failure::NotRunning) if places::is_taken(data_dir) => Err(Failure::Starting),
        other => other,
    }
}

async fn greet(
    data_dir: &Path,
    own: request::LocalRequestHelloParamsVersion,
) -> Result<Lines, Failure> {
    use std::cmp::Ordering;
    let (own_key, stream) = places::open(data_dir).await?;
    let mut lines = Lines::new(stream);
    let hello = LocalRequest::Hello {
        id: HELLO_ID,
        jsonrpc: request::LocalRequestHelloJsonrpc::X20,
        params: request::LocalRequestHelloParams { version: own },
    };
    lines.send(&hello).await?;
    let line = lines.next(MAX_WELCOME_BYTES).await?;
    match answer_to(HELLO_ID, &line)? {
        LocalResponseResult::Welcome { key, version, .. } => {
            if *key != own_key {
                return Err(Failure::WrongKey);
            }
            match version.major.cmp(&own.major) {
                Ordering::Less => Err(Failure::TooOld),
                Ordering::Greater => Err(Failure::TooNew),
                Ordering::Equal if version.minor < own.minor => Err(Failure::TooOld),
                Ordering::Equal => Ok(lines),
            }
        }
        LocalResponseResult::UnsupportedVersion { version } => {
            match version.major.cmp(&own.major) {
                Ordering::Less => Err(Failure::TooOld),
                Ordering::Greater => Err(Failure::TooNew),
                Ordering::Equal => Err(Failure::BadAnswer),
            }
        }
        _ => Err(Failure::BadAnswer),
    }
}

/// Messages to and from hostd, one on each line.
struct Lines {
    stream: BufReader<places::Stream>,
    /// The start of the next message.
    part: Vec<u8>,
}

impl Lines {
    fn new(stream: places::Stream) -> Lines {
        let stream = BufReader::new(stream);
        let part = Vec::new();
        Lines { stream, part }
    }

    async fn send(&mut self, frame: &impl serde::Serialize) -> Result<(), Failure> {
        let mut line = serde_json::to_vec(frame).map_err(|_| Failure::BadAnswer)?;
        line.push(b'\n');
        let gone = |_: std::io::Error| Failure::NoAnswer;
        self.stream.write_all(&line).await.map_err(gone)?;
        self.stream.flush().await.map_err(gone)
    }

    /// One line without its end. A longer one than `max` is not kept. When the caller gives up waiting, nothing of the
    /// message is lost.
    async fn next(&mut self, max: usize) -> Result<Vec<u8>, Failure> {
        loop {
            let bytes = self
                .stream
                .fill_buf()
                .await
                .map_err(|_| Failure::NoAnswer)?;
            if bytes.is_empty() {
                return Err(Failure::NoAnswer);
            }
            let end = bytes.iter().position(|&byte| byte == b'\n');
            let part = &bytes[..end.unwrap_or(bytes.len())];
            if self.part.len() + part.len() > max {
                return Err(Failure::BadAnswer);
            }
            self.part.extend_from_slice(part);
            let used = part.len() + usize::from(end.is_some());
            self.stream.consume(used);
            if end.is_some() {
                return Ok(std::mem::take(&mut self.part));
            }
        }
    }
}

fn answer_to(id: i64, line: &[u8]) -> Result<LocalResponseResult, Failure> {
    match serde_json::from_slice::<LocalResponse>(line) {
        Ok(answer) if answer.id == id => Ok(answer.result),
        _ => Err(Failure::BadAnswer),
    }
}

/// Looks at the hostd of one data directory again and again, over one connection as long as that works.
pub struct Watch {
    data_dir: PathBuf,
    client: Option<Client>,
}

impl Watch {
    pub fn new(data_dir: PathBuf) -> Watch {
        let client = None;
        Watch { data_dir, client }
    }

    pub async fn look(&mut self) -> Result<Overview, Failure> {
        if let Some(open) = self.client.take()
            && let Ok(seen) = self.look_with(open).await
        {
            return Ok(seen);
        }
        // There was none, or its hostd has ended. Another one can be there already.
        let open = Client::connect(&self.data_dir).await?;
        self.look_with(open).await
    }

    async fn look_with(&mut self, mut open: Client) -> Result<Overview, Failure> {
        let seen = Overview {
            status: open.status().await?,
            approvals: open.approvals().await.ok().map(|all| all.len()),
            questions: open.questions().await.ok().map(|all| all.len()),
        };
        self.client = Some(open);
        Ok(seen)
    }
}

impl Failure {
    /// For the log and for the page: nothing else about it (C-26).
    pub fn code(self) -> &'static str {
        match self {
            Failure::NotRunning => "not_running",
            Failure::Starting => "starting",
            Failure::TooOld => "too_old",
            Failure::TooNew => "too_new",
            Failure::WrongKey => "wrong_key",
            Failure::UnsafeDirectory => "unsafe_directory",
            Failure::NoAnswer => "no_answer",
            Failure::BadAnswer => "bad_answer",
            Failure::Refused(_) => "refused",
        }
    }
}

/// The state for the log: a code and nothing else (C-26).
pub fn code_of(state: &Result<Overview, Failure>) -> String {
    let code = state
        .as_ref()
        .map_or_else(|failure| failure.code(), |_| "running");
    format!("node.{code}")
}

#[cfg(test)]
mod tests {
    use super::{Agents, Failure, Overview, Refusal, Status, VERSION, code_of};

    #[test]
    fn c_26_the_log_gets_a_code_and_nothing_that_hostd_said() {
        let agents: Agents = serde_json::from_str(r#"{"status":"ready"}"#).unwrap();
        let host_version = "synthetic-version".to_owned();
        let running = Status {
            host_version,
            agents,
            budget: None,
        };
        let running = Overview {
            status: running,
            approvals: Some(1),
            questions: Some(0),
        };
        assert_eq!(code_of(&Ok(running)), "node.running");
        let refused = Failure::Refused(Refusal::Busy);
        assert_eq!(code_of(&Err(refused)), "node.refused");
    }

    #[test]
    fn the_hostd_of_this_repository_knows_the_version_of_the_app() {
        let source = include_str!("../../../../../packages/spec-schema/src/index.ts");
        let start = format!("LOCAL_VERSION = {{ major: {}, minor: ", VERSION.major);
        let (_, rest) = source.split_once(&start).expect("the same major version");
        let (minor, _) = rest.split_once(' ').unwrap();
        assert!(VERSION.minor <= minor.parse::<i64>().unwrap());
    }
}
