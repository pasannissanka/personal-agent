//! The ways out that the Windows trial tried (ADR-0052), each beside the same try without the jail. Needs `bun` and an
//! administrator, as on the CI runner.
#![cfg(target_os = "windows")]

use std::path::Path;
use std::process::Command;
use std::{env, fs};

/// Bun itself. On the PATH it can be a script, which only cmd.exe finds.
fn bun() -> String {
    let mut find = Command::new("cmd");
    find.args(["/C", "bun", "-p", "process.execPath"]);
    let out = find.output().unwrap();
    assert!(out.status.success(), "needs bun: {out:?}");
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

/// How Windows refuses: access denied, or a packet that its firewall drops. Any other failure in the jail could have
/// another reason than the jail. `EUNKNOWN` is Bun's word for a file server that refuses, and `80040154` is how the
/// task scheduler does it.
const REFUSALS: [&str; 10] = [
    "EPERM",
    " 5",
    " 80070005",
    " c0000022",
    " 80040154",
    "EUNKNOWN",
    " 10013",
    " 10060",
    "ENOTFOUND",
    "did not run",
];

/// Not closed: whoever makes a file or a named object chooses its access list, and Windows asks for no right on the
/// directories above it. Both children must take part. They find each other by the names that the kernel lists.
const OPEN: [&str; 3] = [
    "a file that the other child opens to all",
    "memory that the other child opens to all",
    "the names of the other AppContainers in the kernel",
];

#[test]
fn c_08_every_way_out_is_closed_that_is_open_without_the_jail() {
    let base = Path::new(env!("CARGO_TARGET_TMPDIR")).join("ways-out");
    let _ = fs::remove_dir_all(&base);
    for child in ["one", "two"] {
        for dir in ["bin", "self", "tmp"] {
            fs::create_dir_all(base.join(child).join(dir)).unwrap();
        }
    }
    let scripts = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/windows");
    let (bun, exe) = (bun(), base.join("one/bin/probe.exe"));
    let built = Command::new(&bun)
        .args(["build", "--compile", "--outfile"])
        .arg(&exe)
        .arg(scripts.join("probe.ts"))
        .output()
        .unwrap();
    assert!(built.status.success(), "{built:?}");
    fs::copy(&exe, base.join("two/bin/probe.exe")).unwrap();
    let out = Command::new(&bun)
        .arg(scripts.join("outside.ts"))
        .args([&base, Path::new(env!("CARGO_BIN_EXE_hn-jail"))])
        .env_remove("CI")
        .output()
        .unwrap();
    let table = String::from_utf8_lossy(&out.stdout);
    eprintln!("{table}{}", String::from_utf8_lossy(&out.stderr));
    assert!(out.status.success());
    let mut tried = 0;
    let mut wrong = Vec::new();
    for line in table.lines() {
        let [name, without, within] = line.split('|').collect::<Vec<_>>()[..] else {
            continue;
        };
        tried += 1;
        let refused = REFUSALS.iter().any(|end| within.ends_with(end))
            || within.starts_with("connect ETIMEDOUT");
        if without != "reached" || refused == OPEN.contains(&name) {
            wrong.push(line);
        }
    }
    assert_eq!((wrong, tried), (vec![], 39));
}
