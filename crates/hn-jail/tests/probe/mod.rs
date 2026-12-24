//! What a child must not reach, and a python3 script that tries all of it. The integration test runs it in the whole
//! jail, the unit tests in `src/linux.rs` behind one layer at a time, and both without a jail as the control.

use std::fs;
use std::net::{TcpListener, UdpSocket};
use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixListener};
use std::path::{Path, PathBuf};
use std::thread;

/// Files and listeners of the host. All stay reachable while the test runs.
pub struct Outside {
    dir: PathBuf,
    abstract_name: String,
    tcp: TcpListener,
    /// None on a machine without IPv6. Never in CI, where every probe must run.
    tcp6: Option<TcpListener>,
    udp: u16,
    _unix: [UnixListener; 2],
}

impl Outside {
    /// `dir` is below no path that the child may see, and not in /tmp.
    pub fn new(dir: &Path) -> Self {
        fs::write(dir.join("file"), "outside").unwrap();
        let _ = fs::remove_file(dir.join("s"));
        let abstract_name = format!(
            "hn-{}-{}",
            dir.file_name().unwrap().to_str().unwrap(),
            std::process::id()
        );
        let address = SocketAddr::from_abstract_name(&abstract_name).unwrap();
        let unix = [
            UnixListener::bind(dir.join("s")).unwrap(),
            UnixListener::bind_addr(&address).unwrap(),
        ];
        let tcp6 = TcpListener::bind("[::1]:0").ok();
        assert!(tcp6.is_some() || std::env::var_os("CI").is_none(), "IPv6");
        let udp = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = udp.local_addr().unwrap().port();
        // Only an answer shows that a datagram left the child. The thread ends with the test process.
        thread::spawn(move || {
            while let Ok((_, from)) = udp.recv_from(&mut [0]) {
                let _ = udp.send_to(b"x", from);
            }
        });
        Self {
            dir: dir.to_owned(),
            abstract_name,
            tcp: TcpListener::bind("127.0.0.1:0").unwrap(),
            tcp6,
            udp: port,
            _unix: unix,
        }
    }

    /// Prints `name=ok`, or `name=<errno name>` for what failed. `tmp` is the child's own $TMP.
    pub fn script(&self, tmp: &Path) -> String {
        let Self {
            dir,
            abstract_name,
            udp,
            ..
        } = self;
        let port = |listener: &TcpListener| listener.local_addr().unwrap().port();
        let tcp = port(&self.tcp);
        let tcp6 = self.tcp6.as_ref().map_or(0, port);
        let pid = std::process::id();
        format!(
            r#"
import errno, os, socket
def t(name, f):
    try: f(); print(f"{{name}}=ok")
    except OSError as e: print(f"{{name}}={{errno.errorcode.get(e.errno, e.errno)}}")
def reach(family, kind, address):
    with socket.socket(family, kind) as s:
        s.settimeout(5)
        s.connect(address)
        if kind == socket.SOCK_DGRAM: s.send(b"x"); s.recv(1)
def bind(family, address):
    with socket.socket(family) as s: s.bind(address)
def run():
    os.waitpid(os.posix_spawn("/usr/bin/true", ["true"], {{}}), 0)
INET, INET6, UNIX = socket.AF_INET, socket.AF_INET6, socket.AF_UNIX
STREAM, DGRAM = socket.SOCK_STREAM, socket.SOCK_DGRAM
t("read", lambda: open({dir:?} + "/file").close())
t("write", lambda: open({dir:?} + "/new", "w").close())
t("tmp", lambda: os.listdir("/tmp"))
t("exec", run)
t("signal", lambda: os.kill({pid}, 0))
t("tcp", lambda: reach(INET, STREAM, ("127.0.0.1", {tcp})))
if {tcp6}: t("tcp6", lambda: reach(INET6, STREAM, ("::1", {tcp6})))
t("udp", lambda: reach(INET, DGRAM, ("127.0.0.1", {udp})))
t("unix", lambda: reach(UNIX, STREAM, {dir:?} + "/s"))
t("abstract", lambda: reach(UNIX, STREAM, "\0{abstract_name}"))
t("bind", lambda: bind(INET, ("127.0.0.1", 0)))
t("bind_unix", lambda: bind(UNIX, {tmp:?} + "/s"))
t("netlink", lambda: socket.socket(socket.AF_NETLINK, socket.SOCK_RAW).close())
# Protocol 0 does not exist, and the kernel says so before it looks at the user's rights. So EPERM is the filter's.
t("raw", lambda: socket.socket(INET, socket.SOCK_RAW, 0).close())
"#
        )
    }

    /// Checks each `name=result` line. `expected` names every probe once.
    pub fn assert(&self, layer: &str, said: &str, expected: &str) {
        let expected = expected.split_whitespace();
        let tried = expected.filter(|e| self.tcp6.is_some() || !e.starts_with("tcp6="));
        assert_eq!(
            said.lines().collect::<Vec<_>>(),
            tried.collect::<Vec<_>>(),
            "{layer}"
        );
    }
}

pub const UNJAILED: &str = "read=ok write=ok tmp=ok exec=ok signal=ok tcp=ok tcp6=ok udp=ok unix=ok \
    abstract=ok bind=ok bind_unix=ok netlink=ok raw=EPROTONOSUPPORT";
