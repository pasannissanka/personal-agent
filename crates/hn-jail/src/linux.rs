//! Linux backend (C-07, C-08, ADR-0017). `hn-jail run` starts bubblewrap, which makes the namespaces and mounts
//! and runs this binary again inside them. That inner run adds Landlock and seccomp, then becomes the child.
//!
//! The launcher passes three descriptors: 3, where exactly one status line is written; 4, the child's connected
//! host socket, if its profile has one; and 5, the `cgroup.procs` of the cgroup that limits the child. The child
//! gets stdio and 4, and no other.

use crate::profile::{self, ChildPaths, Network, Profile};
use crate::{seccomp, sys};
use landlock::{
    ABI, Access, AccessFs, AccessNet, BitFlags, CompatLevel, Compatible, Ruleset, RulesetAttr,
    RulesetCreatedAttr, RulesetStatus, make_bitflags, path_beneath_rules,
};
use std::ffi::OsString;
use std::fs::File;
use std::io::{ErrorKind, Read, Write};
use std::net::Shutdown;
use std::os::fd::{AsFd, AsRawFd, OwnedFd, RawFd};
use std::os::unix::fs::FileTypeExt;
use std::os::unix::net::UnixStream;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::thread::{self, JoinHandle};
use std::{env, fs, io, process};

/// A fixed path: `PATH` must not choose the sandbox.
const BWRAP: &str = "/usr/bin/bwrap";
/// Where this binary is mounted for its inner run. Landlock hides it from the child.
const INNER: &str = "/.hn-jail";
const STATUS_FD: RawFd = 3;
const HOST_FD: RawFd = 4;
const CGROUP_FD: RawFd = 5;
/// The oldest Landlock with network rules. ABI 6 also scopes signals and abstract sockets, which the process and
/// network namespaces already do.
const LANDLOCK: ABI = ABI::V4;
const LANDLOCK_FLOOR: i64 = 4;
/// Exit code when no child ran. For people only: a child may exit with it too, so hostd reads the status line.
const REFUSED: i32 = 70;
const JAILED: &str = "jailed";

/// Why no child ran.
#[derive(Debug, PartialEq, Eq)]
struct Refusal {
    code: String,
    reason: String,
}

fn refusal(code: &str, reason: impl Into<String>) -> Refusal {
    Refusal {
        code: code.to_owned(),
        reason: reason.into(),
    }
}

fn refuse<T>(code: &str, reason: impl Into<String>) -> Result<T, Refusal> {
    Err(refusal(code, reason))
}

/// What the launcher asked for: `<profile> <exe> <self> <tmp> <home> [<item>...] -- <child arguments>`.
struct Request<'a> {
    /// Without the grants that the items take away.
    profile: Profile,
    paths: ChildPaths<'a>,
    /// Names of the secrets the child gets in its environment.
    secrets: Vec<&'a str>,
    raw: &'a [String],
    args: &'a [String],
}

impl<'a> Request<'a> {
    fn parse(raw: &'a [String]) -> Result<Self, Refusal> {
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
        let mut secrets = Vec::new();
        for (i, item) in items.iter().enumerate() {
            if items[..i].contains(item) {
                return refuse("bad-request", format!("twice: {item:?}"));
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
        for item in profile.read.iter().chain(&profile.write) {
            if !["$EXE", "$SELF/**", "$TMP/**", "/dev/null"].contains(&item.as_str()) {
                return refuse("bad-profile", format!("not supported on Linux: {item}"));
            }
        }
        if let Some(item) = profile.linux_read.iter().find(|p| !p.ends_with("/**")) {
            return refuse("bad-profile", format!("not supported on Linux: {item}"));
        }
        let request = Self {
            profile,
            paths,
            secrets,
            raw,
            args,
        };
        // A second lock behind the launcher's choice: never a system directory, nor a top-level one such as /run,
        // which holds other programs' sockets.
        let overlaps = |p: &str| tmp.starts_with(p) || Path::new(p).starts_with(tmp);
        let top_level = |p: &Path| p.components().count() < 3;
        if top_level(tmp) || request.system().chain(["/dev"]).any(overlaps) {
            return refuse("bad-path", "the temporary directory is a system directory");
        }
        if top_level(self_dir) {
            return refuse("bad-path", "the child's own directory is a top-level one");
        }
        Ok(request)
    }

    fn reads(&self, item: &str) -> bool {
        self.profile.read.iter().any(|p| p == item)
    }

    fn writes(&self, item: &str) -> bool {
        self.profile.write.iter().any(|p| p == item)
    }

    /// The system directories, without the trailing `/**`.
    fn system(&self) -> impl Iterator<Item = &str> {
        let list = self.profile.linux_read.iter();
        list.filter_map(|p| p.strip_suffix("/**"))
    }

    /// The child's whole environment.
    fn environment(&self) -> Vec<(String, OsString)> {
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

    /// What bubblewrap and the inner run get, so that the inner run can make the child's environment. It is not on
    /// bubblewrap's command line, which every user can read. Under its own name a secret could change what
    /// these programs do (`LD_PRELOAD`).
    fn carried_environment(&self) -> Vec<(String, OsString)> {
        let plain = self.profile.env.iter().cloned();
        plain
            .chain(self.secrets.iter().map(|n| carried(n)))
            .filter_map(|name| env::var_os(&name).map(|value| (name, value)))
            .collect()
    }

    fn uses_host_socket(&self) -> bool {
        self.profile.network == Network::HostSocket
    }
}

/// The variable that carries a secret up to the child's start.
fn carried(name: &str) -> String {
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

/// The child in its jail, and the threads that copy its output.
struct Jailed {
    process: Child,
    output: Vec<JoinHandle<()>>,
}

impl Jailed {
    /// Waits for its end, and until all it wrote has been passed on.
    fn wait(&mut self) -> io::Result<ExitStatus> {
        let end = self.process.wait();
        for thread in self.output.drain(..) {
            let _ = thread.join();
        }
        end
    }
}

/// The binary's entry point. Returns the exit code.
pub fn main() -> i32 {
    let args: Result<Vec<String>, _> = env::args_os().skip(1).map(OsString::into_string).collect();
    let args = args.unwrap_or_default();
    if let [first, report, request @ ..] = args.as_slice()
        && first == "inner"
    {
        return inner(report, request);
    }
    let Some(status) = sys::take_inherited(STATUS_FD) else {
        let _ = writeln!(io::stderr(), "hn-jail: no status channel on descriptor 3");
        return REFUSED;
    };
    let mut status = File::from(status);
    let cgroup = sys::take_inherited(CGROUP_FD);
    let result = match args.as_slice() {
        [first, request @ ..] if first == "run" => start(request, cgroup),
        _ => refuse("bad-request", "usage: hn-jail run <request>"),
    };
    match result {
        Ok(mut child) => {
            let told = status.write_all(b"{\"status\":\"started\"}\n");
            drop(status);
            if told.is_err() {
                // The launcher is gone, so nothing owns this child.
                let _ = child.process.kill();
            }
            match child.wait() {
                Ok(end) => end.code().unwrap_or(128 + end.signal().unwrap_or(0)),
                Err(_) => REFUSED,
            }
        }
        Err(refusal) => {
            let line = status_line(&refusal);
            let _ = status.write_all(line.as_bytes());
            let _ = io::stderr().write_all(line.as_bytes());
            REFUSED
        }
    }
}

/// Called before anything is started: from here on the launcher's limits hold for this process and all that it starts,
/// and none of it outlives the launcher. If the launcher is dead already, writing the status fails.
fn bind_to_launcher(cgroup: Option<OwnedFd>) -> Result<(), Refusal> {
    let Some(cgroup) = cgroup else {
        return refuse("no-cgroup", "descriptor 5 is not open");
    };
    // An ordinary file would take the write too, and limit nothing.
    if !sys::is_cgroup2(&cgroup) {
        return refuse("no-cgroup", "descriptor 5 is not a file of a cgroup v2");
    }
    // 0 is the process that writes.
    if let Err(e) = File::from(cgroup).write_all(b"0") {
        return refuse("no-cgroup", format!("cannot join the child's cgroup: {e}"));
    }
    sys::die_with_parent().map_err(|e| refusal("system-error", e.to_string()))
}

fn status_line(refusal: &Refusal) -> String {
    let plain = |s: &str| s.replace(|c: char| c.is_control() || c == '"' || c == '\\', "'");
    let (code, reason) = (plain(&refusal.code), plain(&refusal.reason));
    format!("{{\"status\":\"refused\",\"code\":\"{code}\",\"reason\":\"{reason}\"}}\n")
}

/// Returns once the child is jailed and running.
fn start(raw: &[String], cgroup: Option<OwnedFd>) -> Result<Jailed, Refusal> {
    let set = |name| env::var(name).is_ok_and(|v| !v.is_empty());
    if set("HN_DEV_UNJAILED") && env::var("CI").is_ok_and(|v| v == "true") {
        return refuse(
            "dev-unjailed-in-ci",
            "HN_DEV_UNJAILED is not allowed when CI=true",
        );
    }
    let request = Request::parse(raw)?;
    let ChildPaths {
        exe, self_dir, tmp, ..
    } = request.paths;
    for path in [exe, self_dir, tmp] {
        // A symlink would mount something other than what the paths were checked for.
        if !path.canonicalize().is_ok_and(|real| real == path) {
            return refuse(
                "bad-path",
                format!("missing, or goes through a symlink: {path:?}"),
            );
        }
    }
    landlock_floor(sys::landlock_abi())?;
    bind_to_launcher(cgroup)?;
    let host = match request.uses_host_socket() {
        true => Some(host_socket()?),
        false => None,
    };
    let system = |e: io::Error| refusal("system-error", e.to_string());
    sys::seal_descriptors().map_err(system)?;
    let (mut report, inner_end) = io::pipe().map_err(system)?;
    let inner_end = OwnedFd::from(inner_end);
    sys::set_inherited(&inner_end, true).map_err(system)?;
    if let Some(host) = &host {
        sys::set_inherited(host, true).map_err(system)?;
    }
    let binary = env::current_exe().map_err(system)?;
    let args = bwrap_args(&request, &binary, inner_end.as_raw_fd());
    let mut child = spawn(Path::new(BWRAP), &args, request.carried_environment())?;
    // Only the child's side may hold these: the pipe ends when the child starts or fails.
    drop((inner_end, host));

    let mut said = String::new();
    let read = report.read_to_string(&mut said);
    if read.is_ok() && said == JAILED {
        return Ok(child);
    }
    let _ = child.process.kill();
    let end = child.wait().map_err(system)?;
    match said.trim_start_matches(JAILED).split_once('\n') {
        Some((code, reason)) => refuse(code, reason),
        None => namespaces_failed(&end.to_string()),
    }
}

/// The version found, or why Landlock cannot be used.
fn landlock_floor(found: io::Result<i64>) -> Result<(), Refusal> {
    match found {
        Ok(abi) if abi >= LANDLOCK_FLOOR => Ok(()),
        Ok(abi) => refuse(
            "landlock-too-old",
            format!("this kernel has Landlock ABI {abi}; {LANDLOCK_FLOOR} is required (Linux 6.7)"),
        ),
        Err(e) => refuse(
            "landlock-unavailable",
            format!("this kernel has no Landlock, or it is turned off: {e}"),
        ),
    }
}

fn host_socket() -> Result<OwnedFd, Refusal> {
    let Some(fd) = sys::take_inherited(HOST_FD) else {
        return refuse("no-host-socket", "descriptor 4 is not open");
    };
    let socket = UnixStream::from(fd);
    match socket.peer_addr() {
        Ok(_) => Ok(socket.into()),
        Err(e) => refuse(
            "no-host-socket",
            format!("descriptor 4 is not a connected Unix socket: {e}"),
        ),
    }
}

fn bwrap_args(request: &Request, binary: &Path, report: RawFd) -> Vec<OsString> {
    let mut args: Vec<OsString> = Vec::new();
    let mut add = |items: &[&dyn AsRef<std::ffi::OsStr>]| {
        args.extend(items.iter().map(|i| i.as_ref().to_owned()));
    };
    // Each by name: --unshare-all goes on without a user namespace when it cannot have one.
    for kind in ["user", "pid", "net", "ipc", "uts", "cgroup"] {
        add(&[&format!("--unshare-{kind}")]);
    }
    add(&[&"--die-with-parent", &"--new-session"]);
    add(&[&"--cap-drop", &"ALL"]);
    for path in request.system() {
        add(&[&"--ro-bind-try", &path, &path]);
    }
    // The program loader is found through these.
    for (link, target) in [("/lib", "usr/lib"), ("/lib64", "usr/lib64")] {
        if fs::read_link(link).is_ok_and(|t| t == Path::new(target)) {
            add(&[&"--symlink", &target, &link]);
        }
    }
    let ChildPaths {
        exe, self_dir, tmp, ..
    } = request.paths;
    if request.reads("$SELF/**") {
        add(&[&"--ro-bind", &self_dir, &self_dir]);
    }
    add(&[&"--ro-bind", &exe, &exe]);
    match (request.reads("$TMP/**"), request.writes("$TMP/**")) {
        (_, true) => add(&[&"--bind", &tmp, &tmp]),
        (true, false) => add(&[&"--ro-bind", &tmp, &tmp]),
        (false, false) => {}
    }
    if request.writes("/dev/null") {
        add(&[&"--dev-bind", &"/dev/null", &"/dev/null"]);
    }
    add(&[&"--ro-bind", &binary, &INNER]);
    add(&[&"--remount-ro", &"/", &"--chdir", &"/", &"--"]);
    add(&[&INNER, &"inner", &report.to_string()]);
    args.extend(request.raw.iter().map(OsString::from));
    args
}

fn spawn(
    bwrap: &Path,
    args: &[OsString],
    environment: Vec<(String, OsString)>,
) -> Result<Jailed, Refusal> {
    let system = |e: io::Error| refusal("system-error", e.to_string());
    let stdin = socket(io::stdin()).map_err(system)?;
    let stdout = socket(io::stdout()).map_err(system)?;
    let stderr = socket(io::stderr()).map_err(system)?;
    let stdio = |socket: &Option<UnixStream>| match socket {
        Some(_) => Stdio::piped(),
        None => Stdio::inherit(),
    };
    let mut process = Command::new(bwrap)
        .args(args)
        .env_clear()
        .envs(environment)
        .stdin(stdio(&stdin))
        .stdout(stdio(&stdout))
        .stderr(stdio(&stderr))
        .spawn()
        .or_else(|e| match e.kind() {
            ErrorKind::NotFound => refuse(
                "bwrap-missing",
                "bubblewrap is not installed at /usr/bin/bwrap; install the bubblewrap package",
            ),
            _ => refuse("bwrap-failed", format!("cannot run bubblewrap: {e}")),
        })?;
    let mut output = Vec::new();
    if let (Some(from), Some(to)) = (stdin, process.stdin.take()) {
        // Nobody waits for this one: it may be reading when the child ends.
        thread::spawn(move || {
            pump(&from, to);
            let _ = from.shutdown(Shutdown::Read);
        });
    }
    if let (Some(from), Some(to)) = (process.stdout.take(), stdout) {
        output.push(pump_output(from, to));
    }
    if let (Some(from), Some(to)) = (process.stderr.take(), stderr) {
        output.push(pump_output(from, to));
    }
    Ok(Jailed { process, output })
}

/// One of this process's own stdio, if it is a socket. A child may have no socket but its host socket (C-09), so it
/// gets a pipe in its place. bubblewrap holds the pipe too, so its end is seen only when the child is gone.
fn socket(stdio: impl AsFd) -> io::Result<Option<UnixStream>> {
    let file = File::from(stdio.as_fd().try_clone_to_owned()?);
    if !file.metadata()?.file_type().is_socket() {
        return Ok(None);
    }
    let socket = UnixStream::from(OwnedFd::from(file));
    // The copy waits for data; otherwise "nothing yet" would look like the end.
    socket.set_nonblocking(false)?;
    Ok(Some(socket))
}

fn pump_output(from: impl Read + Send + 'static, to: UnixStream) -> JoinHandle<()> {
    thread::spawn(move || {
        pump(from, &to);
        let _ = to.shutdown(Shutdown::Write);
    })
}

/// Copies until one side is closed. Not `io::copy`: from a socket to a pipe that is one `splice`, which holds a
/// short message back until more follows.
fn pump(mut from: impl Read, mut to: impl Write) {
    let mut buffer = [0; 16 * 1024];
    loop {
        match from.read(&mut buffer) {
            Ok(0) => return,
            Ok(n) if to.write_all(&buffer[..n]).is_ok() => {}
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            _ => return,
        }
    }
}

/// bubblewrap stopped before the inner run could report. Find out whether user namespaces are the reason.
fn namespaces_failed(end: &str) -> Result<Jailed, Refusal> {
    let works = Command::new(BWRAP)
        .args(["--unshare-user", "--unshare-net", "--ro-bind", "/", "/"])
        .arg("/usr/bin/true")
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    if works.is_ok_and(|s| s.success()) {
        return refuse(
            "bwrap-failed",
            format!(
                "bubblewrap stopped before the child started ({end}); its message is on stderr"
            ),
        );
    }
    refuse(
        "userns-blocked",
        "bubblewrap cannot create a user namespace. On Ubuntu 23.10 or later, install the apparmor-profiles \
         package and load its bwrap-userns-restrict profile for /usr/bin/bwrap: it allows the namespace and \
         keeps the child restricted",
    )
}

/// Runs inside bubblewrap. It returns only when the child could not be executed.
fn inner(report: &str, raw: &[String]) -> i32 {
    let Some(report) = report.parse().ok().and_then(sys::take_inherited) else {
        return REFUSED;
    };
    let sealed = sys::set_inherited(&report, false);
    let mut report = File::from(report);
    let result = match sealed {
        Ok(()) => become_child(raw, &mut report),
        Err(e) => refuse("system-error", e.to_string()),
    };
    if let Err(Refusal { code, reason }) = result {
        let _ = report.write_all(format!("{code}\n{reason}").as_bytes());
    }
    REFUSED
}

fn become_child(raw: &[String], report: &mut File) -> Result<(), Refusal> {
    // In bubblewrap's new process namespace its own init is 1 and this is 2. Anywhere else the namespaces and
    // mounts are missing.
    if process::id() != 2 || !Path::new(INNER).exists() {
        return refuse("bad-request", "inner runs only inside bubblewrap");
    }
    let request = Request::parse(raw)?;
    match restrict_files(&request) {
        Ok(status) => fully_enforced(status)?,
        Err(e) => return refuse("landlock-failed", e.to_string()),
    }
    if let Err(e) = seccomp::apply(request.profile.network) {
        return refuse("seccomp-failed", e.to_string());
    }
    if let Err(e) = report.write_all(JAILED.as_bytes()) {
        return refuse("system-error", e.to_string());
    }
    let mut child = Command::new(request.paths.exe);
    // Again, because bubblewrap adds PWD.
    child.env_clear().envs(request.environment());
    let error = child.args(request.args).exec();
    refuse("exec-failed", format!("cannot run the child: {error}"))
}

fn fully_enforced(status: RulesetStatus) -> Result<(), Refusal> {
    match status {
        RulesetStatus::FullyEnforced => Ok(()),
        _ => refuse(
            "landlock-partial",
            "this kernel enforces only part of the Landlock rules",
        ),
    }
}

/// Landlock: the second lock on files, behind the mounts, and no TCP at all.
fn restrict_files(request: &Request) -> Result<RulesetStatus, landlock::RulesetError> {
    let read: BitFlags<AccessFs> = make_bitflags!(AccessFs::{ReadFile | ReadDir});
    let run = AccessFs::ReadFile | AccessFs::Execute;
    // No execution of what the child wrote, no device files, and no socket another process could find.
    let write = AccessFs::from_all(LANDLOCK)
        & !make_bitflags!(AccessFs::{Execute | MakeSock | MakeChar | MakeBlock});
    let ChildPaths {
        exe, self_dir, tmp, ..
    } = request.paths;

    let mut rules = vec![(exe, run)];
    rules.extend(request.system().map(|p| (Path::new(p), read)));
    // The kernel executes the loader on behalf of the child's binary.
    let loader = fs::canonicalize(LOADER).unwrap_or_default();
    if request.system().any(|p| loader.starts_with(p)) {
        rules.push((&loader, run));
    }
    if request.reads("$SELF/**") {
        rules.push((self_dir, read));
    }
    if request.reads("$TMP/**") {
        rules.push((tmp, read));
    }
    if request.writes("$TMP/**") {
        rules.push((tmp, write));
    }
    if request.writes("/dev/null") {
        let null = AccessFs::ReadFile | AccessFs::WriteFile;
        rules.push((Path::new("/dev/null"), null));
    }

    let mut ruleset = Ruleset::default()
        .set_compatibility(CompatLevel::HardRequirement)
        .handle_access(AccessFs::from_all(LANDLOCK))?
        .handle_access(AccessNet::from_all(LANDLOCK))?
        .create()?;
    for (path, access) in rules {
        // It leaves out a path that does not exist: that grants less, never more.
        ruleset = ruleset.add_rules(path_beneath_rules([path], access))?;
    }
    Ok(ruleset.restrict_self()?.ruleset)
}

#[cfg(target_arch = "x86_64")]
const LOADER: &str = "/lib64/ld-linux-x86-64.so.2";
#[cfg(target_arch = "aarch64")]
const LOADER: &str = "/lib/ld-linux-aarch64.so.1";

#[cfg(test)]
#[path = "../tests/probe/mod.rs"]
mod probe;

#[cfg(test)]
mod tests {
    use super::probe::{Outside, UNJAILED};
    use super::*;

    fn code<T>(result: Result<T, Refusal>) -> String {
        result.err().map(|r| r.code).unwrap_or_default()
    }

    // C-07 missing primitive refuses launch
    #[test]
    fn c_07_missing_primitive_refuses_launch_bwrap_missing() {
        let missing = Path::new("/nonexistent/bwrap");
        assert_eq!(code(spawn(missing, &[], vec![])), "bwrap-missing");
        assert_eq!(BWRAP, "/usr/bin/bwrap");
    }

    #[test]
    fn c_07_missing_primitive_refuses_launch_landlock_below_the_floor() {
        for abi in [0, 1, 3] {
            assert_eq!(code(landlock_floor(Ok(abi))), "landlock-too-old");
        }
        assert_eq!(landlock_floor(Ok(4)), Ok(()));
        let off = io::Error::from_raw_os_error(libc::EOPNOTSUPP);
        assert_eq!(code(landlock_floor(Err(off))), "landlock-unavailable");
    }

    #[test]
    fn c_07_missing_primitive_refuses_launch_landlock_partially_enforced() {
        for status in [RulesetStatus::PartiallyEnforced, RulesetStatus::NotEnforced] {
            assert_eq!(code(fully_enforced(status)), "landlock-partial");
        }
        assert_eq!(fully_enforced(RulesetStatus::FullyEnforced), Ok(()));
    }

    fn request(profile: &str) -> Vec<String> {
        let paths = [
            "/srv/app/bin",
            "/srv/app/self",
            "/srv/app/tmp",
            "/home/sample",
        ];
        let args = [&[profile], &paths[..], &["--", "x"]].concat();
        args.into_iter().map(str::to_owned).collect()
    }

    #[test]
    fn c_08_only_what_the_profile_names_is_mounted() {
        let mounts = |profile: &str| {
            let raw = request(profile);
            let parsed = Request::parse(&raw).unwrap();
            let args = bwrap_args(&parsed, Path::new("/opt/hn-jail"), 9);
            let args: Vec<_> = args.iter().map(|a| a.to_str().unwrap()).collect();
            let binds = args
                .windows(2)
                .filter(|w| w[0].contains("bind") && !w[1].starts_with("/usr/"));
            binds.map(|w| w.join(" ")).collect::<Vec<_>>()
        };
        let exe = "--ro-bind /srv/app/bin".to_owned();
        let null = "--dev-bind /dev/null".to_owned();
        let inner = "--ro-bind /opt/hn-jail".to_owned();
        let small = vec![exe.clone(), null.clone(), inner.clone()];
        assert_eq!(mounts("agentd"), small);
        assert_eq!(mounts("engined"), small);
        let own = "--ro-bind /srv/app/self".to_owned();
        let tmp = "--bind /srv/app/tmp".to_owned();
        let large = vec![own, exe, tmp, null, inner];
        assert_eq!(mounts("mcp-stdio"), large);
        assert_eq!(mounts("skill-script"), large);
    }

    #[test]
    fn c_08_every_namespace_is_new_and_required() {
        let raw = request("agentd");
        let parsed = Request::parse(&raw).unwrap();
        let args = bwrap_args(&parsed, Path::new("/opt/hn-jail"), 9);
        let args: Vec<_> = args.iter().map(|a| a.to_str().unwrap()).collect();
        let expected = "--unshare-user --unshare-pid --unshare-net --unshare-ipc --unshare-uts \
            --unshare-cgroup --die-with-parent --new-session --cap-drop ALL";
        assert!(args.join(" ").starts_with(expected), "{args:?}");
    }

    #[test]
    fn c_08_tmp_is_never_a_system_directory() {
        for tmp in ["/run", "/etc", "/usr", "/usr/lib/app", "/dev/shm"] {
            let mut raw = request("mcp-stdio");
            raw[3] = tmp.to_owned();
            assert_eq!(code(Request::parse(&raw)), "bad-path", "{tmp}");
        }
        let mut raw = request("mcp-stdio");
        raw[2] = "/run".to_owned();
        assert_eq!(code(Request::parse(&raw)), "bad-path");
    }

    /// Runs the probe behind the layer that `child` puts around it, and without one before and after. The profile is
    /// the widest one, `mcp-stdio`. Each test checks the code that a real launch uses, so a layer that stops
    /// working shows here, although the other layers still hold the child.
    fn behind(layer: &str, expected: &str, child: fn(&Request) -> Command) {
        let mut target = env::current_exe().unwrap();
        target.pop(); // Not the temp directory, because the probe also looks at /tmp.
        let base = target.join(format!("hn-layer-{layer}"));
        let _ = fs::remove_dir_all(&base);
        let paths = ["self", "tmp"].map(|name| base.join(name));
        for path in &paths {
            fs::create_dir_all(path).unwrap();
        }
        let outside = Outside::new(&base);
        let script = outside.script(&paths[1]);
        let python = fs::canonicalize("/usr/bin/python3").unwrap();
        let [own, tmp] = paths.each_ref().map(|path| path.to_str().unwrap());
        let mut raw = request("mcp-stdio");
        let real = [python.to_str().unwrap(), own, tmp].map(str::to_owned);
        raw.splice(1..4, real);

        let run = |mut command: Command| {
            let out = command.args(["-I", "-c", &script]).output().unwrap();
            // A path that is taken would be another reason why a child cannot bind it.
            let _ = fs::remove_file(paths[1].join("s"));
            let errors = String::from_utf8_lossy(&out.stderr);
            assert!(out.status.success(), "{layer}: {errors}");
            String::from_utf8(out.stdout).unwrap()
        };
        let control = || outside.assert("the control", &run(Command::new(&python)), UNJAILED);
        control();
        // Landlock and seccomp stay on the thread that applied them, and on what it starts.
        let said = thread::scope(|scope| {
            let jailed = scope.spawn(|| run(child(&Request::parse(&raw).unwrap())));
            jailed.join().unwrap()
        });
        outside.assert(layer, &said, expected);
        control();
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    #[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
    fn c_03_c_08_namespaces_and_mounts_alone_hide_the_host() {
        let expected = "read=ENOENT write=EROFS tmp=ENOENT exec=ENOENT signal=ESRCH tcp=ECONNREFUSED \
            tcp6=ECONNREFUSED udp=ECONNREFUSED unix=ENOENT abstract=ECONNREFUSED \
            bind=ok bind_unix=ok netlink=ok raw=EPROTONOSUPPORT";
        behind("namespaces", expected, |request| {
            let mut args = bwrap_args(request, Path::new("/usr/bin/true"), 9);
            // Everything up to the inner run, which would add the other two layers.
            let inner = args.iter().rposition(|arg| arg == INNER).unwrap();
            args.truncate(inner);
            let mut command = Command::new(BWRAP);
            command.args(args).arg(request.paths.exe);
            command
        });
    }

    #[test]
    #[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
    fn c_03_c_08_landlock_alone_denies_files_programs_and_tcp() {
        // Landlock ABI 4 has no rule for the ones that are ok; the namespaces and seccomp deny those.
        let expected = "read=EACCES write=EACCES tmp=EACCES exec=EACCES signal=ok tcp=EACCES \
            tcp6=EACCES udp=ok unix=ok abstract=ok \
            bind=EACCES bind_unix=EACCES netlink=ok raw=EPROTONOSUPPORT";
        behind("landlock", expected, |request| {
            assert_eq!(
                restrict_files(request).unwrap(),
                RulesetStatus::FullyEnforced
            );
            Command::new(request.paths.exe)
        });
    }

    #[test]
    #[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
    fn c_03_c_09_seccomp_alone_denies_every_socket_but_unix_ones() {
        let expected = "read=ok write=ok tmp=ok exec=ok signal=ok tcp=EPERM tcp6=EPERM udp=EPERM \
            unix=ok abstract=ok bind=EPERM bind_unix=ok netlink=EPERM raw=EPERM";
        behind("seccomp", expected, |request| {
            seccomp::apply(request.profile.network).unwrap();
            Command::new(request.paths.exe)
        });
    }

    #[test]
    fn a_status_line_stays_one_line_of_json() {
        let refusal = Refusal {
            code: "x".to_owned(),
            reason: "a \"b\"\n\\c".to_owned(),
        };
        let line = "{\"status\":\"refused\",\"code\":\"x\",\"reason\":\"a 'b'''c\"}\n";
        assert_eq!(status_line(&refusal), line);
    }
}
