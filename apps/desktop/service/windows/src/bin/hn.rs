//! `hn` for a terminal on Windows: runs hostd of the version that the starter runs, with the same arguments. A script
//! would do, but cmd reads `&` and `%` in them.
use std::process::ExitCode;

use hn_starter::{BAD_SETTING, exit_code, hostd, marks, root, versions};

fn main() -> ExitCode {
    let done = root().and_then(|root| {
        let data = marks::data_dir().unwrap_or_default();
        let Some(version) = versions::current(&root, &data) else {
            eprintln!("no complete version in {}", root.join("versions").display());
            return Ok(BAD_SETTING);
        };
        let status = hostd(&root, &version)
            .args(std::env::args_os().skip(1))
            .status()?;
        Ok(exit_code(status.code()))
    });
    match done {
        Ok(code) => ExitCode::from(code),
        Err(error) => {
            eprintln!("hostd does not start: {error}");
            ExitCode::FAILURE
        }
    }
}
