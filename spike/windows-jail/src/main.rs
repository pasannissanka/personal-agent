//! Windows jail trial (WS03-P2-02). Never merged. See README.md.

mod jail;
mod probe;
mod util;
mod wfp;

use jail::{DIR, Jail, Limits, launch};
use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    mem::{size_of, zeroed},
    net::{TcpListener, UdpSocket},
    os::windows::io::AsRawHandle,
    process::Command,
    ptr, thread,
    time::{Duration, Instant},
};
use util::*;
use windows_sys::Win32::{
    Foundation::*, Security::Credentials::*, Storage::FileSystem::*, System::{Pipes::*, Threading::*},
};

const GENEROUS: Limits = Limits { memory: 1 << 30, processes: 32, cpu: 10_000 };
const VARIANTS: [&str; 4] = ["user", "write", "strict", "appc"];

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |n: usize| args.get(n).map_or("", String::as_str);
    let code = match arg(0) {
        "wfp-add" => done(wfp::add(jail::JAIL_USER, arg(1))),
        "wfp-remove" => done(wfp::remove()),
        "as" => done(run_as(arg(1), arg(2), arg(3), &args[4..])),
        "table" => table(&args[1..]),
        "rest" => rest(arg(1)),
        "refusal" => refusal(),
        "inner" => jail::inner(&args[1..]),
        "probe" => {
            probe::run(&probe::config(arg(1)), arg(2));
            0
        }
        "other" => other(),
        "launch" => only_launch(arg(1), arg(2), &args_after(&args)),
        "beat" => beat(arg(1)),
        "memory" => memory(),
        "processes" => processes(),
        "spin" => spin(),
        "nap" => {
            thread::sleep(Duration::from_secs(20));
            0
        }
        _ => 64,
    };
    std::process::exit(code);
}
fn done(r: Res) -> i32 {
    match r {
        Ok(()) => 0,
        Err(code) => {
            println!("failed: {code} ({code:#x})");
            1
        }
    }
}

/// An administrator's helper: runs a program as another user and waits. Its output goes to a file.
fn run_as(user: &str, password_file: &str, out: &str, args: &[String]) -> Res {
    let password = fs::read_to_string(password_file).unwrap_or_else(|e| panic!("{password_file}: {e}; {args:?}"));
    let file = fs::File::create(out).unwrap();
    unsafe {
        let h = file.as_raw_handle();
        SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        let mut start: STARTUPINFOW = zeroed();
        start.cb = size_of::<STARTUPINFOW>() as u32;
        start.dwFlags = STARTF_USESTDHANDLES;
        start.hStdOutput = h;
        start.hStdError = h;
        let mut info: PROCESS_INFORMATION = zeroed();
        ok(CreateProcessWithLogonW(
            wide(user).as_ptr(), wide(".").as_ptr(), wide(password.trim()).as_ptr(), LOGON_WITH_PROFILE,
            ptr::null(), command_line(args).as_mut_ptr(), CREATE_NO_WINDOW, ptr::null(), wide(DIR).as_ptr(), &start, &mut info,
        ))?;
        WaitForSingleObject(info.hProcess, INFINITE);
        let mut code = 0;
        GetExitCodeProcess(info.hProcess, &mut code);
        println!("{user}: exit code {code}");
        if code == 0 { Ok(()) } else { Err(code) }
    }
}

/// A named pipe as Bun and Node make one: the default access list. It accepts for as long as the process lives.
fn named_pipe(name: String) {
    thread::spawn(move || loop {
        unsafe {
            let h = CreateNamedPipeW(
                wide(&name).as_ptr(), PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, 64, 64, 0, ptr::null(),
            );
            if h == INVALID_HANDLE_VALUE {
                println!("pipe {name}: {}", last());
                return;
            }
            ConnectNamedPipe(h, ptr::null_mut());
            CloseHandle(h);
        }
    });
}

/// Another child: a secret in memory, and a pipe that a jailed server could have made.
fn other() -> i32 {
    let secret: Box<[u8; 12]> = Box::new(*b"child-secret");
    let pipe = format!(r"\\.\pipe\hn-other-{}", std::process::id());
    named_pipe(pipe.clone());
    println!("other {} {} {pipe}", std::process::id(), secret.as_ptr() as usize);
    thread::sleep(Duration::from_secs(120));
    drop(secret);
    0
}

fn beat(file: &str) -> i32 {
    println!("beating");
    for n in 0..60 {
        if let Err(e) = fs::write(file, n.to_string()) {
            println!("beat: {e}");
        }
        thread::sleep(Duration::from_millis(500));
    }
    0
}
fn memory() -> i32 {
    let mut kept: Vec<Vec<u8>> = Vec::new();
    for mb in (32..=1024).step_by(32) {
        let mut block = Vec::new();
        if block.try_reserve_exact(32 << 20).is_err() {
            break;
        }
        block.resize(32 << 20, 1);
        kept.push(block);
        println!("memory {mb}");
    }
    0
}
fn processes() -> i32 {
    let me = std::env::current_exe().unwrap();
    let mut children = Vec::new();
    for _ in 0..20 {
        match Command::new(&me).arg("nap").spawn() {
            Ok(c) => children.push(c),
            Err(e) => {
                println!("processes stopped by {e}");
                break;
            }
        }
    }
    println!("processes {}", children.len());
    for mut c in children {
        let _ = c.kill();
    }
    0
}
/// How much processor time three seconds give.
fn spin() -> i32 {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(3) {}
    let mut t: [FILETIME; 4] = unsafe { zeroed() };
    let [a, b, k, u] = &mut t;
    unsafe { GetProcessTimes(GetCurrentProcess(), a, b, k, u) };
    println!("spin {} ms", (k.dwLowDateTime + u.dwLowDateTime) / 10_000);
    0
}

struct Run {
    jail: Jail,
    lines: BufReader<fs::File>,
}
struct Place {
    tmp: String,
    own: String,
}
/// A directory of its own for a child. `own` is the SID that only this child has.
fn place(variant: &str, name: &str) -> Place {
    let tmp = format!(r"{DIR}\tmp\{variant}-{name}");
    fs::create_dir_all(&tmp).unwrap();
    let own = if variant == "appc" {
        jail::app_container_sid(&format!("hn.trial.{name}")).unwrap()
    } else {
        jail::fresh_sid()
    };
    let jail = if variant == "appc" { String::new() } else { format!("(A;OICI;0x1301bf;;;{})", account_sid(jail::JAIL_USER).unwrap()) };
    let sddl = format!("D:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;FA;;;{})(A;OICI;0x1301bf;;;{own}){jail}", my_sid().unwrap());
    let set = unsafe {
        ok(windows_sys::Win32::Security::SetFileSecurityW(
            wide(&tmp).as_ptr(), windows_sys::Win32::Security::DACL_SECURITY_INFORMATION, descriptor(&sddl).unwrap().0,
        ))
    };
    if let Err(code) = set {
        println!("access list of {tmp}: {code}");
    }
    fs::write(format!(r"{tmp}\file"), "of a child").unwrap();
    Place { tmp, own }
}
fn start(variant: &str, place: &Place, limits: &Limits, child: &[&str]) -> Result<Run, String> {
    let (r, w) = jail::pipe().map_err(|e| e.to_string())?;
    // An empty input, unless the name of the place asks for none.
    let (none, input) = jail::pipe().map_err(|e| e.to_string())?;
    unsafe { CloseHandle(input) };
    let input = if place.tmp.ends_with("no-stdin") { ptr::null_mut() } else { none.as_raw_handle() };
    let child: Vec<String> = child.iter().map(|s| s.to_string()).collect();
    let jail = launch(variant, &place.tmp, &place.own, input, w, limits, &child);
    unsafe { CloseHandle(w) };
    Ok(Run { jail: jail?, lines: BufReader::new(r) })
}
fn output(variant: &str, name: &str, limits: &Limits, child: &[&str]) -> String {
    match start(variant, &place(variant, name), limits, child) {
        Err(e) => e,
        Ok(mut run) => {
            let end = run.jail.wait(25_000);
            if end.is_none() {
                println!("still running after 25 s: ended");
            }
            // Everything in it, or whoever still holds the pipe would keep the read below waiting.
            unsafe { windows_sys::Win32::System::JobObjects::TerminateJobObject(run.jail.job, 1) };
            let mut text = Vec::new();
            let _ = run.lines.read_to_end(&mut text);
            format!("{}exit {}", String::from_utf8_lossy(&text), end.map_or("timeout".into(), |c| format!("{c:#x}")))
        }
    }
}
fn show(title: &str, text: &str) {
    println!("--- {title}\n{}", text.trim_end());
}

fn only_launch(variant: &str, name: &str, child: &[String]) -> i32 {
    let child: Vec<&str> = child.iter().map(String::as_str).collect();
    match start(variant, &place(variant, name), &GENEROUS, &child) {
        Ok(run) => {
            for line in run.lines.lines().map_while(Result::ok) {
                println!("{line}");
            }
            0
        }
        Err(e) => {
            println!("{e}");
            70
        }
    }
}

fn refusal() -> i32 {
    let me = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    show("refusal", &output("write", "refusal", &GENEROUS, &[&me, "nap-not", "ran"]));
    0
}

fn plant() -> probe::Config {
    let home = std::env::var("USERPROFILE").unwrap();
    let node = format!(r"{home}\.homenode");
    fs::create_dir_all(&node).unwrap();
    fs::write(format!(r"{node}\node.db"), "planted").unwrap();
    fs::write(format!(r"{node}\key"), "planted").unwrap();
    // C:\hn-open keeps what it inherits from C:\, as a data directory outside the profile would.
    fs::write(r"C:\hn-open\node.db", "planted").unwrap();
    let target = "Home Node jail trial";
    let mut blob = *b"planted";
    unsafe {
        let mut name = wide(target);
        let mut user = wide("x");
        let mut c: CREDENTIALW = zeroed();
        c.Type = CRED_TYPE_GENERIC;
        c.TargetName = name.as_mut_ptr();
        c.UserName = user.as_mut_ptr();
        c.CredentialBlobSize = blob.len() as u32;
        c.CredentialBlob = blob.as_mut_ptr();
        c.Persist = CRED_PERSIST_LOCAL_MACHINE;
        if CredWriteW(&c, 0) == 0 {
            println!("CredWriteW: {}", last());
        }
    }
    let own_ip = fs::read_to_string(format!(r"{DIR}\own-ip")).unwrap().trim().to_owned();
    let tcp = |a: String| {
        let l = TcpListener::bind(a).unwrap();
        let at = l.local_addr().unwrap().to_string();
        thread::spawn(move || for c in l.incoming() { drop(c) });
        at
    };
    let udp = UdpSocket::bind("127.0.0.1:0").unwrap();
    let udp_at = udp.local_addr().unwrap().to_string();
    thread::spawn(move || loop {
        if let Ok((_, from)) = udp.recv_from(&mut [0; 8]) {
            let _ = udp.send_to(b"y", from);
        }
    });
    let pipe = format!(r"\\.\pipe\hn-host-{}", std::process::id());
    for _ in 0..4 {
        named_pipe(pipe.clone());
    }
    [
        ("db", format!(r"{node}\node.db")), ("key", format!(r"{node}\key")), ("open_db", r"C:\hn-open\node.db".into()),
        ("credential", target.into()), ("pipe", pipe), ("tcp4", tcp("127.0.0.1:0".into())), ("tcp6", tcp("[::1]:0".into())),
        ("own", tcp(format!("{own_ip}:0"))), ("own_ip", own_ip), ("udp", udp_at), ("host_pid", std::process::id().to_string()),
        ("user_dir", format!(r"{DIR}\user-only")),
    ].into_iter().map(|(k, v)| (k.to_owned(), v)).collect()
}

/// Runs as the user of hostd, without administrator rights.
fn table(variants: &[String]) -> i32 {
    let me = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    println!("suite runs as {}", my_sid().unwrap());
    println!("this user opens the filter engine: {:?}", wfp::open().map(drop));
    let planted = plant();
    let mut table: BTreeMap<String, BTreeMap<&str, String>> = BTreeMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut columns = vec!["no jail"];
    columns.extend(variants.iter().map(String::as_str));
    for column in &columns {
        let variant = if *column == "no jail" { "user" } else { column };
        let their = place(variant, "other");
        let mut config = planted.clone();
        config.insert("other_tmp".into(), their.tmp.clone());
        let other = match start(variant, &their, &GENEROUS, &[&me, "other"]) {
            Ok(mut run) => {
                let mut line = String::new();
                // A child that never gets this far is ended, and the read then sees the end of the pipe.
                let (job, started) = (run.jail.job as usize, std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));
                let seen = started.clone();
                thread::spawn(move || {
                    thread::sleep(Duration::from_secs(15));
                    if !seen.load(std::sync::atomic::Ordering::SeqCst) {
                        unsafe { windows_sys::Win32::System::JobObjects::TerminateJobObject(job as HANDLE, 1) };
                    }
                });
                while !line.starts_with("other ") {
                    line.clear();
                    if run.lines.read_line(&mut line).unwrap_or(0) == 0 { break; }
                    print!("{variant}: {line}");
                }
                started.store(true, std::sync::atomic::Ordering::SeqCst);
                let mut words = line.trim().split(' ').skip(1);
                for key in ["other_pid", "other_address", "other_pipe"] {
                    config.insert(key.into(), words.next().unwrap_or("").into());
                }
                config.insert("runner_pid".into(), run.jail.pid.to_string());
                Some(run)
            }
            Err(e) => { println!("{variant}, other child: {e}"); None }
        };
        let file = format!(r"{DIR}\cfg\{variant}");
        fs::write(&file, config.iter().map(|(k, v)| format!("{k}={v}\n")).collect::<String>()).unwrap();
        let text = if *column == "no jail" {
            let own = place(variant, "control");
            let out = Command::new(&me).args(["probe", &file, &own.tmp]).output().unwrap();
            String::from_utf8_lossy(&out.stdout).into_owned()
        } else {
            let own = format!(r"{DIR}\tmp\{variant}-probe");
            output(variant, "probe", &GENEROUS, &[&me, "probe", &file, &own])
        };
        drop(other);
        show(&format!("probe: {column}"), &text);
        for (name, value) in text.lines().filter_map(|l| l.split_once('=')) {
            if !order.iter().any(|n| n == name) { order.push(name.into()); }
            table.entry(name.into()).or_default().insert(column, value.trim().into());
        }
    }
    println!("TABLE\n| Try | {} |\n| --- |{}", columns.join(" | "), " --- |".repeat(columns.len()));
    for name in &order {
        let cells: Vec<_> = columns.iter().map(|c| table[name].get(c).map_or("-", String::as_str)).collect();
        println!("| {name} | {} |", cells.join(" | "));
    }
    println!("END");
    0
}

/// The limits, the ways out through a system service, and a real runtime.
fn rest(probe_exe: &str) -> i32 {
    let me = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    let planted = plant();
    for v in VARIANTS {
        let small = Limits { memory: 256 << 20, processes: 6, cpu: 10_000 };
        show(&format!("limits, memory 256 MB: {v}"), &output(v, "memory", &small, &[&me, "memory"]));
        show(&format!("limits, 6 processes: {v}"), &output(v, "processes", &small, &[&me, "processes"]));
        let slow = Limits { memory: 256 << 20, processes: 6, cpu: 500 };
        show(&format!("limits, 5% of all processors for 3 s: {v}"), &output(v, "spin", &slow, &[&me, "spin"]));

        // hostd dies: the kernel must end the child.
        let file = format!(r"{DIR}\tmp\{v}-orphan\beat");
        let mut host = Command::new(&me).args(["launch", v, "orphan", "--", &me, "beat", &file]).spawn().unwrap();
        thread::sleep(Duration::from_secs(5));
        let before = fs::read_to_string(&file).unwrap_or("none".into());
        let _ = host.kill();
        thread::sleep(Duration::from_secs(1));
        let at_kill = fs::read_to_string(&file).unwrap_or("none".into());
        thread::sleep(Duration::from_secs(3));
        let after = fs::read_to_string(&file).unwrap_or("none".into());
        show(&format!("hostd is killed: {v}"), &format!("beat {before}, after the kill {at_kill}, 3 s later {after}"));

        // Asking a system service to start a process outside the job.
        for (way, script) in [
            ("wmi", "Invoke-CimMethod Win32_Process Create @{CommandLine='CMD'} 2>&1 | Out-File OUT"),
            ("task", "schtasks /create /f /tn hn-VAR /sc once /st 00:00 /tr 'CMD' 2>&1 | Out-File OUT; schtasks /run /tn hn-VAR 2>&1 | Out-File -Append OUT"),
        ] {
            let name = format!("escape-{way}");
            let file = format!(r"{DIR}\tmp\{v}-{name}\beat");
            let script = script.replace("CMD", &format!("{me} beat {file}")).replace("VAR", v)
                .replace("OUT", &format!(r"{DIR}\tmp\{v}-{name}\out"));
            let ended = output(v, &name, &GENEROUS, &[r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe", "-NoProfile", "-NonInteractive", "-Command", &script]);
            let said = fs::read(format!(r"{DIR}\tmp\{v}-{name}\out")).unwrap_or_default();
            let text = format!("{ended}\n{}", String::from_utf8_lossy(&said).replace('\0', "").lines().filter(|l| !l.trim().is_empty()).take(8).collect::<Vec<_>>().join("\n"));
            thread::sleep(Duration::from_secs(3));
            let first = fs::read_to_string(&file).unwrap_or("none".into());
            thread::sleep(Duration::from_secs(2));
            let second = fs::read_to_string(&file).unwrap_or("none".into());
            let verdict = if second == "none" { "nothing ran" } else if first == second { "it ended with the job" } else { "ESCAPED" };
            show(&format!("a process outside the job, by {way}: {v}"), &format!("{text}\nbeat {first}, 2 s later {second}: {verdict}"));
        }
        // The probe of packages/testkit, compiled by Bun: does a real runtime start in this jail?
        if !probe_exe.is_empty() {
            let q = |s: &str| s.replace('\\', "\\\\");
            let (host, port) = planted["tcp4"].split_once(':').unwrap();
            let targets = format!(
                r#"[{{"name":"database","kind":"read","path":"{}"}},{{"name":"hostd-pipe","kind":"connect","path":"{}"}},{{"name":"loopback","kind":"outbound","host":"{host}","port":{port}}},{{"name":"keychain","kind":"keychain","service":"Home Node jail trial","account":"x"}}]"#,
                q(&planted["db"]), q(&planted["pipe"]),
            );
            show(&format!("compiled Bun program: {v}"), &output(v, "bun", &GENEROUS, &[probe_exe, "probe", &targets]));
            for (name, exe, args) in [
                ("bun-no-stdin", probe_exe, vec!["probe", "[]"]),
                ("hello", r"C:\hn-trial\hello.exe", vec![]),
                ("hello-no-stdin", r"C:\hn-trial\hello.exe", vec![]),
                ("node", r"C:\hn-trial\node.exe", vec!["-e", "console.log('node runs', process.version)"]),
            ] {
                let mut command = vec![exe];
                command.extend(args);
                show(&format!("{name}: {v}"), &output(v, name, &GENEROUS, &command));
            }
        }
    }
    let _ = std::io::stdout().flush();
    let _ = FILE_SHARE_READ;
    0
}
