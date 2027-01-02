//! What the page of the app may ask of hostd, over a connection of its own (ADR-0046). The page gets the answers, the
//! events of its runs and the state of the connection. It never gets the key, the name of the socket or a path (C-21).
//!
//! The page is treated as if it could go wrong: only requests on the list below pass, and all have limits.
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use hn_specs::generated::ipc_error::IpcError;
use hn_specs::generated::local_event::LocalEvent;
use hn_specs::generated::local_request as request;
use hn_specs::generated::local_response::{LocalResponse, LocalResponseResult as Answer};
use request::{LocalRequest, LocalRequestQuestionAnswerParamsAnswer as QuestionAnswer};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{Instant, sleep_until, timeout};

use super::{Failure, HELLO_ID, Lines, MAX_MESSAGE_BYTES, connect};

/// Later than the one of the tray, which works with an older hostd too: 1.2 brought the conversations, 1.3 the surfaces,
/// and 1.4 the time of the last change of the setup.
const VERSION: request::LocalRequestHelloParamsVersion =
    request::LocalRequestHelloParamsVersion { major: 1, minor: 4 };

/// One request of the page. The longest question fits, also when each character is escaped. hostd takes 1 MiB.
pub const MAX_REQUEST_BYTES: usize = 512 * 1024;
/// Of a question or an answer, counted as hostd does.
const MAX_TEXT: usize = 65536;
/// Requests without an answer. hostd takes 16 of one connection.
const MAX_OPEN_REQUESTS: usize = 8;
/// Requests for a surface without an answer. One can be 2 MiB, and hostd drops a client at 4 MiB that it has not read.
const MAX_OPEN_SURFACES: usize = 1;
/// Runs that have not ended, before the page may ask for another one. A decision or an answer always passes, because
/// it is what lets a run go on and end.
const MAX_OPEN_RUNS: usize = 32;
const ANSWER_LIMIT: Duration = Duration::from_secs(60);
const SEND_LIMIT: Duration = Duration::from_secs(10);
/// Between two tries to connect.
const PAUSE: Duration = Duration::from_secs(2);
/// After this much hostd hears that somebody still reads. On Windows it cannot see that, and drops who is silent.
const CONFIRM_BYTES: usize = 1024 * 1024;

/// Takes what the page is told: `{"kind":"node","state":<code>}` or `{"kind":"run","event":<of the contract>}`.
pub type Sink = Box<dyn Fn(Value) + Send>;
type Reply = oneshot::Sender<Result<Value, &'static str>>;

/// The answers that fit a request, besides `refused`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Expected {
    Host,
    Started,
    Ack,
    Approvals,
    Questions,
    Conversations,
    Conversation,
    Surface,
    Memory,
    Objects,
}

/// The list of what the page may ask. All else is refused, also what the contract gets later.
fn expected_for(request: &LocalRequest) -> Option<Expected> {
    match request {
        LocalRequest::Status { .. } => Some(Expected::Host),
        LocalRequest::Ask { .. }
        | LocalRequest::ApprovalDecide { .. }
        | LocalRequest::QuestionAnswer { .. } => Some(Expected::Started),
        LocalRequest::RunCancel { .. }
        | LocalRequest::ConversationDelete { .. }
        | LocalRequest::MemoryPromote { .. }
        | LocalRequest::MemoryDiscard { .. } => Some(Expected::Ack),
        LocalRequest::ApprovalList { .. } => Some(Expected::Approvals),
        LocalRequest::QuestionList { .. } => Some(Expected::Questions),
        LocalRequest::ConversationList { .. } => Some(Expected::Conversations),
        LocalRequest::ConversationRead { .. } => Some(Expected::Conversation),
        LocalRequest::SurfaceRead { .. } => Some(Expected::Surface),
        LocalRequest::MemoryList { .. } => Some(Expected::Memory),
        LocalRequest::ObjectList { .. } => Some(Expected::Objects),
        _ => None,
    }
}

impl Expected {
    fn fits(self, answer: &Answer) -> bool {
        matches!(
            (self, answer),
            (_, Answer::Refused { .. })
                | (Expected::Host, Answer::Host { .. })
                | (Expected::Started, Answer::Started { .. })
                | (Expected::Ack, Answer::Ack)
                | (Expected::Approvals, Answer::Approvals { .. })
                | (Expected::Questions, Answer::Questions { .. })
                | (Expected::Conversations, Answer::Conversations { .. })
                | (Expected::Conversation, Answer::Conversation { .. })
                | (Expected::Surface, Answer::Surface { .. })
                | (Expected::Memory, Answer::Memory { .. })
                | (Expected::Objects, Answer::Objects { .. })
        )
    }
}

/// hostd ends the connection at a request that breaks the contract, and with it the news of every run. The generated
/// types leave out two of its limits.
fn is_within_limits(request: &LocalRequest) -> bool {
    let is_short = |text: &str| text.encode_utf16().count() <= MAX_TEXT;
    match request {
        LocalRequest::Ask { params, .. } => is_short(&params.text),
        LocalRequest::QuestionAnswer { params, .. } => match &params.answer {
            QuestionAnswer::Text { text, .. } => is_short(text),
            QuestionAnswer::Choice { index } => (0..=7).contains(index),
        },
        _ => true,
    }
}

/// A request that has passed. `frame` still needs its id.
struct Checked {
    frame: Value,
    expected: Expected,
}

/// `{"method":…,"params":…}` as text, and nothing else in it. Gives it back with an id that the sender replaces.
pub(super) fn parse(text: &str, max: usize) -> Result<(Value, LocalRequest), &'static str> {
    if text.len() > max {
        return Err("too_large");
    }
    let mut frame: Value = serde_json::from_str(text).map_err(|_| "invalid")?;
    let fields = frame.as_object_mut().ok_or("invalid")?;
    if fields.keys().any(|key| key != "method" && key != "params") {
        return Err("invalid");
    }
    fields.insert("jsonrpc".to_owned(), json!("2.0"));
    fields.insert("id".to_owned(), json!(0));
    let request = read(&frame).ok_or("invalid")?;
    Ok((frame, request))
}

fn check(text: &str) -> Result<Checked, &'static str> {
    let (frame, request) = parse(text, MAX_REQUEST_BYTES)?;
    let expected = expected_for(&request).ok_or("not_allowed")?;
    if !is_within_limits(&request) {
        return Err("invalid");
    }
    Ok(Checked { frame, expected })
}

pub(super) fn read<T: DeserializeOwned>(frame: &Value) -> Option<T> {
    T::deserialize(frame).ok()
}

enum Call {
    Listen(Sink),
    Request(Checked, Reply),
}

/// The side of the page.
#[derive(Clone)]
pub struct Bridge {
    calls: mpsc::Sender<Call>,
}

impl Bridge {
    /// The work goes on until the last `Bridge` is gone. It connects once a page listens. `log` gets codes only (C-26).
    pub fn new(
        data_dir: Option<PathBuf>,
        log: fn(&str),
    ) -> (Bridge, impl Future<Output = ()> + Send) {
        let (calls, inbox) = mpsc::channel(MAX_OPEN_REQUESTS);
        let worker = Worker {
            data_dir,
            log,
            page: None,
            state: None,
            next_try: Instant::now(),
            open: None,
        };
        (Bridge { calls }, worker.work(inbox))
    }

    /// From now on this one hears of the connection and of the runs, and the one before no more. It starts with the
    /// state, as soon as that is known.
    pub async fn listen(&self, page: Sink) {
        let _ = self.calls.send(Call::Listen(page)).await;
    }

    /// The `result` of hostd, which can be `refused`. Otherwise a code: `invalid`, `too_large`, `not_allowed` or `busy`
    /// when nothing was sent, `failed` when hostd could not do it, or that of the state when there is no connection.
    /// `no_answer` can also mean that hostd did it.
    pub async fn request(&self, text: &str) -> Result<Value, &'static str> {
        let request = check(text)?;
        let (reply, answer) = oneshot::channel();
        let call = Call::Request(request, reply);
        self.calls.try_send(call).map_err(|_| "busy")?;
        answer.await.unwrap_or(Err(Failure::NoAnswer.code()))
    }
}

struct Waiting {
    expected: Expected,
    /// None when only hostd needed the question.
    reply: Option<Reply>,
    until: Instant,
}

/// A connection to a hostd that has shown its key.
struct Open {
    lines: Lines,
    last_id: i64,
    /// By id, so the first has waited longest.
    waiting: BTreeMap<i64, Waiting>,
    runs: HashSet<String>,
    unconfirmed: usize,
}

struct Worker {
    data_dir: Option<PathBuf>,
    log: fn(&str),
    page: Option<Sink>,
    /// As the page was told last.
    state: Option<&'static str>,
    next_try: Instant,
    open: Option<Open>,
}

impl Worker {
    async fn work(mut self, mut inbox: mpsc::Receiver<Call>) {
        loop {
            let Some(open) = &mut self.open else {
                tokio::select! {
                    call = inbox.recv() => match call {
                        None => return,
                        Some(Call::Listen(page)) => self.listen(page),
                        Some(Call::Request(_, reply)) => {
                            let code = self.state.unwrap_or(Failure::NotRunning.code());
                            let _ = reply.send(Err(code));
                        }
                    },
                    () = sleep_until(self.next_try), if self.page.is_some() => self.connect().await,
                }
                continue;
            };
            let until = open.waiting.values().next().map(|waiting| waiting.until);
            let done = tokio::select! {
                call = inbox.recv() => match call {
                    None => return,
                    Some(Call::Listen(page)) => {
                        self.listen(page);
                        Ok(())
                    }
                    Some(Call::Request(request, reply)) => open.ask(request, reply).await,
                },
                line = open.lines.next(MAX_MESSAGE_BYTES) => match line {
                    Ok(line) => match open.receive(&line) {
                        Ok(event) => {
                            let confirmed = open.confirm(line.len()).await;
                            if let Some(event) = event {
                                self.tell(json!({ "kind": "run", "event": event }));
                            }
                            confirmed
                        }
                        Err(failure) => Err(failure),
                    },
                    Err(failure) => Err(failure),
                },
                () = sleep_until(until.unwrap_or(self.next_try)), if until.is_some() => Err(Failure::NoAnswer),
            };
            if let Err(failure) = done {
                // Whoever waits hears it from the end of its channel.
                self.open = None;
                self.set_state(failure.code());
            }
        }
    }

    fn listen(&mut self, page: Sink) {
        self.page = Some(page);
        if let Some(state) = self.state {
            self.tell(json!({ "kind": "node", "state": state }));
        }
    }

    fn tell(&self, message: Value) {
        if let Some(page) = &self.page {
            page(message);
        }
    }

    fn set_state(&mut self, state: &'static str) {
        if self.state != Some(state) {
            (self.log)(&format!("bridge.{state}"));
            self.state = Some(state);
            self.tell(json!({ "kind": "node", "state": state }));
        }
    }

    async fn connect(&mut self) {
        // From the start of this try, so that a hostd that always hangs up is not asked without a pause.
        self.next_try = Instant::now() + PAUSE;
        let found = match &self.data_dir {
            Some(data_dir) => Open::new(data_dir).await,
            None => Err(Failure::NotRunning),
        };
        match found {
            Ok(open) => {
                self.open = Some(open);
                self.set_state("running");
            }
            Err(failure) => self.set_state(failure.code()),
        }
    }
}

impl Open {
    async fn new(data_dir: &Path) -> Result<Open, Failure> {
        Ok(Open {
            lines: connect(data_dir, VERSION).await?,
            last_id: HELLO_ID,
            waiting: BTreeMap::new(),
            runs: HashSet::new(),
            unconfirmed: 0,
        })
    }

    async fn ask(&mut self, request: Checked, reply: Reply) -> Result<(), Failure> {
        let Checked { frame, expected } = request;
        let open = |kind: Expected| {
            let waiting = self.waiting.values();
            waiting.filter(|other| other.expected == kind).count()
        };
        let runs = self.runs.len() + open(Expected::Started);
        let is_full = (frame["method"] == "ask" && runs >= MAX_OPEN_RUNS)
            || (expected == Expected::Surface && open(expected) >= MAX_OPEN_SURFACES);
        if is_full || self.waiting.len() >= MAX_OPEN_REQUESTS {
            let _ = reply.send(Err("busy"));
            return Ok(());
        }
        self.send(frame, expected, Some(reply)).await
    }

    async fn send(
        &mut self,
        mut frame: Value,
        expected: Expected,
        reply: Option<Reply>,
    ) -> Result<(), Failure> {
        self.last_id += 1;
        frame["id"] = json!(self.last_id);
        let waiting = Waiting {
            expected,
            reply,
            until: Instant::now() + ANSWER_LIMIT,
        };
        self.waiting.insert(self.last_id, waiting);
        let sent = timeout(SEND_LIMIT, self.lines.send(&frame)).await;
        sent.unwrap_or(Err(Failure::NoAnswer))
    }

    /// Gives an answer to whoever waits for it, and an event back, without what only the wire needs.
    fn receive(&mut self, line: &[u8]) -> Result<Option<Value>, Failure> {
        let mut frame: Value = serde_json::from_slice(line).map_err(|_| Failure::BadAnswer)?;
        if let Some(event) = read::<LocalEvent>(&frame) {
            if let LocalEvent::RunEnded { params, .. } = event {
                self.runs.remove(params.run_id.as_str());
            }
            return Ok(Some(
                json!({ "method": frame["method"].take(), "params": frame["params"].take() }),
            ));
        }
        if let Some(LocalResponse { id, result, .. }) = read::<LocalResponse>(&frame) {
            let waiting = self.waiting.remove(&id).ok_or(Failure::BadAnswer)?;
            // Also keeps the key of a second `welcome` from the page.
            if !waiting.expected.fits(&result) {
                return Err(Failure::BadAnswer);
            }
            if let Answer::Started { run_id, .. } = result {
                self.runs.insert(run_id.to_string());
            }
            if let Some(reply) = waiting.reply {
                let _ = reply.send(Ok(frame["result"].take()));
            }
            return Ok(None);
        }
        // hostd keeps the connection when it could not do one request.
        let error = read::<IpcError>(&frame).ok_or(Failure::BadAnswer)?;
        let waiting = error.id.and_then(|id| self.waiting.remove(&id));
        if let Some(reply) = waiting.ok_or(Failure::BadAnswer)?.reply {
            let _ = reply.send(Err("failed"));
        }
        Ok(None)
    }

    async fn confirm(&mut self, bytes: usize) -> Result<(), Failure> {
        self.unconfirmed += bytes;
        if self.unconfirmed < CONFIRM_BYTES {
            return Ok(());
        }
        self.unconfirmed = 0;
        let status = json!({ "jsonrpc": "2.0", "method": "status", "params": {} });
        self.send(status, Expected::Host, None).await
    }
}
