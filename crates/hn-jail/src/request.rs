//! What every backend shares: the launcher's request and the status line.

use crate::profile::{self, ChildPaths, Network, Profile};
use std::env;
use std::ffi::OsString;
use std::path::Path;

/// Exit code when no child ran. For people only: a child may exit with it too, so hostd reads the status line.
pub const REFUSED: i32 = 70;
pub const STARTED: &[u8] = b"{\"status\":\"started\"}\n";
/// Items that only Windows takes. On Linux the cgroup sets the limits.
pub const LIMITS: [&str; 3] = ["memory:", "processes:", "cpu-rate:"];

/// Why no child ran.
#[derive(Debug, PartialEq, Eq)]
pub struct Refusal {
    pub code: String,
    pub reason: String,
}

pub fn refusal(code: &str, reason: impl Into<String>) -> Refusal {
    Refusal {
        code: code.to_owned(),
        reason: reason.into(),
    }
}

pub fn refuse<T>(code: &str, reason: impl Into<String>) -> Result<T, Refusal> {
    Err(refusal(code, reason))
}

pub fn status_line(refusal: &Refusal) -> String {
    let plain = |s: &str| s.replace(|c: char| c.is_control() || c == '"' || c == '\\', "'");
    let (code, reason) = (plain(&refusal.code), plain(&refusal.reason));
    format!("{{\"status\":\"refused\",\"code\":\"{code}\",\"reason\":\"{reason}\"}}\n")
}

/// The development escape hatch never works in CI (C-07).
pub fn check_dev_flag() -> Result<(), Refusal> {
    let set = |name| env::var(name).is_ok_and(|v| !v.is_empty());
    if set("HN_DEV_UNJAILED") && env::var("CI").is_ok_and(|v| v == "true") {
        return refuse(
            "dev-unjailed-in-ci",
            "HN_DEV_UNJAILED is not allowed when CI=true",
        );
    }
    Ok(())
}

/// What the launcher asked for: `<profile> <exe> <self> <tmp> <home> [<item>...] -- <child arguments>`.
pub struct Request<'a> {
    /// Without the grants that the items take away.
    pub profile: Profile,
    pub paths: ChildPaths<'a>,
    /// Names of the secrets the child gets in its environment.
    pub secrets: Vec<&'a str>,
    /// For Linux, where a second run of hn-jail reads it again.
    #[cfg(target_os = "linux")]
    pub raw: &'a [String],
    /// The items that set a limit, such as `processes:8`.
    pub limits: Vec<&'a str>,
    pub args: &'a [String],
}

impl<'a> Request<'a> {
    pub fn parse(raw: &'a [String]) -> Result<Self, Refusal> {
        let [name, exe, own, tmp, home, rest @ ..] = raw else {
            return refuse("bad-request", "wrong number of arguments");
        };
        let Some(end) = rest.iter().position(|arg| arg == "--") else {
            return refuse("bad-request", "no -- before the child's arguments");
        };
        let (items, args) = (&rest[..end], &rest[end + 1..]);
        let [exe, self_dir, tmp, home] = [exe, own, tmp, home].map(Path::new);
        let paths = ChildPaths {
            exe,
            self_dir,
            tmp,
            home,
        };
        let bad = |e: profile::ProfileError| refusal("bad-profile", e.to_string());
        let mut profile = profile::load(name).map_err(bad)?;
        profile::check_paths(&paths).map_err(bad)?;
        let (mut secrets, mut limits) = (Vec::new(), Vec::new());
        for (i, item) in items.iter().enumerate() {
            if items[..i].contains(item) {
                return refuse("bad-request", format!("twice: {item:?}"));
            }
            if LIMITS.iter().any(|limit| item.starts_with(limit)) {
                limits.push(item.as_str());
                continue;
            }
            match item.strip_prefix("secret:") {
                Some(secret) => {
                    check_secret(name, secret)?;
                    secrets.push(secret);
                }
                None => profile
                    .take_away(item)
                    .map_err(|e| refusal("bad-request", e.to_string()))?,
            }
        }
        Ok(Self {
            profile,
            paths,
            secrets,
            #[cfg(target_os = "linux")]
            raw,
            limits,
            args,
        })
    }

    /// Refuses a grant that no backend can express.
    pub fn check_items(&self, os: &str) -> Result<(), Refusal> {
        for item in self.profile.read.iter().chain(&self.profile.write) {
            if !["$EXE", "$SELF/**", "$TMP/**", "/dev/null"].contains(&item.as_str()) {
                return refuse("bad-profile", format!("not supported on {os}: {item}"));
            }
        }
        Ok(())
    }

    pub fn reads(&self, item: &str) -> bool {
        self.profile.read.iter().any(|p| p == item)
    }

    pub fn writes(&self, item: &str) -> bool {
        self.profile.write.iter().any(|p| p == item)
    }

    /// The child's whole environment.
    pub fn environment(&self) -> Vec<(String, OsString)> {
        let value = |name: &str| match name {
            "TMPDIR" => Some(self.paths.tmp.into()),
            _ => env::var_os(name),
        };
        let plain = self.profile.env.iter().map(|n| (n.clone(), value(n)));
        let secrets = self.secrets.iter();
        let secrets = secrets.map(|n| ((*n).to_owned(), value(&carried(n))));
        plain
            .chain(secrets)
            .filter_map(|(name, value)| Some((name, value?)))
            .collect()
    }

    pub fn uses_host_socket(&self) -> bool {
        self.profile.network == Network::HostSocket
    }
}

/// The variable that carries a secret up to the child's start.
pub fn carried(name: &str) -> String {
    format!("HN_SECRET_{name}")
}

fn check_secret(profile: &str, name: &str) -> Result<(), Refusal> {
    let plain = |c: char| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_';
    let valid = name.starts_with(|c: char| c.is_ascii_uppercase()) && name.chars().all(plain);
    if profile != "mcp-stdio" {
        return refuse("bad-request", "this kind of child gets no secrets"); // C-01
    }
    if !valid || profile::VARIABLES.contains(&name) {
        return refuse(
            "bad-request",
            format!("not a usable name for a secret: {name:?}"),
        );
    }
    if env::var_os(carried(name)).is_none() {
        return refuse("bad-request", format!("no value for the secret {name}"));
    }
    Ok(())
}
