//! hn-specs: Rust types generated from specs (WS01, C-18).
//! Output of tools/codegen is committed under `generated/`; no build.rs (ADR-0009).

pub mod generated;

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {}
}
