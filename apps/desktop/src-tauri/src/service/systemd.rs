//! The systemd user unit `homenode` on Linux.
use std::process::Command;
use std::time::Duration;

use super::{Service, output_of, read_unit};

const UNIT: &str = "homenode.service";

/// Runs `systemctl --user` with these words. None when it fails or takes too long.
fn systemctl(words: &[&str]) -> Option<String> {
    output_of(
        Command::new("systemctl").arg("--user").args(words),
        Duration::from_secs(10),
    )
}

pub fn look() -> Service {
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
