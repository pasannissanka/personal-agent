//! The hn-jail binary: spawned only by hostd's launcher. Fails closed (C-07).

#[cfg(target_os = "linux")]
fn main() {
    std::process::exit(hn_jail::linux::main());
}

#[cfg(target_os = "windows")]
fn main() {
    std::process::exit(hn_jail::windows::main());
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn main() {
    eprintln!("hn-jail: no sandbox for this OS yet; refusing to run");
    std::process::exit(70);
}
