//! `hn` with a stand-in for hostd. That is a script, so not on Windows: service.test.ts starts the real ones there.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::process::Command;

#[test]
fn c07_hostd_gets_none_of_buns_own_variables() {
    let root = std::env::temp_dir().join(format!("hn-variables-{}", std::process::id()));
    let version = root.join("versions/1.0.0");
    fs::create_dir_all(&version).unwrap();
    fs::copy(env!("CARGO_BIN_EXE_hn"), root.join("hn")).unwrap();
    let hostd = version.join("hostd");
    fs::write(&hostd, "#!/bin/sh\nenv\n").unwrap();
    fs::set_permissions(&hostd, fs::Permissions::from_mode(0o755)).unwrap();

    let done = Command::new(root.join("hn"))
        .env("HN_DATA_DIR", &root)
        .env("KEPT", "BUN_OPTIONS")
        .env("BUN_OPTIONS", "--preload other.js")
        .env("BUN_BE_BUN", "1")
        .env("BUN_LATER", "1")
        // Windows does not tell these apart.
        .env("Bun_Inspect", "1")
        .output()
        .unwrap();
    fs::remove_dir_all(&root).unwrap();
    let said = String::from_utf8(done.stdout).unwrap();
    assert!(said.contains("KEPT=BUN_OPTIONS\n"), "{said}");
    let left = said
        .lines()
        .filter(|line| line.to_ascii_uppercase().starts_with("BUN_"));
    assert_eq!(left.count(), 0, "{said}");
}
