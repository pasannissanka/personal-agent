//! With the feature `cpsat`: links the OR-Tools that `install-ortools.sh` puts under /usr/lib (ADR-0053).

use std::path::Path;

const LIBRARIES: &str = "/usr/lib/homenode/ortools-9.15.6755/ortools/.libs";

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rerun-if-changed={LIBRARIES}");
    if std::env::var_os("CARGO_FEATURE_CPSAT").is_none() {
        return;
    }
    if !Path::new(LIBRARIES).join("libortools.so").exists() {
        println!(
            "cargo::error=OR-Tools is not there: run crates/engined/install-ortools.sh as root"
        );
        return;
    }
    println!("cargo::rustc-link-search=native={LIBRARIES}");
    println!("cargo::rustc-link-lib=dylib=ortools");
    println!("cargo::rustc-link-arg-bins=-Wl,-rpath,{LIBRARIES}");
}
