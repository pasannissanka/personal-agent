//! Runs the real binary. The child is the system's python3, so a probe is a few lines of script.
//! Tests that need a working jail are ignored by default; the `jail` CI job runs them with `--include-ignored`,
//! where a missing primitive is a failure and not a skip.
#![cfg(target_os = "linux")]

mod probe;

use probe::{Outside, UNJAILED};
use seccompiler::{
    BpfProgram, SeccompAction, SeccompCmpArgLen, SeccompCmpOp, SeccompCondition, SeccompFilter,
    SeccompRule, apply_filter,
};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::os::fd::OwnedFd;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const NEEDS: &str = "needs bubblewrap, user namespaces, Landlock ABI 4 and HN_TEST_CGROUP";

/// Directories for one test.
struct Dirs {
    base: PathBuf,
    own: PathBuf,
    tmp: PathBuf,
    python: PathBuf,
}

fn dirs(test: &str) -> Dirs {
    let root = Path::new(env!("CARGO_TARGET_TMPDIR"))
        .canonicalize()
        .unwrap();
    let base = root.join(test);
    let _ = fs::remove_dir_all(&base);
    let (own, tmp) = (base.join("self"), base.join("tmp"));
    fs::create_dir_all(&own).unwrap();
    fs::create_dir_all(&tmp).unwrap();
    fs::write(own.join("data"), "own").unwrap();
    fs::write(base.join("canary"), "canary").unwrap();
    let python = Path::new("/usr/bin/python3").canonicalize().unwrap();
    Dirs {
        base,
        own,
        tmp,
        python,
    }
}

struct Jail {
    process: Child,
    host: UnixStream,
    status: PathBuf,
}

/// Starts hn-jail as the launcher does: status on fd 3, the connected host socket on fd 4, and on fd 5 the
/// `cgroup.procs` of `HN_TEST_CGROUP`, a cgroup v2 directory this user may move processes into. Without the
/// variable fd 5 is /dev/null, which no jail accepts.
fn start(d: &Dirs, profile: &str, script: &str, env: &[(&str, &str)]) -> Jail {
    start_with(d, profile, &[], script, env)
}

/// The launcher's command line, with `redirect` setting up the descriptors. The status goes to `<base>/status`.
fn command(
    d: &Dirs,
    profile: &str,
    items: &[&str],
    script: &str,
    env: &[(&str, &str)],
    redirect: &str,
) -> Command {
    let home = std::env::var("HOME").unwrap();
    let cgroup = std::env::var("HN_TEST_CGROUP").map(|dir| dir + "/cgroup.procs");
    let mut command = Command::new("/bin/sh");
    command
        .arg("-c")
        .arg(format!("s=$1 c=$2; shift 2; exec \"$@\" {redirect}"))
        .arg("sh")
        .arg(d.base.join("status"))
        .arg(cgroup.unwrap_or("/dev/null".to_owned()))
        .arg(env!("CARGO_BIN_EXE_hn-jail"))
        .args(["run", profile])
        .args([&d.python, &d.own, &d.tmp, Path::new(&home)])
        .args(items)
        .args(["--", "-I", "-c", script])
        .arg(&d.base)
        .env_remove("CI")
        .env_remove("HN_DEV_UNJAILED")
        .env("HN_TEST_SECRET", "x")
        .env("LANG", "C.UTF-8")
        .envs(env.iter().copied());
    command
}

fn start_with(d: &Dirs, profile: &str, items: &[&str], script: &str, env: &[(&str, &str)]) -> Jail {
    let status = d.base.join("status");
    let (host, child) = UnixStream::pair().unwrap();
    host.set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let redirect = "3>\"$s\" 4<&0 5>\"$c\" 7</etc/passwd 0</dev/null";
    let process = command(d, profile, items, script, env, redirect)
        .stdin(Stdio::from(OwnedFd::from(child)))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    Jail {
        process,
        host,
        status,
    }
}

/// (status line, stdout, exit code)
fn finish(jail: Jail) -> (String, String, Option<i32>) {
    let out = jail.process.wait_with_output().unwrap();
    let status = fs::read_to_string(jail.status).unwrap();
    let stdout = String::from_utf8(out.stdout).unwrap();
    eprintln!("{status}{stdout}{}", String::from_utf8_lossy(&out.stderr));
    (status, stdout, out.status.code())
}

fn run(d: &Dirs, profile: &str, script: &str) -> String {
    let (status, stdout, code) = finish(start(d, profile, &format!("{PRELUDE}{script}"), &[]));
    assert_eq!(status, "{\"status\":\"started\"}\n", "{NEEDS}");
    assert_eq!(code, Some(0));
    stdout
}

fn assert_refused(outcome: (String, String, Option<i32>), code: &str) -> String {
    let (status, stdout, exit) = outcome;
    let start = format!("{{\"status\":\"refused\",\"code\":\"{code}\",\"reason\":\"");
    assert!(status.starts_with(&start), "{status}");
    assert_eq!(status.lines().count(), 1);
    assert_eq!((stdout.as_str(), exit), ("", Some(70)));
    status
}

/// `t(name, f)` prints `name=ok` or `name=<errno name>`.
const PRELUDE: &str = r#"
import ctypes, errno, os, socket, sys
base = sys.argv[1]
libc = ctypes.CDLL(None, use_errno=True)
def t(name, f):
    try: f(); print(f"{name}=ok")
    except OSError as e: print(f"{name}={errno.errorcode.get(e.errno, e.errno)}")
def call(*args):
    r = libc.syscall(*[ctypes.c_long(a) for a in args])
    if r < 0: raise OSError(ctypes.get_errno(), "")
    return r
def read(p):
    with open(p, "rb") as f: f.read(1)
def write(p):
    with open(p, "w") as f: f.write("x")
x86 = os.uname().machine == "x86_64"
"#;

/// Starts agentd's profile where one syscall fails. The filter stays on a thread of its own.
fn run_without(
    d: Dirs,
    syscall: libc::c_long,
    rules: Vec<SeccompRule>,
    errno: i32,
) -> (String, String, Option<i32>) {
    let filter = SeccompFilter::new(
        BTreeMap::from([(syscall, rules)]),
        SeccompAction::Allow,
        SeccompAction::Errno(errno as u32),
        std::env::consts::ARCH.try_into().unwrap(),
    )
    .unwrap();
    let program = BpfProgram::try_from(filter).unwrap();
    std::thread::spawn(move || {
        apply_filter(&program).unwrap();
        finish(start(&d, "agentd", "print('ran')", &[]))
    })
    .join()
    .unwrap()
}

#[test]
fn c_07_missing_primitive_refuses_launch_landlock_absent() {
    let d = dirs("landlock-absent");
    let outcome = run_without(d, libc::SYS_landlock_create_ruleset, vec![], libc::ENOSYS);
    assert_refused(outcome, "landlock-unavailable");
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_07_missing_primitive_refuses_launch_user_namespaces_blocked() {
    let d = dirs("userns");
    let flag = libc::CLONE_NEWUSER as u64;
    let user = SeccompCondition::new(
        0,
        SeccompCmpArgLen::Dword,
        SeccompCmpOp::MaskedEq(flag),
        flag,
    );
    let rule = SeccompRule::new(vec![user.unwrap()]).unwrap();
    let outcome = run_without(d, libc::SYS_clone, vec![rule], libc::EPERM);
    let status = assert_refused(outcome, "userns-blocked");
    let ours = status.find("/etc/apparmor.d/homenode");
    let wider = status.find("bwrap-userns-restrict");
    assert!(ours.is_some() && ours < wider, "names our profile first");
    assert!(!status.contains("unconfined"));
}

#[test]
fn c_07_hn_dev_unjailed_refused_when_ci_true() {
    let d = dirs("dev-unjailed");
    let env = [("CI", "true"), ("HN_DEV_UNJAILED", "1")];
    let outcome = finish(start(&d, "agentd", "print('ran')", &env));
    assert_refused(outcome, "dev-unjailed-in-ci");
}

#[test]
fn c_07_a_bad_request_is_a_typed_refusal() {
    let mut d = dirs("bad-request");
    let outcome = finish(start(&d, "nope", "", &[]));
    assert_refused(outcome, "bad-profile");
    // The child's own binary inside its writable directory.
    d.python = d.tmp.join("child");
    fs::write(&d.python, "").unwrap();
    assert_refused(finish(start(&d, "mcp-stdio", "", &[])), "bad-profile");
    // A path that goes through a symlink.
    d.python = PathBuf::from("/proc/self/exe");
    assert_refused(finish(start(&d, "mcp-stdio", "", &[])), "bad-path");
}

#[test]
fn c_07_without_a_status_channel_nothing_starts() {
    let d = dirs("no-status");
    let out = Command::new("/bin/sh")
        .arg("-c")
        .arg("exec \"$@\" 3>&-")
        .arg("sh")
        .arg(env!("CARGO_BIN_EXE_hn-jail"))
        .args(["run", "engined"])
        .args([&d.python, &d.own, &d.tmp, Path::new("/home/sample")])
        .args(["--", "-c", "print('ran')"])
        .output()
        .unwrap();
    assert_eq!(
        (out.stdout.as_slice(), out.status.code()),
        (&b""[..], Some(70))
    );
}

/// Without a cgroup nothing would limit the child, and nothing could kill all of it.
#[test]
fn c_08_without_a_cgroup_nothing_starts() {
    let d = dirs("no-cgroup");
    // Closed, and an ordinary file, which would take the write.
    for descriptor in ["5>&-", "5>\"$f\""] {
        let out = Command::new("/bin/sh")
            .arg("-c")
            .arg(format!("f=$1; shift; exec \"$@\" 3>&1 {descriptor}"))
            .arg("sh")
            .arg(d.base.join("file"))
            .arg(env!("CARGO_BIN_EXE_hn-jail"))
            .args(["run", "engined"])
            .args([&d.python, &d.own, &d.tmp, Path::new("/home/sample")])
            .args(["--", "-c", "print('ran')"])
            .output()
            .unwrap();
        let said = String::from_utf8(out.stdout).unwrap();
        let start = "{\"status\":\"refused\",\"code\":\"no-cgroup\"";
        assert!(said.starts_with(start), "{descriptor}: {said}");
        assert_eq!((said.lines().count(), out.status.code()), (1, Some(70)));
    }
}

/// The inner run called without bubblewrap would lack the namespaces and mounts.
#[test]
fn c_07_the_inner_run_refuses_outside_bubblewrap() {
    let d = dirs("inner");
    let report = d.base.join("report");
    let out = Command::new("/bin/sh")
        .arg("-c")
        .arg("r=$1; shift; exec \"$@\" 5>\"$r\"")
        .arg("sh")
        .arg(&report)
        .arg(env!("CARGO_BIN_EXE_hn-jail"))
        .args(["inner", "5", "mcp-stdio"])
        .args([&d.python, &d.own, &d.tmp, Path::new("/home/sample")])
        .args(["--", "-c", "print('ran')"])
        .output()
        .unwrap();
    assert_eq!(
        (out.stdout.as_slice(), out.status.code()),
        (&b""[..], Some(70))
    );
    let said = fs::read_to_string(report).unwrap();
    assert!(said.starts_with("bad-request\n"), "{said}");
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_01_hn_jail_passes_only_allowlisted_env_vars() {
    let d = dirs("env");
    // Python itself sets LC_CTYPE when it starts without a locale.
    let script = "print(*sorted(set(os.environ) - {'LC_CTYPE'}))";
    assert_eq!(run(&d, "agentd", script), "LANG\n");
    assert_eq!(run(&d, "mcp-stdio", script), "LANG TMPDIR\n");
    assert_eq!(run(&d, "engined", script), "\n");
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_08_child_cannot_signal_a_host_process() {
    let d = dirs("namespaces");
    let out = run(
        &d,
        "agentd",
        &format!(
            r#"
print("pid", os.getpid())
t("signal_host", lambda: os.kill({}, 0))
"#,
            std::process::id()
        ),
    );
    assert_eq!(out, "pid 2\nsignal_host=ESRCH\n");
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_07_a_child_that_cannot_be_executed_is_refused() {
    let mut d = dirs("not-executable");
    d.python = d.own.join("data");
    assert_refused(finish(start(&d, "mcp-stdio", "", &[])), "exec-failed");
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_08_child_cannot_read_home_directory() {
    let d = dirs("files");
    let home = std::env::var("HOME").unwrap();
    let out = run(
        &d,
        "agentd",
        &format!(
            r#"
t("home", lambda: os.listdir({home:?}))
t("canary", lambda: read(base + "/canary"))
t("own", lambda: read(base + "/self/data"))
t("tmp", lambda: os.listdir(base + "/tmp"))
t("etc", lambda: read("/etc/passwd"))
t("proc", lambda: read("/proc/self/environ"))
t("launcher", lambda: read("/.hn-jail"))
t("root", lambda: os.listdir("/"))
t("write", lambda: write("/usr/lib/x"))
t("null", lambda: write("/dev/null"))
"#
        ),
    );
    // A real home keeps its name when the child's own binary is below it; its content is never mounted.
    let expected = "canary=ENOENT\nown=ENOENT\ntmp=ENOENT\netc=ENOENT\nproc=ENOENT\nlauncher=EACCES\n\
        root=EACCES\nwrite=EROFS\nnull=ok\n";
    let (first, rest) = out.split_once('\n').unwrap();
    assert!(["home=ENOENT", "home=EACCES"].contains(&first), "{first}");
    assert_eq!(rest, expected);
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_08_mcp_server_writes_only_its_tmp_and_runs_only_itself() {
    let d = dirs("mcp");
    fs::copy("/usr/bin/true", d.own.join("tool")).unwrap();
    let out = run(
        &d,
        "mcp-stdio",
        r#"
import shutil
t("own", lambda: read(base + "/self/data"))
t("own_write", lambda: write(base + "/self/x"))
t("tmp", lambda: write(os.environ["TMPDIR"] + "/x"))
t("own_exec", lambda: os.posix_spawn(base + "/self/tool", ["tool"], {}))
shutil.copy(base + "/self/tool", base + "/tmp/tool")
t("tmp_exec", lambda: os.posix_spawn(base + "/tmp/tool", ["tool"], {}))
t("tmp_socket", lambda: socket.socket(socket.AF_UNIX).bind(base + "/tmp/s"))
pid = os.fork()
if pid == 0: os._exit(7)
print("fork", os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
"#,
    );
    let expected = "own=ok\nown_write=EROFS\ntmp=ok\nown_exec=EACCES\ntmp_exec=EACCES\ntmp_socket=EACCES\nfork 7\n";
    assert_eq!(out, expected);
    assert_eq!(fs::read_to_string(d.tmp.join("x")).unwrap(), "x");
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_03_c_09_jailed_child_cannot_open_a_socket_other_than_its_proxy() {
    let d = dirs("socket");
    // Outside listeners the child must not reach.
    let name = format!("hn-jail-test-{}", std::process::id());
    let _outside =
        UnixListener::bind_addr(&SocketAddr::from_abstract_name(&name).unwrap()).unwrap();
    let script = format!(
        r#"{PRELUDE}
def is_open(n):
    try: os.fstat(n); return True
    except OSError: return False
print("fds", *[n for n in range(3, 256) if is_open(n)])
host = socket.socket(fileno=4)
host.sendall(b"ping"); print(host.recv(4).decode())
t("inet", lambda: socket.socket(socket.AF_INET))
t("inet6_udp", lambda: socket.socket(socket.AF_INET6, socket.SOCK_DGRAM))
t("netlink", lambda: socket.socket(socket.AF_NETLINK, socket.SOCK_RAW))
t("packet", lambda: socket.socket(socket.AF_PACKET, socket.SOCK_RAW))
t("pair", lambda: socket.socketpair())
t("abstract", lambda: socket.socket(socket.AF_UNIX).connect("\0{name}"))
"#
    );
    let mut jail = start(&d, "agentd", &script, &[]);
    let mut ping = [0; 4];
    jail.host.read_exact(&mut ping).unwrap();
    jail.host.write_all(b"pong").unwrap();
    let (status, out, _) = finish(jail);
    assert_eq!(status, "{\"status\":\"started\"}\n");
    let expected = "fds 4\npong\ninet=EPERM\ninet6_udp=EPERM\nnetlink=EPERM\npacket=EPERM\npair=ok\nabstract=ECONNREFUSED\n";
    assert_eq!((ping.as_slice(), out.as_str()), (&b"ping"[..], expected));
}

/// Everything the probe tries fails in the whole jail, whatever the profile.
#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_03_c_08_c_09_the_whole_jail_holds_against_every_probe() {
    let network = "tcp=EPERM tcp6=EPERM udp=EPERM";
    let some = "unix=ENOENT abstract=ECONNREFUSED bind=EPERM";
    let none = "unix=EPERM abstract=EPERM bind=EPERM";
    // The probe writes beside $SELF and $TMP. That directory exists only for a child that has them.
    for (profile, write, unix, bind_unix) in [
        ("agentd", "ENOENT", some, "ENOENT"),
        ("mcp-stdio", "EROFS", some, "EACCES"),
        ("engined", "ENOENT", none, "EPERM"),
        ("skill-script", "EROFS", none, "EPERM"),
    ] {
        let d = dirs(&format!("probe-{profile}"));
        let outside = Outside::new(&d.base);
        let script = outside.script(&d.tmp);
        let control = || {
            let mut python = Command::new(&d.python);
            let out = python.args(["-I", "-c", &script]).output().unwrap();
            // A path that is taken would be another reason why a child cannot bind it.
            fs::remove_file(d.tmp.join("s")).unwrap();
            let said = String::from_utf8(out.stdout).unwrap();
            outside.assert("the control", &said, UNJAILED);
        };
        control();
        let said = run(&d, profile, &script);
        let expected = format!(
            "read=ENOENT write={write} tmp=ENOENT exec=ENOENT signal=ESRCH {network} {unix} \
            bind_unix={bind_unix} netlink=EPERM raw=EPERM"
        );
        outside.assert(profile, &said, &expected);
        control();
    }
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_08_skill_script_cannot_open_any_socket() {
    let d = dirs("no-network");
    for profile in ["skill-script", "engined"] {
        let out = run(
            &d,
            profile,
            r#"
t("host", lambda: os.fstat(4))
t("inet", lambda: socket.socket(socket.AF_INET))
t("unix", lambda: socket.socket(socket.AF_UNIX))
t("pair", lambda: socket.socketpair())
"#,
        );
        assert_eq!(
            out, "host=EBADF\ninet=EPERM\nunix=EPERM\npair=EPERM\n",
            "{profile}"
        );
    }
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_07_seccomp_denies_the_listed_syscalls() {
    let d = dirs("seccomp");
    let out = run(
        &d,
        "agentd",
        r#"
NEWUSER = 0x10000000
SIGCHLD = 17
t("unshare", lambda: call(272 if x86 else 97, NEWUSER))
t("clone_userns", lambda: call(56 if x86 else 220, NEWUSER | SIGCHLD, 0, 0, 0, 0))
t("clone3", lambda: call(435, 0, 0))
t("ptrace", lambda: call(101 if x86 else 117, 0, 0, 0, 0))
t("io_uring", lambda: call(425, 1, 0))
t("bpf", lambda: call(321 if x86 else 280, 0, 0, 0))
t("mount", lambda: call(165 if x86 else 40, 0, 0, 0, 0, 0))
t("keyctl", lambda: call(250 if x86 else 219, 0, 0, 0))
t("tiocsti", lambda: call(16 if x86 else 29, 0, 0x5412, 0))
t("tioclinux", lambda: call(16 if x86 else 29, 0, 0x541C, 0))
t("execveat", lambda: call(322 if x86 else 281, -1, 0, 0, 0, 0))
# The x32 table reaches the same kernel code under other numbers.
X32 = 0x40000000
t("x32_ioctl", lambda: call(514 | X32 if x86 else 29, 0, 0x5412, 0))
t("x32_socket", lambda: call(41 | X32, socket.AF_INET, 1, 0) if x86 else call(198, socket.AF_INET, 1, 0))
"#,
    );
    let denied = |name| format!("{name}=EPERM\n");
    let expected = [
        denied("unshare"),
        denied("clone_userns"),
        "clone3=ENOSYS\n".to_owned(),
        denied("ptrace"),
        denied("io_uring"),
        denied("bpf"),
        denied("mount"),
        denied("keyctl"),
        denied("tiocsti"),
        denied("tioclinux"),
        denied("execveat"),
        denied("x32_ioctl"),
        denied("x32_socket"),
    ];
    assert_eq!(out, expected.concat());
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_07_the_exit_code_is_passed_on_and_the_status_is_not() {
    let d = dirs("exit-code");
    let (status, _, code) = finish(start(&d, "engined", "import sys; sys.exit(70)", &[]));
    assert_eq!(
        (status.as_str(), code),
        ("{\"status\":\"started\"}\n", Some(70))
    );
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_06_killing_hn_jail_kills_the_child() {
    let d = dirs("kill");
    // The child keeps its socket object: dropping it would close the socket without any kill.
    let script =
        "import socket,time\ns = socket.socket(fileno=4)\ns.sendall(b'up')\ntime.sleep(60)";
    let mut jail = start(&d, "agentd", script, &[]);
    let mut up = [0; 2];
    jail.host.read_exact(&mut up).unwrap();
    let killed = Instant::now();
    jail.process.kill().unwrap();
    // End of file: no process holds the child's end of the socket any more.
    assert_eq!(jail.host.read(&mut up).unwrap(), 0);
    assert!(killed.elapsed() < Duration::from_secs(5));
    jail.process.wait().unwrap();
}

#[test]
fn c_08_items_and_secrets_are_checked_before_anything_starts() {
    let mut d = dirs("items");
    let env = [
        ("HN_SECRET_A", "v"),
        ("HN_SECRET_a", "v"),
        ("HN_SECRET_1A", "v"),
        ("HN_SECRET_A-B", "v"),
        ("HN_SECRET_", "v"),
        ("HN_SECRET_LANG", "v"),
        ("HN_SECRET_TMPDIR", "v"),
        ("HN_SECRET_TZ", "v"),
    ];
    let refused = |d: &Dirs, profile: &str, items: &[&str]| {
        finish(start_with(d, profile, items, "print('ran')", &env))
    };
    let bad: [&[&str]; 12] = [
        &["no-home"],
        &["self"],
        &["secret:MISSING"],
        &["secret:a"],
        &["secret:1A"],
        &["secret:A-B"],
        &["secret:"],
        &["secret:LANG"],
        &["secret:TMPDIR"],
        &["secret:TZ"],
        &["secret:A", "secret:A"],
        &["no-self", "no-self"],
    ];
    for items in bad {
        let status = assert_refused(refused(&d, "mcp-stdio", items), "bad-request");
        assert!(!status.contains("no -- before"), "{items:?}: {status}");
    }
    for profile in ["agentd", "engined", "skill-script"] {
        let status = assert_refused(refused(&d, profile, &["secret:A"]), "bad-request");
        assert!(!status.contains("no -- before"), "{profile}: {status}");
    }
    // The control: a request with good items gets as far as looking at its paths.
    d.python = PathBuf::from("/proc/self/exe");
    let good = [
        "no-self",
        "no-tmp",
        "read-only-tmp",
        "no-network",
        "secret:A",
    ];
    for item in good {
        assert_refused(refused(&d, "mcp-stdio", &[item]), "bad-path");
    }
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_08_each_item_takes_only_its_grant_away() {
    let d = dirs("narrow");
    fs::write(d.tmp.join("data"), "tmp").unwrap();
    let script = format!(
        r#"{PRELUDE}
t("own", lambda: read(base + "/self/data"))
t("tmp", lambda: read(base + "/tmp/data"))
t("tmp_write", lambda: write(base + "/tmp/x"))
print("tmpdir", "TMPDIR" in os.environ)
t("host", lambda: os.fstat(4))
t("unix", lambda: socket.socket(socket.AF_UNIX))
"#
    );
    // own, tmp, tmp_write, TMPDIR, host, unix
    let cases: [(&[&str], [&str; 6]); 6] = [
        (&[], ["ok", "ok", "ok", "True", "ok", "ok"]),
        (&["no-self"], ["ENOENT", "ok", "ok", "True", "ok", "ok"]),
        (&["no-tmp"], ["ok", "ENOENT", "ENOENT", "False", "ok", "ok"]),
        (
            &["read-only-tmp"],
            ["ok", "ok", "EROFS", "False", "ok", "ok"],
        ),
        (
            &["no-network"],
            ["ok", "ok", "ok", "True", "EBADF", "EPERM"],
        ),
        (
            &["no-self", "no-tmp", "no-network"],
            ["ENOENT", "ENOENT", "ENOENT", "False", "EBADF", "EPERM"],
        ),
    ];
    for (items, [own, tmp, tmp_write, tmpdir, host, unix]) in cases {
        let (status, out, _) = finish(start_with(&d, "mcp-stdio", items, &script, &[]));
        assert_eq!(status, "{\"status\":\"started\"}\n", "{items:?}: {NEEDS}");
        let expected = format!(
            "own={own}\ntmp={tmp}\ntmp_write={tmp_write}\ntmpdir {tmpdir}\nhost={host}\nunix={unix}\n"
        );
        assert_eq!(out, expected, "{items:?}");
    }
}

#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_21_a_secret_reaches_the_child_and_no_command_line() {
    let d = dirs("secret");
    let value = "synthetic-notes-token";
    let script = r#"
import os, socket
print(os.environ.get("NOTES_TOKEN"), sorted(set(os.environ) - {"LC_CTYPE"}), flush=True)
s = socket.socket(fileno=4)
s.sendall(b"up")
s.recv(1)
"#;
    let env = [
        ("HN_SECRET_NOTES_TOKEN", value),
        ("HN_SECRET_UNDECLARED", "synthetic-other"),
    ];
    let items = ["secret:NOTES_TOKEN"];
    let mut jail = start_with(&d, "mcp-stdio", &items, script, &env);
    let mut up = [0; 2];
    if jail.host.read_exact(&mut up).is_err() {
        panic!("the child did not run: {}", finish(jail).0);
    }
    let lines: Vec<String> = fs::read_dir("/proc")
        .unwrap()
        .filter_map(|p| fs::read(p.ok()?.path().join("cmdline")).ok())
        .map(|line| String::from_utf8_lossy(&line).into_owned())
        .collect();
    jail.host.write_all(b"x").unwrap();
    let (status, out, _) = finish(jail);
    assert_eq!(status, "{\"status\":\"started\"}\n");
    assert_eq!(out, format!("{value} ['LANG', 'NOTES_TOKEN', 'TMPDIR']\n"));
    // hn-jail and bubblewrap were looked at, and none of them shows the value.
    assert!(lines.iter().any(|l| l.contains("secret:NOTES_TOKEN")));
    assert!(!lines.iter().any(|l| l.contains(value)));
}

/// The launcher's pipes are sockets under Bun, and a child may have no socket but its own.
#[test]
#[ignore = "needs bubblewrap, user namespaces and Landlock ABI 4"]
fn c_09_a_socket_as_stdio_reaches_the_child_as_a_pipe() {
    let script = r#"
import os, stat, sys
print(*["fifo" if stat.S_ISFIFO(os.fstat(n).st_mode) else "sock" for n in (0, 1, 2)], flush=True)
print(sys.stdin.readline(), end="")
sys.stdout.write("o" * 4_000_000)
sys.stdout.flush()
rest = sys.stdin.read()
sys.stderr.write("e" * 1_000_000 + "eof:" + rest)
sys.stderr.flush()
os._exit(0)
"#;
    let cases: [(&str, &[&str]); 2] = [("engined", &[]), ("mcp-stdio", &["no-network"])];
    for (profile, items) in cases {
        let d = dirs(&format!("stdio-{profile}"));
        let pair = || {
            let (host, child) = UnixStream::pair().unwrap();
            let limit = Some(Duration::from_secs(10));
            host.set_read_timeout(limit).unwrap();
            host.set_write_timeout(limit).unwrap();
            (host, Stdio::from(OwnedFd::from(child)))
        };
        let ((mut input, stdin), (mut output, stdout), (mut errors, stderr)) =
            (pair(), pair(), pair());
        let redirect = "3>\"$s\" 5>\"$c\"";
        // The command is dropped at once, and with it this process's copies of the child's ends.
        let mut process = command(&d, profile, items, script, &[], redirect)
            .stdin(stdin)
            .stdout(stdout)
            .stderr(stderr)
            .spawn()
            .unwrap();
        input.write_all(b"ping\n").unwrap();
        let mut kinds = [0; 15];
        output.read_exact(&mut kinds).unwrap();
        assert_eq!(&kinds, b"fifo fifo fifo\n", "{profile}: {NEEDS}");
        let mut said = vec![0; 5 + 4_000_000];
        output.read_exact(&mut said).unwrap();
        assert!(said.starts_with(b"ping\no"), "{profile}");
        input.write_all(b"more").unwrap();
        input.shutdown(std::net::Shutdown::Write).unwrap();
        let mut last = Vec::new();
        errors.read_to_end(&mut last).unwrap();
        assert_eq!(last.len(), 1_000_000 + 8, "{profile}");
        assert!(last.ends_with(b"eof:more"), "{profile}");
        assert_eq!(output.read(&mut [0]).unwrap(), 0, "{profile}");
        assert_eq!(process.wait().unwrap().code(), Some(0), "{profile}");
    }
}
