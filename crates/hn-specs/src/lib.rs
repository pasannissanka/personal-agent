//! hn-specs: Rust types generated from specs (WS01, C-18).
//! Output of tools/codegen is committed under `generated/`; no build.rs (ADR-0009).

// Formatted by the generator (prettyplease); `pnpm specs:check` owns its bytes, not rustfmt.
#[rustfmt::skip]
pub mod generated;

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {}
}
