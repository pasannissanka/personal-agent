//! The starter on Windows (ADR-0054). A task runs it at the logon. It runs hostd of the newest version beside it, starts
//! it again after a crash, and takes hostd and all its children with it when it ends. It opens no window.
//!
//! `starter version` prints the version that it would start: `hn.cmd` runs that one.
//!
//! systemd does this on Linux. The program works there too, but only for its tests.
#![cfg_attr(windows, windows_subsystem = "windows")]

mod restarts;
mod versions;

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::process::{Command, ExitCode, ExitStatus, Stdio};
use std::thread;
use std::time::Instant;

use restarts::{Next, Restarts};

/// EX_CONFIG of sysexits.h, as hostd uses it: starting again does not help.
const BAD_SETTING: u8 = 78;
/// How large the log may be when hostd starts. The one before it is kept.
const LOG_BYTES: u64 = 1024 * 1024;

fn main() -> ExitCode {
    let mut args = std::env::args_os().skip(1);
    let done = match (args.next(), args.next()) {
        (None, _) => run(),
        (Some(word), None) if word == "version" => print_version(),
        _ => return ExitCode::from(2),
    };
    done.unwrap_or(ExitCode::FAILURE)
}

fn print_version() -> io::Result<ExitCode> {
    let Some(version) = versions::newest(&root()?) else {
        return Ok(ExitCode::from(BAD_SETTING));
    };
    println!("{version}");
    Ok(ExitCode::SUCCESS)
}

/// The folder of this program, which holds `versions`.
fn root() -> io::Result<std::path::PathBuf> {
    let program = std::env::current_exe()?;
    let folder = program.parent().ok_or(io::ErrorKind::NotFound)?;
    Ok(folder.to_path_buf())
}

fn run() -> io::Result<ExitCode> {
    let root = root()?;
    let mut log = open_log(&root)?;
    if let Err(error) = hold_children() {
        // Without it a stop would leave hostd and its agents behind.
        writeln!(log, "starter: no job object: {error}")?;
        return Err(error);
    }
    let mut restarts = Restarts::default();
    loop {
        restarts.started(Instant::now());
        let Some(version) = versions::newest(&root) else {
            writeln!(log, "starter: no complete version")?;
            return Ok(ExitCode::from(BAD_SETTING));
        };
        writeln!(log, "starter: starts {version}")?;
        let code = match start(&root.join("versions").join(&version), &log) {
            Ok(status) => status.code(),
            Err(error) => {
                writeln!(log, "starter: hostd does not start: {}", error.kind())?;
                None
            }
        };
        let said = code.map_or("no code".to_owned(), |code| format!("code {code}"));
        match restarts.after(code, Instant::now()) {
            Next::Again(wait) => {
                writeln!(log, "starter: hostd ended with {said} and is started again")?;
                thread::sleep(wait);
                log = open_log(&root)?;
            }
            Next::End => {
                writeln!(log, "starter: hostd ended with {said} and stays stopped")?;
                let code = code.and_then(|code| u8::try_from(code).ok());
                return Ok(code.map_or(ExitCode::FAILURE, ExitCode::from));
            }
        }
    }
}

/// Runs hostd to its end. What it says goes to the log: codes and no content (C-26).
fn start(version: &Path, log: &File) -> io::Result<ExitStatus> {
    let mut hostd = Command::new(
        version
            .join("hostd")
            .with_extension(std::env::consts::EXE_EXTENSION),
    );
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
    hostd.status()
}

fn open_log(root: &Path) -> io::Result<File> {
    let path = root.join("hostd.log");
    if fs::metadata(&path).is_ok_and(|log| log.len() > LOG_BYTES) {
        fs::rename(&path, root.join("hostd.old.log"))?;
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
    Ok(())
}
