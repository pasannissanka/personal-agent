//! Windows backend (C-07, C-08, ADR-0052). `hn-jail run` makes an AppContainer without capabilities and a job object
//! with the launcher's limits, gives the AppContainer access to the child's own files, and starts the child in both.
//! It waits for the child, and then takes the access and the AppContainer away again.
//!
//! The launcher passes descriptors as on Linux, in the table that libuv and the C runtimes use: 3, where exactly one
//! status line is written, and 4, the child's pipe to hostd, if its profile has one. The child gets stdio and 4.

use crate::profile::{ChildPaths, check_paths};
use crate::request::{
    REFUSED, Refusal, Request, STARTED, check_dev_flag, refusal, refuse, status_line,
};
use crate::sys::{self, Access, Limits};
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::hash::{BuildHasher, Hasher, RandomState};
use std::io::Write;
use std::os::windows::io::{AsRawHandle, OwnedHandle, RawHandle};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use std::{env, fs, io, thread};

const STATUS: usize = 3;
const HOST: usize = 4;
/// Exit code when the child ran, but some of its access or its AppContainer is still there.
const NOT_CLEAN: i32 = 71;
/// Variables that Windows itself needs or sets, so no secret may have their names.
const OWN_VARIABLES: [&str; 4] = ["LOCALAPPDATA", "SYSTEMROOT", "TEMP", "TMP"];

/// Starts the name of every AppContainer that hn-jail makes.
const PREFIX: &str = "hn-jail-";
/// Between the paths that are noted with an AppContainer. No path can hold it.
const SEPARATOR: &str = "|";

/// The steps of a launch that Windows can refuse. The tests let each of them fail.
trait System {
    type Sid;
    type Job;
    type Process;
    /// An AppContainer without capabilities and without a place to store data.
    /// `grants` are noted with it, so that `sweep` finds them if this process is killed.
    fn make_container(&self, name: &str, grants: &[(&Path, Access)]) -> io::Result<Self::Sid>;
    fn set_access(&self, path: &Path, sid: &Self::Sid, access: Access) -> io::Result<()>;
    fn delete_container(&self, name: &str) -> io::Result<()>;
    fn make_job(&self, limits: Limits) -> io::Result<Self::Job>;
    /// The process does not run before `resume`.
    fn start(&self, sid: &Self::Sid, job: &Self::Job) -> io::Result<Self::Process>;
    fn is_confined(
        &self,
        process: &Self::Process,
        sid: &Self::Sid,
        job: &Self::Job,
        limits: Limits,
    ) -> io::Result<bool>;
    fn resume(&self, process: &Self::Process) -> io::Result<()>;
    /// Returns when nothing runs in the job any more.
    fn kill(&self, job: &Self::Job) -> io::Result<()>;
}

/// A child in its jail. Whoever holds it must call `clean`.
struct Jailed<'a, S: System> {
    system: &'a S,
    name: &'a str,
    sid: S::Sid,
    /// Where the child has access.
    granted: Vec<&'a Path>,
    job: Option<S::Job>,
}

impl<S: System> Jailed<'_, S> {
    /// Ends all that runs in the jail and removes what was made for it. It goes on after a failure, and says so. The
    /// AppContainer stays while an access entry could be left, so that the next start finds both.
    fn clean(&self) -> bool {
        let mut done = self
            .job
            .as_ref()
            .is_none_or(|job| self.system.kill(job).is_ok());
        for path in &self.granted {
            done &= self
                .system
                .set_access(path, &self.sid, Access::None)
                .is_ok();
        }
        done && self.system.delete_container(self.name).is_ok()
    }
}

/// Returns once the child is jailed, checked and running. After a refusal nothing of it is left.
fn launch<'a, S: System>(
    system: &'a S,
    name: &'a str,
    grants: &[(&'a Path, Access)],
    limits: Limits,
) -> Result<(Jailed<'a, S>, S::Process), Refusal> {
    let sid = match system.make_container(name, grants) {
        Ok(sid) => sid,
        Err(e) => {
            // It can fail halfway, with the AppContainer made.
            let _ = system.delete_container(name);
            return refuse("no-appcontainer", e.to_string());
        }
    };
    let mut jailed = Jailed {
        system,
        name,
        sid,
        granted: Vec::new(),
        job: None,
    };
    let result = fill(&mut jailed, grants, limits);
    match result {
        Ok(process) => Ok((jailed, process)),
        Err(mut refusal) => {
            if !jailed.clean() {
                refusal.reason += "; not all of it could be removed";
            }
            Err(refusal)
        }
    }
}

fn fill<'a, S: System>(
    jailed: &mut Jailed<'a, S>,
    grants: &[(&'a Path, Access)],
    limits: Limits,
) -> Result<S::Process, Refusal> {
    let system = jailed.system;
    for &(path, access) in grants {
        // First, because a failure can leave a part of the entries in a tree.
        jailed.granted.push(path);
        let made = system.set_access(path, &jailed.sid, access);
        made.map_err(|e| refusal("no-access-entries", format!("{path:?}: {e}")))?;
    }
    let job = system.make_job(limits);
    let job = job.map_err(|e| refusal("no-job", e.to_string()))?;
    let job = &*jailed.job.insert(job);
    let failed = |e: io::Error| refusal("exec-failed", e.to_string());
    let process = system.start(&jailed.sid, job).map_err(failed)?;
    match system.is_confined(&process, &jailed.sid, job, limits) {
        Ok(true) => {}
        Ok(false) => return refuse("not-confined", "the child is not in its jail"),
        Err(e) => return refuse("not-confined", format!("cannot check the jail: {e}")),
    }
    system.resume(&process).map_err(failed)?;
    Ok(process)
}

/// Windows itself, for one child.
struct Windows<'a> {
    exe: &'a Path,
    command_line: OsString,
    environment: Vec<(String, OsString)>,
    directory: PathBuf,
    descriptors: Vec<Option<RawHandle>>,
}

impl System for Windows<'_> {
    type Sid = sys::Sid;
    type Job = sys::Job;
    type Process = sys::Process;

    fn make_container(&self, name: &str, grants: &[(&Path, Access)]) -> io::Result<sys::Sid> {
        let sid = sys::make_container(name)?;
        let paths: Vec<_> = grants.iter().map(|(path, _)| path.as_os_str()).collect();
        // Before the first access entry: if this fails, there is nothing else to remove.
        sys::note(&sid, &paths.join(OsStr::new(SEPARATOR)))?;
        // Windows makes a folder that the child could write to. No profile has such a grant.
        let folder = sys::container_folder(&sid)?;
        let own = folder.ancestors().find(|p| p.ends_with(name));
        fs::remove_dir_all(own.ok_or(io::ErrorKind::NotFound)?)?;
        Ok(sid)
    }

    fn set_access(&self, path: &Path, sid: &sys::Sid, access: Access) -> io::Result<()> {
        set_access(path, sid, access)
    }

    fn delete_container(&self, name: &str) -> io::Result<()> {
        sys::delete_container(name)
    }

    fn make_job(&self, limits: Limits) -> io::Result<sys::Job> {
        sys::Job::new(limits)
    }

    fn start(&self, sid: &sys::Sid, job: &sys::Job) -> io::Result<sys::Process> {
        let start = sys::Start {
            exe: self.exe,
            command_line: &self.command_line,
            environment: &self.environment,
            directory: &self.directory,
            descriptors: &self.descriptors,
        };
        sys::Process::start(&start, sid, job)
    }

    fn is_confined(
        &self,
        process: &sys::Process,
        sid: &sys::Sid,
        job: &sys::Job,
        limits: Limits,
    ) -> io::Result<bool> {
        process.is_confined(sid, job, limits)
    }

    fn resume(&self, process: &sys::Process) -> io::Result<()> {
        process.resume()
    }

    fn kill(&self, job: &sys::Job) -> io::Result<()> {
        job.kill()?;
        let end = Instant::now() + Duration::from_secs(5);
        while !job.is_empty()? {
            if Instant::now() > end {
                return Err(io::ErrorKind::TimedOut.into());
            }
            thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    }
}

fn set_access(path: &Path, sid: &sys::Sid, access: Access) -> io::Result<()> {
    // Several children can share a binary, and each has an hn-jail of its own.
    let _lock = sys::Lock::take(r"Global\hn-jail-access", 10_000)?;
    sys::set_access(path, sid, access)
}

/// Removes what an hn-jail left that was killed: the job object ended its child, but nobody took the access away. What
/// cannot be removed stays noted for the next start. It is no reason to refuse: it names an AppContainer that no
/// child will ever run in again. Returns the first failure, after it has tried them all.
fn sweep() -> io::Result<()> {
    let mut result = Ok(());
    for (name, note) in sys::containers()? {
        if name.starts_with(PREFIX) && !sys::Alive::is(&name) {
            result = result.and(note.and_then(|note| remove(&name, &note.to_string_lossy())));
        }
    }
    result
}

/// The AppContainer goes last, because the paths are noted with it.
fn remove(name: &str, note: &str) -> io::Result<()> {
    let sid = sys::sid_of(name)?;
    for path in note.split(SEPARATOR).filter(|path| is_local(path)) {
        if Path::new(path).try_exists()? {
            set_access(Path::new(path), &sid, Access::None)?;
        }
    }
    sys::delete_container(name)
}

/// A path on a drive. hn-jail notes no other, and to open one could connect to another computer.
fn is_local(path: &str) -> bool {
    matches!(path.as_bytes(), [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic())
}

/// The binary's entry point. Returns the exit code.
pub fn main() -> i32 {
    let mut pipes = sys::take_pipes();
    let mut take = |n: usize| pipes.get_mut(n).and_then(Option::take);
    let Some(status) = take(STATUS) else {
        let _ = writeln!(io::stderr(), "hn-jail: no status pipe on descriptor 3");
        return REFUSED;
    };
    let mut status = Some(File::from(status));
    match run(&mut status, take(HOST)) {
        Ok(code) => code,
        Err(refusal) => {
            let line = status_line(&refusal);
            let _ = status.map(|mut status| status.write_all(line.as_bytes()));
            let _ = io::stderr().write_all(line.as_bytes());
            REFUSED
        }
    }
}

/// Starts the child, reports it, and returns its exit code when it has ended and its access is gone.
fn run(status: &mut Option<File>, host: Option<OwnedHandle>) -> Result<i32, Refusal> {
    check_dev_flag()?;
    let args: Result<Vec<String>, _> = env::args_os().skip(1).map(OsString::into_string).collect();
    let args = args.unwrap_or_default();
    let [first, raw @ ..] = args.as_slice() else {
        return refuse("bad-request", "usage: hn-jail run <request>");
    };
    if first != "run" {
        return refuse("bad-request", "usage: hn-jail run <request>");
    }
    let request = Request::parse(raw)?;
    request.check_items("Windows")?;
    let limits = limits(&request.limits)?;
    if let Some(name) = request.secrets.iter().find(|n| OWN_VARIABLES.contains(n)) {
        return refuse("bad-request", format!("Windows uses this name: {name}"));
    }
    let system = |e: io::Error| refusal("system-error", e.to_string());
    let windows = sys::windows_directory().map_err(system)?;
    // Before this child's paths are checked, because it can take a while.
    if let Err(e) = sweep() {
        let _ = writeln!(
            io::stderr(),
            "hn-jail: cannot remove what is left of a crash: {e}"
        );
    }
    check_places(&request.paths, &windows)?;
    let descriptors = descriptors(&request, host.as_ref())?;
    let ChildPaths {
        exe, self_dir, tmp, ..
    } = request.paths;

    // Nobody can guess it, because its keys come from the system's random numbers: a child that wants to share an object
    // with another one must know this name.
    let random = RandomState::new().build_hasher().finish();
    let name = format!("{PREFIX}{}-{random:016x}", std::process::id());
    let parent = sys::Parent::open().map_err(system)?;
    // Before the AppContainer is made, so that no other hn-jail takes it for a leftover.
    let _alive = sys::Alive::new(&name).map_err(system)?;
    let mut grants = vec![(exe, Access::Run)];
    if request.reads("$SELF/**") {
        grants.push((self_dir, Access::Read));
    }
    let mut data = windows.clone();
    let temp = tmp.join("Packages").join(&name);
    if request.writes("$TMP/**") {
        // Windows points TEMP here, whatever the environment says.
        fs::create_dir_all(temp.join(r"AC\Temp")).map_err(system)?;
        data = tmp.into();
        grants.push((tmp, Access::Write));
    } else if request.reads("$TMP/**") {
        grants.push((tmp, Access::Read));
    }
    let mut environment = request.environment();
    environment.push(("LOCALAPPDATA".to_owned(), data.into()));
    environment.push(("SystemRoot".to_owned(), windows.clone().into()));
    environment.sort_by_key(|(name, _)| name.to_uppercase());
    let child = Windows {
        exe,
        command_line: command_line(exe, request.args),
        environment,
        directory: windows.join("System32"),
        descriptors,
    };
    let result = launch(&child, &name, &grants, limits);
    let (jailed, process) = result.inspect_err(|_| drop(fs::remove_dir_all(&temp)))?;
    // Closed now: its end tells the launcher that no more will come.
    let told = status.take().map(|mut status| status.write_all(STARTED));
    let code = match told {
        // Without its launcher nothing owns this child: it ends here, and then its access goes.
        Some(Ok(())) => process.wait(&parent).ok().flatten().unwrap_or(REFUSED),
        _ => REFUSED,
    };
    let clean = jailed.clean();
    let _ = fs::remove_dir_all(&temp);
    if !clean {
        let _ = writeln!(io::stderr(), "hn-jail: not all of the jail was removed");
        return Ok(NOT_CLEAN);
    }
    Ok(code)
}

/// All three are required: a job without one of them would limit less than the launcher believes.
fn limits(items: &[&str]) -> Result<Limits, Refusal> {
    let number = |name: &str| {
        let mut values = items.iter().filter_map(|item| item.strip_prefix(name));
        match (values.next().map(str::parse::<usize>), values.next()) {
            (Some(Ok(value)), None) => Ok(value),
            _ => refuse("no-job", format!("needs {name}<number> exactly once")),
        }
    };
    let small = |name| {
        let value = u32::try_from(number(name)?);
        value.map_err(|_| refusal("no-job", format!("too large: {name}")))
    };
    Ok(Limits {
        // Windows counts whole pages, and would report another number than it was given.
        memory: number("memory:")? & !4095,
        processes: small("processes:")?,
        cpu_rate: small("cpu-rate:")?,
    })
}

/// The paths are real, and none of them gives the child a directory of the system.
fn check_places(paths: &ChildPaths, windows: &Path) -> Result<(), Refusal> {
    check_paths(paths).map_err(|e| refusal("bad-profile", e.to_string()))?;
    let bad = |why: &str, path: &Path| refuse("bad-path", format!("{why}: {path:?}"));
    for path in [paths.exe, paths.self_dir, paths.tmp, paths.home] {
        // A link would open something other than what the paths were checked for. Windows answers `\\?\C:\...`.
        let real = path.canonicalize().unwrap_or_default();
        if real.as_os_str() != OsStr::new(&format!(r"\\?\{}", path.display())) {
            return bad("missing, or not the file's real name", path);
        }
    }
    // Windows runs a script through cmd.exe, which reads the arguments in its own way.
    if !paths.exe.extension().is_some_and(|e| e == "exe") || !paths.exe.is_file() {
        return bad("not a program", paths.exe);
    }
    let lower = |path: &Path| PathBuf::from(path.to_string_lossy().to_lowercase());
    let windows = lower(windows);
    if lower(paths.exe).starts_with(&windows) {
        return bad("a program of Windows", paths.exe);
    }
    for path in [paths.self_dir, paths.tmp] {
        let own = lower(path);
        let system = own.starts_with(&windows) || windows.starts_with(&own);
        // The drive, its root and one name.
        if !path.is_dir() || system || path.components().count() < 4 {
            return bad("not a directory for a child", path);
        }
    }
    Ok(())
}

/// What the child inherits, by number. Everything is a pipe or a device such as the null device: the child must
/// get no handle to a console, a file or a socket of hostd.
fn descriptors(
    request: &Request,
    host: Option<&OwnedHandle>,
) -> Result<Vec<Option<RawHandle>>, Refusal> {
    let stdio = [
        io::stdin().as_raw_handle(),
        io::stdout().as_raw_handle(),
        io::stderr().as_raw_handle(),
    ];
    if let Some(n) = stdio
        .iter()
        .position(|&h| !sys::is_pipe(h) && !sys::is_null_device(h))
    {
        return refuse(
            "bad-stdio",
            format!("descriptor {n} is not a pipe or a null device"),
        );
    }
    let mut all: Vec<_> = stdio.into_iter().map(Some).collect();
    if request.uses_host_socket() {
        match host {
            Some(host) => all.extend([None, Some(host.as_raw_handle())]),
            None => return refuse("no-host-socket", "descriptor 4 is not a pipe"),
        }
    }
    Ok(all)
}

/// Quoted so that the C runtimes read back the same arguments.
fn command_line(exe: &Path, args: &[String]) -> OsString {
    let mut line = OsString::from("\"");
    line.push(exe);
    line.push("\"");
    for arg in args {
        let mut quoted = String::from(" \"");
        let mut backslashes = 0;
        for c in arg.chars() {
            if c == '"' {
                // Twice, and one for the quote.
                quoted.extend(std::iter::repeat_n('\\', backslashes + 1));
            }
            backslashes = if c == '\\' { backslashes + 1 } else { 0 };
            quoted.push(c);
        }
        quoted.extend(std::iter::repeat_n('\\', backslashes));
        quoted.push('"');
        line.push(quoted);
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// Writes down each step. The one named `fails` fails, and `outside` is a child that is not in its jail.
    struct Fake {
        fails: &'static str,
        steps: RefCell<Vec<String>>,
    }

    impl Fake {
        fn step(&self, name: &str, detail: impl std::fmt::Debug) -> io::Result<()> {
            self.steps.borrow_mut().push(format!("{name} {detail:?}"));
            match self.fails == name {
                true => Err(io::ErrorKind::PermissionDenied.into()),
                false => Ok(()),
            }
        }
    }

    impl System for Fake {
        type Sid = ();
        type Job = ();
        type Process = ();
        fn make_container(&self, _: &str, _: &[(&Path, Access)]) -> io::Result<()> {
            self.step("container", ())
        }
        fn set_access(&self, path: &Path, (): &(), access: Access) -> io::Result<()> {
            let name = if access == Access::None {
                "revoke"
            } else {
                "grant"
            };
            self.step(name, path)
        }
        fn delete_container(&self, _: &str) -> io::Result<()> {
            self.step("delete", ())
        }
        fn make_job(&self, _: Limits) -> io::Result<()> {
            self.step("job", ())
        }
        fn start(&self, (): &(), (): &()) -> io::Result<()> {
            self.step("start", ())
        }
        fn is_confined(&self, (): &(), (): &(), (): &(), _: Limits) -> io::Result<bool> {
            self.step("check", ()).map(|()| self.fails != "outside")
        }
        fn resume(&self, (): &()) -> io::Result<()> {
            self.step("resume", ())
        }
        fn kill(&self, (): &()) -> io::Result<()> {
            self.step("kill", ())
        }
    }

    const LIMITS: Limits = Limits {
        memory: 1 << 28,
        processes: 8,
        cpu_rate: 5000,
    };

    /// The refusal's code, and the steps taken.
    fn outcome(fails: &'static str) -> (String, Vec<String>) {
        let fake = Fake {
            fails,
            steps: RefCell::default(),
        };
        let grants = [("a", Access::Read), ("b", Access::Write)];
        let grants = grants.map(|(p, access)| (Path::new(p), access));
        let result = launch(&fake, "name", &grants, LIMITS);
        let code = result.err().map(|r| r.code).unwrap_or_default();
        (code, fake.steps.take())
    }

    #[test]
    fn c_07_missing_primitive_refuses_launch() {
        let undo = ["revoke \"a\"", "revoke \"b\"", "delete ()"];
        let killed = ["kill ()", undo[0], undo[1], undo[2]];
        let cases: [(&str, &str, &[&str]); 7] = [
            ("container", "no-appcontainer", &undo[2..]),
            ("grant", "no-access-entries", &[undo[0], undo[2]]),
            ("job", "no-job", &undo),
            ("start", "exec-failed", &killed),
            ("check", "not-confined", &killed),
            ("outside", "not-confined", &killed),
            ("resume", "exec-failed", &killed),
        ];
        for (fails, code, cleaned) in cases {
            let (refused, steps) = outcome(fails);
            assert_eq!(refused, code, "{fails}");
            assert!(
                steps
                    .iter()
                    .map(String::as_str)
                    .collect::<Vec<_>>()
                    .ends_with(cleaned),
                "{fails}: {steps:?}"
            );
            let ran = steps.iter().any(|s| s.starts_with("resume"));
            assert_eq!(ran, fails == "resume", "{fails}: {steps:?}");
        }
    }

    #[test]
    fn c_08_an_appcontainer_stays_while_its_access_does() {
        let fake = Fake {
            fails: "revoke",
            steps: RefCell::default(),
        };
        let grants = [
            (Path::new("a"), Access::Read),
            (Path::new("b"), Access::Write),
        ];
        let (jailed, ()) = launch(&fake, "name", &grants, LIMITS).ok().unwrap();
        assert!(!jailed.clean());
        let steps = fake.steps.take();
        assert!(steps.ends_with(&["kill ()", "revoke \"a\"", "revoke \"b\""].map(String::from)));
    }

    #[test]
    fn c_08_only_paths_on_a_drive_are_cleaned() {
        assert!(is_local(r"C:\dir"));
        for path in [
            "",
            "C:",
            "C:dir",
            r"\\host\share",
            r"\\?\UNC\host\share",
            r"\dir",
        ] {
            assert!(!is_local(path), "{path}");
        }
    }

    #[test]
    fn c_07_the_child_runs_only_after_the_check() {
        let (refused, steps) = outcome("");
        assert_eq!(refused, "");
        let steps: Vec<_> = steps.iter().filter_map(|s| s.split(' ').next()).collect();
        let all = [
            "container",
            "grant",
            "grant",
            "job",
            "start",
            "check",
            "resume",
        ];
        assert_eq!(steps, all);
    }

    #[test]
    fn c_08_every_limit_is_required_once() {
        let all = ["memory:268435456", "processes:8", "cpu-rate:5000"];
        assert_eq!(limits(&all), Ok(LIMITS));
        for n in 0..3 {
            let two = all.iter().enumerate().filter(|(i, _)| *i != n);
            let mut two: Vec<_> = two.map(|(_, item)| *item).collect();
            assert_eq!(limits(&two).unwrap_err().code, "no-job");
            let name = all[n].split_inclusive(':').next().unwrap();
            for value in ["", "x", "-1", "99999999999999999999"] {
                let bad = format!("{name}{value}");
                let mut items = two.clone();
                items.push(&bad);
                assert_eq!(limits(&items).unwrap_err().code, "no-job", "{bad}");
            }
            two.extend([all[n], all[n]]);
            assert_eq!(limits(&two).unwrap_err().code, "no-job");
        }
    }

    #[test]
    fn arguments_are_quoted_for_the_c_runtime() {
        let args = ["", "a b", r"C:\dir\", r#"say "hi""#, r#"\""#, r"a\\b"].map(str::to_owned);
        let line = command_line(Path::new(r"C:\my app\x.exe"), &args);
        let expected = r#""C:\my app\x.exe" "" "a b" "C:\dir\\" "say \"hi\"" "\\\"" "a\\b""#;
        assert_eq!(line, expected);
    }
}
