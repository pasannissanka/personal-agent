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

/// How Windows refuses. Any other failure in the jail could have another reason than the jail.
const REFUSALS: [&str; 6] = [
    "EPERM",
    "EACCES",
    " 5",
    " 10013",
    " 80070005",
    "did not run",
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
        let [_, without, within] = line.split('|').collect::<Vec<_>>()[..] else {
            continue;
        };
        tried += 1;
        if without != "reached" || !REFUSALS.iter().any(|end| within.ends_with(end)) {
            wrong.push(line);
        }
    }
    assert_eq!((wrong, tried), (vec![], 35));
}
