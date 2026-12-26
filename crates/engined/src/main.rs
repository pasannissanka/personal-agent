//! engined: deterministic solver engine (WS05; ADR-0021). Runs jailed, no network (C-08).
//! One `solve-request` on stdin, one `solve-result` on stdout. The contract is in packages/spec-schema.

#![cfg_attr(not(feature = "cpsat"), forbid(unsafe_code))]

#[cfg(feature = "cpsat")]
mod cpsat;
#[cfg(feature = "cpsat")]
mod ffi;
mod plan;
mod problem;

use std::io::{self, Read, Write};

use hn_specs::generated::solve_request::SolveRequest;
use hn_specs::generated::solve_result::{SolveResult, SolveResultRefusedCode};

/// More than the largest valid request takes, written without spaces.
const MAX_BYTES: u64 = 4 << 20;

fn answer(request: &[u8]) -> SolveResult {
    // The error of serde_json can quote the request, so it goes nowhere (C-26).
    let problem = serde_json::from_slice::<SolveRequest>(request)
        .ok()
        .and_then(|request| problem::Problem::new(&request));
    match problem {
        Some(problem) => solve(&problem),
        None => refused(SolveResultRefusedCode::InvalidRequest),
    }
}

fn refused(code: SolveResultRefusedCode) -> SolveResult {
    SolveResult::Refused { code }
}

#[cfg(feature = "cpsat")]
use cpsat::solve;

#[cfg(not(feature = "cpsat"))]
fn solve(problem: &problem::Problem) -> SolveResult {
    match plan::starts(problem) {
        Some(starts) => plan::solved(problem, &starts, false),
        None => refused(SolveResultRefusedCode::Limit),
    }
}

fn run() -> io::Result<()> {
    let mut request = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_BYTES + 1)
        .read_to_end(&mut request)?;
    if request.len() as u64 > MAX_BYTES {
        request.clear(); // refused, like any other text that is no request
    }
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &answer(&request))?;
    out.write_all(b"\n")?;
    out.flush()
}

fn main() {
    // A panic message can hold a part of the request (C-26).
    std::panic::set_hook(Box::new(|_| eprintln!("engined: internal error")));
    if run().is_err() {
        eprintln!("engined: could not read the request or write the result");
        std::process::exit(1);
    }
}
