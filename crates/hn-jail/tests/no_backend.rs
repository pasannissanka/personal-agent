//! An OS without a backend: hn-jail refuses and starts nothing. WS03-P1-03 (macOS) replaces this.
#![cfg(not(any(target_os = "linux", target_os = "windows")))]

use std::process::Command;

#[test]
fn c_07_missing_primitive_refuses_launch() {
    let jail = env!("CARGO_BIN_EXE_hn-jail");
    // The child would be hn-jail itself: had it run, its message would show a second time.
    let out = Command::new(jail)
        .args(["--", jail])
        .output()
        .expect("hn-jail starts");
    assert_eq!(out.status.code(), Some(70));
    assert!(out.stdout.is_empty());
    let said = String::from_utf8_lossy(&out.stderr);
    assert_eq!(said.matches("refusing to run").count(), 1, "{said}");
}
