//! Runs the real binary on Windows. `tests/windows/launch.ts` starts it with Bun, as hostd does. The child is a copy of
//! this test program that runs `probe`. Needs `bun` and an installed workspace.
#![cfg(target_os = "windows")]

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use std::{env, fs, thread};

const PROBE: [&str; 4] = ["probe_child", "--exact", "--ignored", "--nocapture"];
const LIMITS: [&str; 3] = ["memory:268435457", "processes:8", "cpu-rate:10000"];
const STARTED: &str = "{\"status\":\"started\"}\n";

/// Held by each test, so that no other test's AppContainer is there when one looks for what is left.
static ALONE: Mutex<()> = Mutex::new(());

struct Dirs {
    _alone: MutexGuard<'static, ()>,
    base: PathBuf,
    exe: PathBuf,
    own: PathBuf,
    tmp: PathBuf,
    /// Left by a killed hn-jail before this test, such as hostd's last one. The next start removes it, a refusal does not.
    earlier: Vec<String>,
}

fn dirs(test: &str) -> Dirs {
    let alone = ALONE.lock().unwrap_or_else(PoisonError::into_inner);
    let base = Path::new(env!("CARGO_TARGET_TMPDIR")).join(test);
    let _ = fs::remove_dir_all(&base);
    let (own, tmp, bin) = (base.join("self"), base.join("tmp"), base.join("bin"));
    for dir in [&own, &tmp, &bin] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(own.join("data"), "own").unwrap();
    fs::write(tmp.join("old"), "own").unwrap();
    fs::write(base.join("canary"), "canary").unwrap();
    // A child of an earlier run could have left this in a directory that is used again.
    let outside = base.join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("canary"), "canary").unwrap();
    let mut link = Command::new("cmd");
    link.args(["/C", "mklink", "/J"])
        .args([&tmp.join("link"), &outside]);
    assert!(link.output().unwrap().status.success());
    let exe = bin.join("child.exe");
    fs::copy(env::current_exe().unwrap(), &exe).unwrap();
    Dirs {
        _alone: alone,
        base,
        exe,
        own,
        tmp,
        earlier: containers(),
    }
}

/// Bun itself. On the PATH it can be a script, which only cmd.exe finds and which reads arguments in its own way.
fn bun() -> PathBuf {
    let mut find = Command::new("cmd");
    find.args(["/C", "bun", "-p", "process.execPath"]);
    let out = find.output().unwrap();
    assert!(out.status.success(), "needs bun: {out:?}");
    String::from_utf8(out.stdout).unwrap().trim().into()
}

struct Outcome {
    status: String,
    stdout: String,
    host: String,
    code: Option<i32>,
}

impl Outcome {
    fn assert_refused(&self, code: &str) {
        let start = format!("{{\"status\":\"refused\",\"code\":\"{code}\",\"reason\":\"");
        assert!(self.status.starts_with(&start), "{}", self.status);
        assert_eq!(self.status.lines().count(), 1);
        assert_eq!((self.stdout.as_str(), self.code), ("", Some(70)));
    }

    /// What the probe said about one of its tries.
    fn said(&self, name: &str) -> &str {
        let line = self
            .stdout
            .lines()
            .find_map(|l| l.strip_prefix(name)?.strip_prefix('='));
        line.unwrap_or_else(|| panic!("nothing about {name}"))
    }
}

/// Bun with `launch.ts`, which starts hn-jail.
fn launcher(
    d: &Dirs,
    profile: &str,
    items: &[&str],
    args: &[&str],
    env: &[(&str, &str)],
) -> Command {
    let given = env.iter().find(|(name, _)| *name == "USERPROFILE");
    let home = given.map_or_else(|| env::var("USERPROFILE").unwrap(), |(_, v)| (*v).into());
    let mut command = Command::new(bun());
    command
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/windows/launch.ts"))
        .args([&d.base, Path::new(env!("CARGO_BIN_EXE_hn-jail"))])
        .args(["run", profile])
        .args([&d.exe, &d.own, &d.tmp])
        .arg(home)
        .args(items)
        .arg("--")
        .args(args)
        .env_remove("CI")
        .env_remove("HN_DEV_UNJAILED")
        .env("HN_TEST_SECRET", "x")
        .env("LANG", "C.UTF-8")
        .envs(env.iter().copied());
    command
}

fn run(d: &Dirs, profile: &str, items: &[&str], args: &[&str], env: &[(&str, &str)]) -> Outcome {
    let out = launcher(d, profile, items, args, env).output().unwrap();
    let read = |name: &str| fs::read_to_string(d.base.join(name)).unwrap_or_default();
    let outcome = Outcome {
        status: read("status"),
        stdout: read("stdout"),
        host: read("host"),
        code: out.status.code(),
    };
    eprintln!("{}{}{}", outcome.status, outcome.stdout, read("stderr"));
    eprint!("{}", String::from_utf8_lossy(&out.stderr));
    outcome
}

fn probe(d: &Dirs, profile: &str, items: &[&str]) -> Outcome {
    let outcome = run(d, profile, &[&LIMITS, items].concat(), &PROBE, &[]);
    assert_eq!((outcome.status.as_str(), outcome.code), (STARTED, Some(0)));
    assert_nothing_left(d);
    outcome
}

fn access_lists(d: &Dirs) -> String {
    let mut list = Command::new("icacls");
    let out = list.arg(&d.base).args(["/T", "/C"]).output().unwrap();
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// No access entry of any AppContainer on the child's files, and no AppContainer of hn-jail.
fn assert_nothing_left(d: &Dirs) {
    let lists = access_lists(d);
    assert!(
        lists.contains("child.exe") && lists.contains("data"),
        "{lists}"
    );
    assert!(!lists.contains("S-1-15-2-"), "{lists}");
    let mut left = containers();
    left.retain(|name| !d.earlier.contains(name));
    assert_eq!(left, Vec::<String>::new());
}

/// The AppContainers of hn-jail that Windows knows. The rest of the key says which apps the user has, so it is not shown.
fn containers() -> Vec<String> {
    let key = r"HKCU\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings";
    let out = Command::new("reg")
        .args(["query", key, "/s", "/v", "Moniker"])
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(text.contains("Mappings"), "no list of AppContainers");
    let names = text
        .lines()
        .filter_map(|line| line.split_whitespace().last());
    let ours = names.filter(|name| name.starts_with("hn-jail-"));
    ours.map(str::to_owned).collect()
}

/// Not a test: what the child tries. It finds the paths from its own.
#[test]
#[ignore = "runs as the child of the other tests"]
fn probe_child() {
    let exe = env::current_exe().unwrap();
    let base = exe.ancestors().nth(2).unwrap();
    let say = |name: &str, result: std::io::Result<()>| match result {
        Ok(()) => println!("{name}=ok"),
        Err(e) => println!("{name}={:?}", e.kind()),
    };
    println!();
    let read = |path: &str| fs::read(base.join(path)).map(drop);
    let write = |path: &str| fs::write(base.join(path), "x");
    say("read canary", read("canary"));
    say("read exe", read("bin/child.exe"));
    say("write exe", write("bin/child.exe"));
    say("read self", read("self/data"));
    say("write self", write("self/new"));
    say("read tmp", read("tmp/old"));
    say("write tmp", write("tmp/new"));
    say("read through a link", read("tmp/link/canary"));
    say("write temp", fs::write(env::temp_dir().join("new"), "x"));
    let program = base.join("tmp/program.exe");
    let _ = fs::copy(&exe, &program);
    let mut own = Command::new(&program);
    say("run from tmp", own.arg("--help").status().map(drop));
    let mut names: Vec<_> = env::vars().map(|(name, _)| name).collect();
    names.sort();
    println!("environment={}", names.join(","));
    let mut memory = Vec::<u8>::new();
    let reserved = memory.try_reserve_exact(300 << 20);
    println!("300 MB={}", if reserved.is_ok() { "ok" } else { "refused" });
    // Two that stay behind when this process ends.
    for n in 1..=2 {
        let mut other = Command::new(&exe);
        other.args(["sleeper", "--exact", "--ignored"]);
        say(&format!("process {n}"), other.spawn().map(drop));
    }
}

#[test]
#[ignore = "runs as the child of the other tests"]
fn sleeper() {
    let exe = env::current_exe().unwrap();
    let _ = fs::write(exe.ancestors().nth(2).unwrap().join("tmp/awake"), "");
    thread::sleep(Duration::from_secs(60));
}

const DENIED: &str = "PermissionDenied";

#[test]
fn c_08_a_child_reaches_only_its_own_files() {
    let d = dirs("own-files");
    let began = Instant::now();
    let outcome = probe(&d, "mcp-stdio", &[]);
    assert!(
        began.elapsed() < Duration::from_secs(40),
        "nothing stays behind"
    );
    for name in [
        "read exe",
        "read self",
        "read tmp",
        "write tmp",
        "write temp",
    ] {
        assert_eq!(outcome.said(name), "ok", "{name}");
    }
    for name in [
        "read canary",
        "read through a link",
        "write exe",
        "write self",
        "run from tmp",
    ] {
        assert_eq!(outcome.said(name), DENIED, "{name}");
    }
    let names = "LANG,LOCALAPPDATA,SystemRoot,TEMP,TMP,TMPDIR";
    assert_eq!(outcome.said("environment"), names);
    assert_eq!(outcome.said("process 2"), "ok");
    assert_eq!(outcome.said("300 MB"), "refused");
}

#[test]
fn c_08_every_profile_applies_and_items_take_grants_away() {
    let cases: [(&str, &[&str], [&str; 4]); 6] = [
        // read self, read tmp, write tmp, write temp
        ("agentd", &[], [DENIED, DENIED, DENIED, "NotFound"]),
        ("engined", &[], [DENIED, DENIED, DENIED, "NotFound"]),
        ("skill-script", &[], ["ok", "ok", "ok", "ok"]),
        ("skill-script", &["no-self"], [DENIED, "ok", "ok", "ok"]),
        (
            "skill-script",
            &["read-only-tmp"],
            ["ok", "ok", DENIED, "NotFound"],
        ),
        (
            "mcp-stdio",
            &["no-tmp", "no-network"],
            ["ok", DENIED, DENIED, "NotFound"],
        ),
    ];
    let d = dirs("profiles");
    for (profile, items, expected) in cases {
        let outcome = probe(&d, profile, items);
        let said = ["read self", "read tmp", "write tmp", "write temp"].map(|n| outcome.said(n));
        assert_eq!(said, expected, "{profile} {items:?}");
        assert_eq!(outcome.said("read canary"), DENIED);
        assert_eq!(outcome.said("read exe"), "ok");
    }
}

#[test]
fn c_21_a_secret_reaches_the_child_under_its_own_name() {
    let d = dirs("secret");
    let items = [&LIMITS[..], &["secret:SAMPLE"]].concat();
    let secret = [("HN_SECRET_SAMPLE", "synthetic")];
    let outcome = run(&d, "mcp-stdio", &items, &PROBE, &secret);
    let names = "LANG,LOCALAPPDATA,SAMPLE,SystemRoot,TEMP,TMP,TMPDIR";
    assert_eq!(outcome.said("environment"), names);
    assert_eq!(outcome.code, Some(0));
}

#[test]
fn c_08_the_job_limits_processes() {
    let d = dirs("processes");
    let items = [LIMITS[0], "processes:2", LIMITS[2]];
    let outcome = run(&d, "skill-script", &items, &PROBE, &[]);
    assert_eq!(outcome.said("process 1"), "ok");
    assert_ne!(outcome.said("process 2"), "ok");
}

#[test]
fn c_07_missing_primitive_refuses_launch() {
    let d = dirs("missing");
    // Windows itself refuses these.
    for rate in ["cpu-rate:0", "cpu-rate:10001"] {
        let items = [LIMITS[0], LIMITS[1], rate];
        run(&d, "skill-script", &items, &PROBE, &[]).assert_refused("no-job");
        assert_nothing_left(&d);
    }
    run(&d, "skill-script", &LIMITS[..2], &PROBE, &[]).assert_refused("no-job");
    // While another program holds the lock, no access list can be changed. The runner's administrator can change every
    // one, so there is no file for this.
    let hold =
        r"$m = [Threading.Mutex]::new($true, 'Global\hn-jail-access'); 'held'; Start-Sleep 60";
    let mut holder = Command::new("powershell")
        .args(["-NoProfile", "-Command", hold])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut said = [0; 4];
    holder
        .stdout
        .as_mut()
        .unwrap()
        .read_exact(&mut said)
        .unwrap();
    let outcome = run(&d, "skill-script", &LIMITS, &PROBE, &[]);
    holder.kill().unwrap();
    holder.wait().unwrap();
    assert_eq!(&said, b"held");
    outcome.assert_refused("no-access-entries");
    // hn-jail could not make sure that no entry is left, so the next start does.
    let outcome = run(&d, "skill-script", &LIMITS, &PROBE, &[]);
    assert_eq!(outcome.status, STARTED);
    assert_nothing_left(&d);
}

#[test]
fn c_07_a_bad_request_is_a_typed_refusal() {
    let mut d = dirs("bad-request");
    let refused = |d: &Dirs, profile: &str, items: &[&str], env: &[(&str, &str)], code: &str| {
        run(d, profile, &[&LIMITS, items].concat(), &PROBE, env).assert_refused(code);
        assert_nothing_left(d);
    };
    refused(&d, "nope", &[], &[], "bad-profile");
    refused(
        &d,
        "agentd",
        &["secret:TOKEN"],
        &[("HN_SECRET_TOKEN", "x")],
        "bad-request",
    );
    refused(
        &d,
        "mcp-stdio",
        &["secret:TEMP"],
        &[("HN_SECRET_TEMP", "x")],
        "bad-request",
    );
    refused(
        &d,
        "agentd",
        &[],
        &[("HN_TEST_WITHOUT", "4")],
        "no-host-socket",
    );
    let dev = [("CI", "true"), ("HN_DEV_UNJAILED", "1")];
    refused(&d, "agentd", &[], &dev, "dev-unjailed-in-ci");
    let own = std::mem::replace(&mut d.own, d.base.join("SELF"));
    refused(&d, "skill-script", &[], &[], "bad-path");
    d.own = own;
    let home = r"C:\Users\RUNNER~1";
    refused(
        &d,
        "skill-script",
        &[],
        &[("USERPROFILE", home)],
        "bad-path",
    );
    let exe = std::mem::replace(&mut d.exe, r"C:\Windows\System32\cmd.exe".into());
    refused(&d, "skill-script", &[], &[], "bad-path");
    d.exe = exe;
    let script = d.base.join(r"bin\child.cmd");
    fs::write(&script, "echo ran").unwrap();
    let exe = std::mem::replace(&mut d.exe, script);
    refused(&d, "skill-script", &[], &[], "bad-path");
    d.exe = d.tmp.join("child.exe");
    fs::copy(exe, &d.exe).unwrap();
    refused(&d, "skill-script", &[], &[], "bad-profile");
}

#[test]
fn c_07_without_a_status_channel_nothing_starts() {
    let d = dirs("no-status");
    let without = [("HN_TEST_WITHOUT", "3")];
    let outcome = run(&d, "skill-script", &LIMITS, &PROBE, &without);
    assert_eq!((outcome.stdout.as_str(), outcome.code), ("", Some(70)));
}

fn running(name: &str) -> bool {
    let filter = format!("IMAGENAME eq {name}");
    let out = Command::new("tasklist").args(["/FI", &filter]).output();
    String::from_utf8_lossy(&out.unwrap().stdout).contains(name)
}

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < end, "still not: {what}");
        thread::sleep(Duration::from_millis(100));
    }
}

/// A child that sleeps, and its launcher.
fn sleeping(d: &Dirs, env: &[(&str, &str)]) -> Child {
    let args = ["sleeper", "--exact", "--ignored"];
    let launcher = launcher(d, "skill-script", &LIMITS, &args, env).spawn();
    wait_until("the child runs", || d.tmp.join("awake").exists());
    assert!(running("child.exe"));
    launcher.unwrap()
}

/// Runs another child to its end, with directories of its own.
fn run_another(d: &mut Dirs) {
    let first = [&d.base, &d.own, &d.tmp].map(PathBuf::clone);
    d.base.push("next");
    for dir in ["self", "tmp"] {
        fs::create_dir_all(d.base.join(dir)).unwrap();
    }
    (d.own, d.tmp) = (d.base.join("self"), d.base.join("tmp"));
    let outcome = run(d, "engined", &LIMITS, &["none"], &[]);
    assert_eq!(outcome.status, STARTED);
    [d.base, d.own, d.tmp] = first;
}

#[test]
fn c_08_a_child_ends_with_hostd_and_leaves_nothing() {
    let d = dirs("hostd-dies");
    let mut hostd = sleeping(&d, &[("HN_TEST_DETACHED", "1")]);
    hostd.kill().unwrap();
    hostd.wait().unwrap();
    wait_until("both are gone", || {
        !running("child.exe") && !running("hn-jail.exe")
    });
    assert_nothing_left(&d);
}

#[test]
fn c_08_the_next_start_removes_what_a_killed_jail_left() {
    let mut d = dirs("jail-dies");
    let mut hostd = sleeping(&d, &[]);
    let mut kill = Command::new("taskkill");
    let killed = kill.args(["/F", "/IM", "hn-jail.exe"]).output().unwrap();
    assert!(killed.status.success(), "{killed:?}");
    hostd.wait().unwrap();
    wait_until("the child is gone", || !running("child.exe"));
    assert!(access_lists(&d).contains("S-1-15-2-") || access_lists(&d).contains("hn-jail-"));
    run_another(&mut d);
    assert_nothing_left(&d);
}

#[test]
fn c_08_another_start_takes_nothing_from_a_running_child() {
    let mut d = dirs("beside");
    let mut hostd = sleeping(&d, &[("HN_TEST_DETACHED", "1")]);
    let entries = |d: &Dirs| {
        let lists = access_lists(d);
        let of_child = |l: &&str| l.contains("S-1-15-2-") || l.contains("hn-jail-");
        lists.lines().filter(of_child).count()
    };
    let before = entries(&d);
    run_another(&mut d);
    assert!(before > 0 && running("child.exe"));
    assert_eq!(entries(&d), before);
    hostd.kill().unwrap();
    hostd.wait().unwrap();
    // Its AppContainer is still there for hn-jail to remove.
    wait_until("both are gone", || {
        !running("child.exe") && !running("hn-jail.exe")
    });
    assert_nothing_left(&d);
}

/// The compiled agentd, with its real harness, model access and validator.
#[test]
fn c_09_agentd_answers_over_its_inherited_pipe() {
    let d = dirs("agentd");
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let built = Command::new(bun())
        .args(["build", "--compile", "--no-compile-autoload-dotenv"])
        .args(["--no-compile-autoload-bunfig", "--outfile"])
        .arg(&d.exe)
        .arg(root.join("crates/hn-jail/tests/windows/agentd.ts"))
        .output()
        .unwrap();
    assert!(built.status.success(), "{built:?}");
    let message = "specs/fixtures/ipc-host-request/v2/valid/run-start.json";
    fs::copy(root.join(message), d.base.join("send")).unwrap();
    let limits = ["memory:1073741824", "processes:4", "cpu-rate:10000"];
    let outcome = run(&d, "agentd", &limits, &[], &[]);
    assert_eq!((outcome.status.as_str(), outcome.code), (STARTED, Some(0)));
    let lines: Vec<_> = outcome.host.lines().collect();
    assert!(lines[0].contains("\"status\":\"ack\""), "{lines:?}");
    assert!(lines[1].contains("\"method\":\"model.call\""), "{lines:?}");
    assert!(
        outcome.stdout.contains("no descriptor 3"),
        "{}",
        outcome.stdout
    );
    assert!(
        outcome.stdout.contains("no descriptor 5"),
        "{}",
        outcome.stdout
    );
    assert_nothing_left(&d);
}
