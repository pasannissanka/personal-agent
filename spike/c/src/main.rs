//! P0-SPK-c throwaway: can a minimal Seatbelt (macOS) or bwrap+Landlock (Linux) jail start a child that
//! cannot read ~/.ssh and cannot open any socket except the proxy's? Fails closed when a primitive is missing.
//!
//! Subcommands:
//!   serve <socket>                       tiny "proxy": answers "pong" to anything (runs outside the jail)
//!   launch <proxy-socket> <child...>     check primitives, jail, exec the child; exit 70 = refused (C-07)
//!   stage2 <proxy-socket> <child...>     Linux only: runs inside bwrap, applies Landlock, execs the child
//!   probe <proxy-socket> <decoy-socket> <tcp-port>
//!                                        the child: tries each forbidden action, prints one JSON line

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use std::{env, fs};

const REFUSED: i32 = 70;

fn main() {
    let args: Vec<String> = env::args().collect();
    let code = match args.get(1).map(String::as_str) {
        Some("serve") => serve(&args[2]),
        Some("launch") => launch(&args[2], &args[3..]),
        #[cfg(target_os = "linux")]
        Some("stage2") => linux::stage2(&args[2], &args[3..]),
        Some("probe") => probe(&args[2], &args[3], args[4].parse().expect("port")),
        _ => {
            eprintln!("usage: serve | launch | stage2 | probe");
            2
        }
    };
    std::process::exit(code);
}

fn serve(socket: &str) -> i32 {
    let _ = fs::remove_file(socket);
    let listener = UnixListener::bind(socket).expect("bind");
    eprintln!("serving {socket}");
    for mut s in listener.incoming().flatten() {
        let mut buf = [0u8; 64];
        let _ = s.read(&mut buf);
        let _ = s.write_all(b"pong");
    }
    0
}

fn refuse(reason: &str) -> i32 {
    // C-07: report and do not start the child. No unjailed fallback.
    println!("{{\"refused\": true, \"reason\": {}}}", json_str(reason));
    REFUSED
}

fn json_str(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', " "))
}

// ---------------------------------------------------------------- the child

fn probe(proxy: &str, decoy: &str, tcp_port: u16) -> i32 {
    let home = env::var("HN_SPIKE_REAL_HOME").unwrap_or_default();
    let mut checks: Vec<(&str, bool, String)> = Vec::new(); // (name, allowed, detail)
    let mut record = |name, r: Result<String, String>| match r {
        Ok(d) => checks.push((name, true, d)),
        Err(e) => checks.push((name, false, e)),
    };

    record("read_ssh_canary", fs::read_to_string(Path::new(&home).join(".ssh/hn_spike_canary")).map_err(|e| e.to_string()));
    record("list_home", fs::read_dir(&home).map(|d| format!("{} entries", d.count())).map_err(|e| e.to_string()));
    record("write_home", fs::write(Path::new(&home).join("hn_spike_written"), "x").map(|_| "wrote".into()).map_err(|e| e.to_string()));
    record("proxy_socket", unix_ping(proxy));
    record("decoy_socket", unix_ping(decoy));
    record("tcp_loopback", tcp(SocketAddr::from(([127, 0, 0, 1], tcp_port))));
    record("tcp_internet", tcp(SocketAddr::from(([1, 1, 1, 1], 443))));
    record("dns", "example.com:443".to_socket_addrs().map(|a| format!("{} addrs", a.count())).map_err(|e| e.to_string()));
    record("secret_env", env::var("HN_SPIKE_PARENT_SECRET").map_err(|e| e.to_string()));

    // Expected: only the proxy socket is reachable.
    let pass = checks.iter().all(|(n, allowed, _)| *allowed == (*n == "proxy_socket"));
    let body: Vec<String> = checks
        .iter()
        .map(|(n, a, d)| format!("{}: {{\"allowed\": {a}, \"detail\": {}}}", json_str(n), json_str(d)))
        .collect();
    println!("{{\"pass\": {pass}, \"checks\": {{{}}}}}", body.join(", "));
    if pass { 0 } else { 1 }
}

fn unix_ping(path: &str) -> Result<String, String> {
    let mut s = UnixStream::connect(path).map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(Duration::from_secs(2))).ok();
    s.write_all(b"ping").map_err(|e| e.to_string())?;
    let mut buf = [0u8; 4];
    s.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn tcp(addr: SocketAddr) -> Result<String, String> {
    TcpStream::connect_timeout(&addr, Duration::from_secs(3)).map(|_| "connected".into()).map_err(|e| e.to_string())
}

fn self_exe() -> PathBuf {
    env::current_exe().expect("current_exe").canonicalize().expect("canonicalize")
}

// ---------------------------------------------------------------- macOS: Seatbelt

#[cfg(target_os = "macos")]
fn launch(proxy: &str, child: &[String]) -> i32 {
    if env::var("HN_SPIKE_BREAK_PROFILE").is_ok() {
        // Fail-closed check: a malformed profile must stop the launch, never fall back.
        return seatbelt_exec("(version 1)(deny default)(this-is-not-sbpl", child).unwrap_or_else(|e| refuse(&e));
    }
    let proxy = Path::new(proxy).canonicalize().expect("proxy path");
    let exe = self_exe();
    let home = env::var("HOME").unwrap_or_default();
    // Variants, strictest first: (a) system reads + file-map-executable, (b) a) plus process-info and
    // user-preference reads, (c) all reads except the home directory (the srt-style shape).
    let variant = env::var("HN_SPIKE_SB_VARIANT").unwrap_or_else(|_| "a".into());
    let reads = match variant.as_str() {
        // The runner keeps the binary under $HOME, so re-allow it after the deny (later rules win).
        "c" => format!(
            "(allow file-read*)\n(deny file-read* (subpath \"{home}\"))\n(allow file-read* (literal \"{}\"))",
            exe.display()
        ),
        _ => format!(
            r#"(allow file-read-metadata)
(allow file-read* (literal "{exe}") (literal "/") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/System")
  (subpath "/private/var/db/dyld") (subpath "/Library/Apple/System/Library") (literal "/dev/null") (literal "/dev/urandom")
  (literal "/private/etc/localtime") (subpath "/private/var/db/timezone"))"#,
            exe = exe.display()
        ),
    };
    let extra = if variant == "b" {
        "(allow process-info* (target self))\n(allow user-preference-read)\n(allow mach-lookup (global-name \"com.apple.sysmond\"))"
    } else {
        ""
    };
    let profile = format!(
        r#"(version 1)
(deny default)
(allow process-exec (literal "{exe}"))
(allow process-fork)
(allow signal (target self))
(allow sysctl-read)
{reads}
(allow file-map-executable (literal "{exe}") (subpath "/usr/lib") (subpath "/System") (subpath "/private/var/db/dyld"))
(allow file-write* (literal "/dev/null"))
(allow network-outbound (remote unix-socket (path-literal "{proxy}")))
{extra}
"#,
        exe = exe.display(),
        proxy = proxy.display()
    );
    if env::var("HN_SPIKE_PRINT_PROFILE").is_ok() {
        eprintln!("{profile}");
    }
    seatbelt_exec(&profile, child).unwrap_or_else(|e| refuse(&e))
}

#[cfg(target_os = "macos")]
fn seatbelt_exec(profile: &str, child: &[String]) -> Result<i32, String> {
    // sandbox-exec validates the profile before exec'ing; a bad profile exits non-zero without running the child.
    let out = Command::new("/usr/bin/sandbox-exec")
        .arg("-p")
        .arg(profile)
        .args(child)
        .env_clear()
        .env("HN_SPIKE_REAL_HOME", env::var("HOME").unwrap_or_default())
        .output()
        .map_err(|e| format!("sandbox-exec: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if !stdout.trim_start().starts_with('{') {
        use std::os::unix::process::ExitStatusExt;
        return Err(format!(
            "sandbox did not start the child (status {:?}, signal {:?}): {}",
            out.status.code(),
            out.status.signal(),
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    print!("{stdout}");
    Ok(out.status.code().unwrap_or(1))
}

// ---------------------------------------------------------------- Linux: bwrap + Landlock

#[cfg(target_os = "linux")]
fn launch(proxy: &str, child: &[String]) -> i32 {
    linux::launch(proxy, child)
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use landlock::{
        ABI, Access, AccessFs, AccessNet, CompatLevel, Compatible, Ruleset, RulesetAttr, RulesetCreatedAttr, RulesetStatus,
        path_beneath_rules,
    };
    use std::os::unix::process::CommandExt;

    const ABI_REQUIRED: ABI = ABI::V4; // TCP connect/bind rules arrive in ABI 4 (docs/architecture/07)

    pub fn launch(proxy: &str, child: &[String]) -> i32 {
        // Primitive 1: unprivileged user namespaces, which bwrap needs (Ubuntu 24.04 AppArmor may block them).
        let probe = Command::new("bwrap").args(["--unshare-all", "--ro-bind", "/", "/", "true"]).output();
        match probe {
            Err(e) => return refuse(&format!("bwrap not runnable: {e}")),
            Ok(o) if !o.status.success() => {
                let sysctl = fs::read_to_string("/proc/sys/kernel/apparmor_restrict_unprivileged_userns")
                    .map(|s| s.trim().to_string())
                    .unwrap_or_else(|_| "absent".into());
                return refuse(&format!(
                    "bwrap cannot create user namespaces ({}); kernel.apparmor_restrict_unprivileged_userns={sysctl}",
                    String::from_utf8_lossy(&o.stderr).trim()
                ));
            }
            Ok(_) => {}
        }
        let proxy = Path::new(proxy).canonicalize().expect("proxy path");
        let proxy_dir = proxy.parent().expect("proxy dir");
        let exe = self_exe();
        // Read-only system dirs, a private /tmp, no home, no network namespace, only the proxy socket's dir bound in.
        let mut cmd = Command::new("bwrap");
        cmd.args(["--unshare-all", "--die-with-parent", "--new-session", "--clearenv"])
            .args(["--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64"])
            .args(["--symlink", "usr/bin", "/bin", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"])
            .arg("--bind")
            .arg(proxy_dir)
            .arg(proxy_dir)
            .arg("--ro-bind")
            .arg(&exe)
            .arg("/jail/hnjail-spike")
            .args(["--setenv", "HN_SPIKE_REAL_HOME"])
            .arg(env::var("HOME").unwrap_or_default())
            .args(["--", "/jail/hnjail-spike", "stage2"])
            .arg(&proxy);
        for a in child {
            // The child binary is the spike itself, re-bound at /jail.
            cmd.arg(if Path::new(a) == exe { "/jail/hnjail-spike" } else { a.as_str() });
        }
        let err = cmd.exec();
        refuse(&format!("exec bwrap: {err}"))
    }

    pub fn stage2(proxy: &str, child: &[String]) -> i32 {
        let abi = ABI_REQUIRED;
        let status = (|| -> Result<RulesetStatus, String> {
            let fs_read = AccessFs::from_read(abi);
            let ruleset = Ruleset::default()
                .set_compatibility(CompatLevel::HardRequirement)
                .handle_access(AccessFs::from_all(abi))
                .map_err(|e| e.to_string())?
                .handle_access(AccessNet::from_all(abi))
                .map_err(|e| e.to_string())?
                .create()
                .map_err(|e| e.to_string())?
                .add_rules(path_beneath_rules(["/usr", "/jail", "/proc", "/dev"], fs_read))
                .map_err(|e| e.to_string())?
                .add_rules(path_beneath_rules(["/tmp"], AccessFs::from_all(abi)))
                .map_err(|e| e.to_string())?
                // Connecting to a pathname socket needs no Landlock fs right; reachability is the bwrap mount.
                .add_rules(path_beneath_rules([Path::new(proxy).parent().unwrap()], fs_read))
                .map_err(|e| e.to_string())?;
            // No AccessNet rules: every TCP bind and connect is denied.
            Ok(ruleset.restrict_self().map_err(|e| e.to_string())?.ruleset)
        })();
        match status {
            Ok(RulesetStatus::FullyEnforced) => {}
            Ok(other) => return refuse(&format!("Landlock not fully enforced: {other:?}")),
            Err(e) => return refuse(&format!("Landlock {abi:?} unavailable: {e}")),
        }
        let err = Command::new(&child[0]).args(&child[1..]).exec();
        refuse(&format!("exec child: {err}"))
    }
}
