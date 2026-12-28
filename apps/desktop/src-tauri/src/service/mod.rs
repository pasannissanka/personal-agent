//! The service that runs hostd: a systemd user unit on Linux, a task at the logon on Windows (ADR-0054). The app is never
//! the parent of hostd, so hostd goes on when the app ends. All of this waits for another program: call it beside the
//! window.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Service {
    /// There is no way yet to start hostd on this system.
    Unsupported,
    /// No systemd runs for this user, or it does not answer.
    NoSystemd,
    /// The task scheduler of Windows does not answer.
    NoScheduler,
    NotInstalled,
    Installed(Unit),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Unit {
    /// It runs, or it is on the way to or from there.
    pub is_active: bool,
    /// The exit code, when it is not started again.
    pub failed_with: Option<i32>,
    /// None when the user cannot switch it, for example because the unit is masked or the task has no trigger.
    pub at_login: Option<bool>,
}

/// Reads what `systemctl show` prints. The script for Windows prints the same names.
pub fn read_unit(text: &str) -> Service {
    let value = |name: &str| {
        let mut lines = text.lines().filter_map(|line| line.split_once('='));
        lines.find(|(key, _)| *key == name).map(|(_, value)| value)
    };
    match value("LoadState") {
        None if cfg!(windows) => return Service::NoScheduler,
        None => return Service::NoSystemd,
        Some("not-found") => return Service::NotInstalled,
        Some(_) => {}
    }
    let state = value("ActiveState").unwrap_or_default();
    let code = value("ExecMainStatus").and_then(|code| code.parse().ok());
    Service::Installed(Unit {
        is_active: !matches!(state, "inactive" | "failed"),
        failed_with: (state == "failed").then(|| code.unwrap_or(1)),
        at_login: match value("UnitFileState") {
            Some("enabled") => Some(true),
            Some("disabled") => Some(false),
            _ => None,
        },
    })
}

#[cfg(target_os = "linux")]
use systemd as system;
#[cfg(target_os = "linux")]
mod systemd;
#[cfg(windows)]
use task as system;
#[cfg(windows)]
mod task;

#[cfg(any(target_os = "linux", windows))]
pub use system::{look, set_at_login, start, stop};

/// There is no app for other systems yet. Here they only compile.
#[cfg(not(any(target_os = "linux", windows)))]
mod none {
    pub fn look() -> super::Service {
        super::Service::Unsupported
    }
    pub fn start() -> bool {
        false
    }
    pub fn stop() -> bool {
        false
    }
    pub fn set_at_login(_: bool) -> bool {
        false
    }
}
#[cfg(not(any(target_os = "linux", windows)))]
pub use none::{look, set_at_login, start, stop};

/// What the program prints. None when it fails or takes too long.
#[cfg(any(target_os = "linux", windows))]
fn output_of(program: &mut std::process::Command, limit: std::time::Duration) -> Option<String> {
    use std::io::Read;
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    let mut child = program
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let until = Instant::now() + limit;
    let status = loop {
        if let Some(status) = child.try_wait().ok()? {
            break status;
        }
        if Instant::now() > until {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    // A few lines, so the pipe had room for all of it.
    let mut text = String::new();
    child.stdout.take()?.read_to_string(&mut text).ok()?;
    status.success().then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_reads_what_systemd_says() {
        let unit = |active: &str, file: &str, code: &str| {
            read_unit(&format!(
                "LoadState=loaded\nActiveState={active}\nUnitFileState={file}\nExecMainStatus={code}\n"
            ))
        };
        let installed = |is_active, failed_with, at_login| {
            Service::Installed(Unit {
                is_active,
                failed_with,
                at_login,
            })
        };
        assert_eq!(
            unit("active", "enabled", "0"),
            installed(true, None, Some(true))
        );
        // After a crash, until systemd starts it again.
        assert_eq!(
            unit("activating", "disabled", "1"),
            installed(true, None, Some(false))
        );
        assert_eq!(
            unit("inactive", "disabled", "0"),
            installed(false, None, Some(false))
        );
        assert_eq!(
            unit("failed", "enabled", "78"),
            installed(false, Some(78), Some(true))
        );
        assert_eq!(
            unit("inactive", "masked", "0"),
            installed(false, None, None)
        );
        assert_eq!(
            read_unit("LoadState=not-found\nActiveState=inactive\n"),
            Service::NotInstalled
        );
        let silent = if cfg!(windows) {
            Service::NoScheduler
        } else {
            Service::NoSystemd
        };
        assert_eq!(read_unit(""), silent);
    }
}
