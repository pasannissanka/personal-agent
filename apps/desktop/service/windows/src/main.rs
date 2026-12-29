//! The starter on Windows (ADR-0054). A task runs it at the logon. It runs hostd of the newest version that works, starts
//! it again after a crash, and takes hostd and all its children with it when it ends. It opens no window.
//!
//! systemd does this on Linux. There the program only compiles, for the checks.
#![cfg_attr(windows, windows_subsystem = "windows")]

use std::fmt::Arguments;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::process::{Command, ExitCode, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use hn_starter::restarts::{Next, Restarts};
use hn_starter::{BAD_SETTING, exit_code, hostd, marks, root, versions};

/// How large the log may be when hostd starts. The one before it is kept.
const LOG_BYTES: u64 = 1024 * 1024;
/// How long the check of a new version may take.
const CHECK_TIME: Duration = Duration::from_secs(120);

fn main() -> ExitCode {
    run().map_or(ExitCode::FAILURE, ExitCode::from)
}

fn run() -> io::Result<u8> {
    let root = root()?;
    let mut log = open_log(&root)?;
    if let Err(error) = hold_children() {
        // Without it a stop would leave hostd and its agents behind.
        say(&log, format_args!("no job object: {error}"));
        return Err(error);
    }
    let data = marks::data_dir().unwrap_or_default();
    let mut restarts = Restarts::default();
    loop {
        restarts.started(Instant::now());
        versions::tidy(&root, &data);
        let check = |version: &str| {
            let mut hostd = hostd(&root, version);
            hostd.arg("self-test");
            matches!(run_hidden(hostd, &log, Some(CHECK_TIME)), Ok(Some(0)))
        };
        let went_back = |version: &str, code: &str| {
            let what =
                format_args!("{version} does not start ({code}), so the version before it runs");
            say(&log, what);
        };
        let Some(version) = versions::for_start(&root, &data, check, went_back) else {
            say(&log, format_args!("no complete version"));
            return Ok(BAD_SETTING);
        };
        say(&log, format_args!("starts {version}"));
        let code = match run_hidden(hostd(&root, &version), &log, None) {
            Ok(code) => code,
            Err(error) => {
                say(&log, format_args!("hostd does not start: {}", error.kind()));
                None
            }
        };
        let said = code.map_or("no code".to_owned(), |code| format!("code {code}"));
        match restarts.after(code, Instant::now()) {
            Next::Again(wait) => {
                say(
                    &log,
                    format_args!("hostd ended with {said} and is started again"),
                );
                thread::sleep(wait);
                log = open_log(&root)?;
            }
            Next::End => {
                say(
                    &log,
                    format_args!("hostd ended with {said} and stays stopped"),
                );
                return Ok(exit_code(code));
            }
        }
    }
}

/// Runs hostd to its end, or for this time at most. What it says goes to the log: codes and no content (C-26).
fn run_hidden(
    mut hostd: Command,
    log: &File,
    at_most: Option<Duration>,
) -> io::Result<Option<i32>> {
    hostd
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log.try_clone()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        hostd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut hostd = hostd.spawn()?;
    if let Some(time) = at_most {
        let end = Instant::now() + time;
        while hostd.try_wait()?.is_none() {
            if Instant::now() > end {
                hostd.kill()?;
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
    Ok(hostd.wait()?.code())
}

/// A full disk must not stop hostd, so nothing depends on this.
fn say(mut log: &File, what: Arguments) {
    let _ = writeln!(log, "starter: {what}");
}

fn open_log(root: &Path) -> io::Result<File> {
    let path = root.join("hostd.log");
    if fs::metadata(&path).is_ok_and(|log| log.len() > LOG_BYTES) {
        // Fails while another program reads the log. Then it grows until the next start.
        let _ = fs::rename(&path, root.join("hostd.old.log"));
    }
    OpenOptions::new().create(true).append(true).open(path)
}

/// Puts this process in a job object, and with it everything that it starts. Windows ends them all when the last handle
/// is closed, which is when this process ends, for whatever reason.
#[cfg(windows)]
fn hold_children() -> io::Result<()> {
    use win32job::{ExtendedLimitInfo, Job};
    let mut limits = ExtendedLimitInfo::new();
    limits.limit_kill_on_job_close();
    let job = Job::create_with_limit_info(&limits).map_err(io::Error::other)?;
    job.assign_current_process().map_err(io::Error::other)?;
    // Closing it here would end this process.
    std::mem::forget(job);
    Ok(())
}

#[cfg(not(windows))]
fn hold_children() -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}
