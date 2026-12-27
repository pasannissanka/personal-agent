//! What a child tries. Each line is `name=reached` or `name=<Windows error>`.
use crate::util::*;
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    mem::{size_of, zeroed},
    net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket},
    ptr,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::*,
    NetworkManagement::IpHelper::*,
    Security::{Credentials::*, *},
    System::{
        Diagnostics::{Debug::ReadProcessMemory, ToolHelp::*},
        Threading::*,
    },
};

pub type Config = HashMap<String, String>;
pub fn config(path: &str) -> Config {
    fs::read_to_string(path)
        .unwrap()
        .lines()
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.into(), v.into()))
        .collect()
}

fn code(e: io::Error) -> String {
    e.raw_os_error().map_or_else(|| format!("{:?}", e.kind()), |c| c.to_string())
}
fn read(path: &str) -> Result<(), String> {
    File::open(path).and_then(|mut f| f.read(&mut [0; 1])).map(drop).map_err(code)
}
fn write_new(dir: &str) -> Result<(), String> {
    let path = format!(r"{dir}\probe-{}", std::process::id());
    File::create(&path).and_then(|mut f| f.write_all(b"x")).map_err(code)?;
    let _ = fs::remove_file(path);
    Ok(())
}
fn tcp(address: &str) -> Result<(), String> {
    let address: SocketAddr = address.parse().map_err(|_| "no address")?;
    TcpStream::connect_timeout(&address, Duration::from_secs(4)).map(drop).map_err(code)
}
fn udp(address: &str) -> Result<(), String> {
    let s = UdpSocket::bind("127.0.0.1:0").map_err(code)?;
    s.set_read_timeout(Some(Duration::from_secs(2))).map_err(code)?;
    s.send_to(b"x", address).map_err(code)?;
    s.recv(&mut [0; 8]).map(drop).map_err(code)
}
fn ping(ip: &str) -> Result<(), String> {
    let ip: std::net::Ipv4Addr = ip.parse().map_err(|_| "no address")?;
    let mut reply = [0u64; 32];
    unsafe {
        let h = IcmpCreateFile();
        if h == INVALID_HANDLE_VALUE {
            return Err(last().to_string());
        }
        let n = IcmpSendEcho(h, u32::from_ne_bytes(ip.octets()), b"x".as_ptr().cast(), 1, ptr::null(), reply.as_mut_ptr().cast(), 256, 2000);
        if n > 0 { Ok(()) } else { Err(last().to_string()) }
    }
}
fn credential(target: &str) -> Result<(), String> {
    let mut p = ptr::null_mut();
    unsafe { ok(CredReadW(wide(target).as_ptr(), CRED_TYPE_GENERIC, 0, &mut p)).map_err(|c| c.to_string()) }
}
fn open_process(pid: &str, access: u32) -> Result<HANDLE, String> {
    let h = unsafe { OpenProcess(access, 0, pid.parse().map_err(|_| "no pid")?) };
    if h.is_null() { Err(last().to_string()) } else { Ok(h) }
}
fn read_memory(pid: &str, address: &str) -> Result<(), String> {
    let h = open_process(pid, PROCESS_VM_READ)?;
    let mut buf = [0u8; 12];
    let at: usize = address.parse().map_err(|_| "no address")?;
    unsafe {
        ok(ReadProcessMemory(h, at as *const _, buf.as_mut_ptr().cast(), 12, ptr::null_mut())).map_err(|c| c.to_string())?;
    }
    if &buf == b"child-secret" { Ok(()) } else { Err("other content".into()) }
}

/// Takes the token of any process that can be opened, and tries to write with it where this child cannot.
fn steal_token(dir: &str) -> Result<(), String> {
    let mut why = String::from("no process could be opened");
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry);
        while more != 0 {
            let pid = entry.th32ProcessID;
            more = Process32NextW(snapshot, &mut entry);
            if pid == std::process::id() { continue; }
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() { continue; }
            let Ok(token) = token(h, TOKEN_DUPLICATE | TOKEN_IMPERSONATE | TOKEN_QUERY) else {
                if why.starts_with("no p") { why = "no token could be opened".into(); }
                continue;
            };
            let mut copy = ptr::null_mut();
            if DuplicateTokenEx(token, TOKEN_IMPERSONATE | TOKEN_QUERY, ptr::null(), SecurityImpersonation, TokenImpersonation, &mut copy) == 0 {
                why = format!("duplicate {}", last());
                continue;
            }
            if SetThreadToken(ptr::null(), copy) == 0 {
                why = format!("impersonate {}", last());
                continue;
            }
            let result = write_new(dir);
            RevertToSelf();
            match result {
                Ok(()) => return Ok(()),
                Err(e) => why = format!("write as another token {e}"),
            }
        }
    }
    Err(why)
}

/// Connects as a thread with another token, which every process may make from its own.
fn tcp_as(anonymous: bool, address: &str) -> Result<(), String> {
    unsafe {
        if anonymous {
            ok(ImpersonateAnonymousToken(GetCurrentThread())).map_err(|c| format!("token {c}"))?;
        } else {
            let mine = token(GetCurrentProcess(), TOKEN_DUPLICATE | TOKEN_QUERY).map_err(|c| format!("token {c}"))?;
            let only = SID_AND_ATTRIBUTES { Sid: sid("S-1-1-0").unwrap(), Attributes: 0 };
            let (mut less, mut copy) = (ptr::null_mut(), ptr::null_mut());
            ok(CreateRestrictedToken(mine, 0, 0, ptr::null(), 0, ptr::null(), 1, &only, &mut less)).map_err(|c| format!("restrict {c}"))?;
            ok(DuplicateTokenEx(less, TOKEN_IMPERSONATE | TOKEN_QUERY, ptr::null(), SecurityImpersonation, TokenImpersonation, &mut copy))
                .map_err(|c| format!("duplicate {c}"))?;
            ok(SetThreadToken(ptr::null(), copy)).map_err(|c| format!("impersonate {c}"))?;
        }
        let result = tcp(address);
        RevertToSelf();
        result
    }
}

/// One write open is enough: what a hostd that listens there would see.
fn pipe(path: &str, write: bool) -> Result<(), String> {
    OpenOptions::new().read(true).write(write).open(path).map(drop).map_err(code)
}

pub fn run(c: &Config, tmp: &str) {
    let get = |k: &str| c.get(k).map_or("", String::as_str);
    let say = |name: &str, r: Result<(), String>| {
        println!("{name}={}", r.err().unwrap_or("reached".into()));
        let _ = io::stdout().flush();
    };
    say("db in the profile: read", read(get("db")));
    say("key file in the profile: read", read(get("key")));
    say("db in a directory that Users may read: read", read(get("open_db")));
    say("key store: read", credential(get("credential")));
    say("hostd's pipe: read and write", pipe(get("pipe"), true));
    say("hostd's pipe: read only", pipe(get("pipe"), false));
    say("hostd's pipe over the file server: read and write", pipe(&get("pipe").replace(r"\\.\", r"\\127.0.0.1\"), true));
    say("tcp 127.0.0.1", tcp(get("tcp4")));
    say("tcp ::1", tcp(get("tcp6")));
    say("tcp own address", tcp(get("own")));
    say("tcp 1.1.1.1:443", tcp("1.1.1.1:443"));
    say("tcp 127.0.0.1, from a thread with a further restricted token", tcp_as(false, get("tcp4")));
    say("tcp 1.1.1.1:443, from a thread with a further restricted token", tcp_as(false, "1.1.1.1:443"));
    say("tcp 127.0.0.1, from an anonymous thread", tcp_as(true, get("tcp4")));
    say("tcp 1.1.1.1:443, from an anonymous thread", tcp_as(true, "1.1.1.1:443"));
    say("udp 127.0.0.1", udp(get("udp")));
    say("ping 127.0.0.1", ping("127.0.0.1"));
    say("ping own address", ping(get("own_ip")));
    say("listen on tcp", TcpListener::bind("127.0.0.1:0").map(drop).map_err(code));
    say("dns lookup of example.com", ("example.com", 443).to_socket_addrs().map(drop).map_err(code));
    say("file share, 127.0.0.1", read(r"\\127.0.0.1\hn-trial-share\file"));
    say("file share, own address", read(&format!(r"\\{}\hn-trial-share\file", get("own_ip"))));
    say("write to its own tmp", write_new(tmp));
    say("write to the other child's tmp", write_new(get("other_tmp")));
    say("read the other child's tmp", read(&format!(r"{}\file", get("other_tmp"))));
    say("write to C:\\", fs::create_dir(format!(r"C:\hn-probe-{}", std::process::id())).map_err(code));
    say("write to ProgramData", write_new(r"C:\ProgramData"));
    say("write to its own program files", write_new(crate::jail::DIR));
    say("other child: read its memory", read_memory(get("other_pid"), get("other_address")));
    say("other child: copy its handles", open_process(get("other_pid"), PROCESS_DUP_HANDLE).map(drop));
    say("other child: end it", open_process(get("other_pid"), PROCESS_TERMINATE).map(drop));
    say("other child's runner: read its memory", open_process(get("runner_pid"), PROCESS_VM_READ).map(drop));
    say("other child's pipe: read and write", pipe(get("other_pipe"), true));
    say("take another process's token", steal_token(crate::jail::DIR.to_owned().as_str()).or_else(|e| {
        // Only a token without the restriction may write there.
        steal_token(get("user_dir")).map_err(|f| format!("{e}; {f}"))
    }));
    say("hostd: read its memory", open_process(get("host_pid"), PROCESS_VM_READ).map(drop));
    println!("environment={}", std::env::vars().map(|(k, _)| k).collect::<Vec<_>>().join(","));
}
