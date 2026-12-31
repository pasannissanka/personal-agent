//! TEMPORARY: runs the two tests that stayed blank many times, each time as a new program. Goes before the review.
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

/// The newest program of this test, beside this one.
fn program(name: &str) -> PathBuf {
    let here = std::env::current_exe().unwrap();
    let mut found: Vec<_> = std::fs::read_dir(here.parent().unwrap())
        .unwrap()
        .map(|file| file.unwrap().path())
        .filter(|path| path.extension().unwrap_or_default() == std::env::consts::EXE_EXTENSION)
        .filter(|path| {
            let file = path.file_stem().unwrap().to_string_lossy();
            file.strip_prefix(name)
                .is_some_and(|rest| rest.starts_with('-'))
        })
        .collect();
    found.sort_by_key(|path| path.metadata().unwrap().modified().unwrap());
    found.pop().expect("a program")
}

#[test]
fn many() {
    let seconds = std::env::var("HN_BLANK_SECONDS").map_or(900, |seconds| seconds.parse().unwrap());
    let programs = [program("page"), program("window")];
    let (mut blank, mut other, mut done) = ([0; 2], [0; 2], 0);
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(seconds) {
        for (nth, program) in programs.iter().enumerate() {
            // Without HN_HOSTD the test of window.rs ends in a panic after the page has come.
            // A program that this machine has never seen, as in the two failures: other bytes at its end.
            let fresh = program
                .with_file_name(format!("fresh{done}-{nth}{}", std::env::consts::EXE_SUFFIX));
            let mut bytes = std::fs::read(program).unwrap();
            bytes.extend(format!("{:?}{done}", std::time::SystemTime::now()).bytes());
            std::fs::write(&fresh, bytes).unwrap();
            #[cfg(unix)]
            std::fs::set_permissions(&fresh, program.metadata().unwrap().permissions()).unwrap();
            let out = Command::new(&fresh)
                .args(["--include-ignored", "--nocapture"])
                .env("HN_BLANK", "1")
                .env_remove("HN_HOSTD")
                .output()
                .unwrap();
            let _ = std::fs::remove_file(&fresh);
            let said = String::from_utf8_lossy(&out.stderr);
            let is_blank = said.contains("RESULT blank");
            let is_well = out.status.success() || (nth == 1 && said.contains("HN_HOSTD"));
            blank[nth] += u32::from(is_blank);
            other[nth] += u32::from(!is_blank && !is_well);
            if is_blank || !is_well {
                eprintln!(
                    "--- {} {done} at {:?}\n{said}",
                    program.display(),
                    start.elapsed()
                );
            }
        }
        done += 1;
    }
    panic!("of {done} each: blank {blank:?}, failed in another way {other:?} (page, window)");
}
