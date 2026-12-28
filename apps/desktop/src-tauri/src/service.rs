//! The service that runs hostd: on Linux the systemd user unit `homenode` (ADR-0054). The app is never the parent of
//! hostd, so hostd goes on when the app ends. All of this waits for `systemctl`: call it beside the window.

const UNIT: &str = "homenode.service";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Service {
    /// There is no way yet to start hostd on this system.
    Unsupported,
    /// No systemd runs for this user, or it does not answer.
    NoSystemd,
    NotInstalled,
    Installed(Unit),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Unit {
    /// It runs, or it is on the way to or from there.
    pub is_active: bool,
    /// The exit code, when systemd has given up on it.
    pub failed_with: Option<i32>,
    /// None when the user cannot switch it, for example because the unit is masked.
    pub at_login: Option<bool>,
}

/// Reads what `systemctl show` prints.
pub fn read_unit(text: &str) -> Service {
    let value = |name: &str| {
        let mut lines = text.lines().filter_map(|line| line.split_once('='));
        lines.find(|(key, _)| *key == name).map(|(_, value)| value)
    };
    match value("LoadState") {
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

/// Runs `systemctl --user` with these words. None when it fails.
#[cfg(target_os = "linux")]
fn systemctl(words: &[&str]) -> Option<String> {
    let output = std::process::Command::new("systemctl")
        .arg("--user")
        .args(words)
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    let is_done = output.status.success();
    is_done.then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(not(target_os = "linux"))]
fn systemctl(_: &[&str]) -> Option<String> {
    None
}

pub fn look() -> Service {
    if cfg!(not(target_os = "linux")) {
        return Service::Unsupported;
    }
    let properties = "--property=LoadState,ActiveState,UnitFileState,ExecMainStatus";
    systemctl(&["show", properties, UNIT]).map_or(Service::NoSystemd, |text| read_unit(&text))
}

/// Asks systemd to start it, and does not wait until it has. False when systemd refuses.
pub fn start() -> bool {
    // After too many failures systemd starts it only once these are forgotten.
    systemctl(&["reset-failed", UNIT]);
    systemctl(&["start", "--no-block", UNIT]).is_some()
}

/// Asks systemd to stop it, and does not wait until it has.
pub fn stop() -> bool {
    systemctl(&["stop", "--no-block", UNIT]).is_some()
}

/// Whether hostd starts with the user's session. It neither starts nor stops hostd now.
pub fn set_at_login(on: bool) -> bool {
    systemctl(&[if on { "enable" } else { "disable" }, UNIT]).is_some()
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
        assert_eq!(read_unit(""), Service::NoSystemd);
    }
}
