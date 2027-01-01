//! What the small window for the setup may ask of hostd: to read the setup, to say what a change would do, and to make it
//! (ADR-0055). Each request has a connection of its own, which ends with the answer. So nothing of another page comes
//! here, and the key of a provider goes to hostd alone. The log and the errors never hold a part of a request (C-21).
use std::path::{Path, PathBuf};
use std::time::Duration;

use hn_specs::generated::ipc_error::IpcError;
use hn_specs::generated::local_request::{LocalRequest, LocalRequestHelloParamsVersion};
use hn_specs::generated::local_response::{LocalResponse, LocalResponseResult as Answer};
use serde_json::{Value, json};
use tokio::sync::Semaphore;
use tokio::time::timeout;

use super::bridge::{parse, read};
use super::{Failure, HELLO_ID, MAX_MESSAGE_BYTES, connect};

/// The setup came with 1.4.
const VERSION: LocalRequestHelloParamsVersion =
    LocalRequestHelloParamsVersion { major: 1, minor: 4 };
/// More than the longest key, address and names.
const MAX_REQUEST_BYTES: usize = 32 * 1024;
/// A change can still be under way when the window is closed and opened again.
const MAX_OPEN: usize = 2;
const LIMIT: Duration = Duration::from_secs(10);
/// hostd waits up to 2 minutes for each of the two servers before it stores a change.
const APPLY_LIMIT: Duration = Duration::from_secs(5 * 60);

pub struct Setup {
    data_dir: Option<PathBuf>,
    open: Semaphore,
}

/// Whether the contract has these numbers. The generated types leave its limits out.
macro_rules! is_within_limits {
    ($change:expr) => {{
        let is_usd = |usd: f64| (0.0..=1e9).contains(&usd);
        let local = $change.local.as_ref();
        let cloud = $change.cloud.as_ref();
        local.is_none_or(|local| local.port.get() <= 65535)
            && cloud.is_none_or(|cloud| {
                [
                    cloud.small.input_usd,
                    cloud.small.output_usd,
                    cloud.large.input_usd,
                    cloud.large.output_usd,
                    cloud.window_usd,
                    cloud.week_usd,
                ]
                .into_iter()
                .all(is_usd)
            })
    }};
}

fn check(text: &str) -> Result<(Value, LocalRequest), &'static str> {
    let (frame, request) = parse(text, MAX_REQUEST_BYTES)?;
    let is_within = match &request {
        LocalRequest::SetupRead { .. } => true,
        LocalRequest::SetupPreview { params, .. } => is_within_limits!(params.change),
        LocalRequest::SetupApply { params, .. } => is_within_limits!(params.change),
        // The list of this window ends here. All else is refused, also what the contract gets later.
        _ => return Err("not_allowed"),
    };
    if is_within {
        Ok((frame, request))
    } else {
        Err("invalid")
    }
}

fn fits(request: &LocalRequest, answer: &Answer) -> bool {
    matches!(
        (request, answer),
        (_, Answer::Refused { .. })
            | (LocalRequest::SetupRead { .. }, Answer::Setup { .. })
            | (
                LocalRequest::SetupPreview { .. },
                Answer::SetupChange { .. }
            )
            | (LocalRequest::SetupApply { .. }, Answer::SetupApplied { .. })
    )
}

impl Setup {
    pub fn new(data_dir: Option<PathBuf>) -> Setup {
        let open = Semaphore::new(MAX_OPEN);
        Setup { data_dir, open }
    }

    /// The `result` of hostd, which can be `refused`. Otherwise a code, as `Bridge::request` gives it.
    pub async fn request(&self, text: &str) -> Result<Value, &'static str> {
        let (frame, request) = check(text)?;
        let _open = self.open.try_acquire().map_err(|_| "busy")?;
        let data_dir = self.data_dir.as_deref();
        let data_dir = data_dir.ok_or(Failure::NotRunning.code())?;
        exchange(data_dir, frame, &request).await
    }
}

async fn exchange(
    data_dir: &Path,
    mut frame: Value,
    request: &LocalRequest,
) -> Result<Value, &'static str> {
    // From here on a hostd listens that has shown its key.
    let connected = connect(data_dir, VERSION).await;
    let mut lines = connected.map_err(Failure::code)?;
    let id = HELLO_ID + 1;
    frame["id"] = json!(id);
    let limit = match request {
        LocalRequest::SetupApply { .. } => APPLY_LIMIT,
        _ => LIMIT,
    };
    let answer = timeout(limit, async {
        lines.send(&frame).await?;
        lines.next(MAX_MESSAGE_BYTES).await
    });
    let line = answer.await.unwrap_or(Err(Failure::NoAnswer));
    let line = line.map_err(Failure::code)?;
    let bad = Failure::BadAnswer.code();
    let mut answer: Value = serde_json::from_slice(&line).map_err(|_| bad)?;
    if let Some(error) = read::<IpcError>(&answer) {
        return Err(if error.id == Some(id) { "failed" } else { bad });
    }
    match read::<LocalResponse>(&answer) {
        Some(found) if found.id == id && fits(request, &found.result) => {
            Ok(answer["result"].take())
        }
        _ => Err(bad),
    }
}
