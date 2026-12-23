//! hn-jail: OS sandbox launcher (WS03; C-06, C-07, C-08, ADR-0017).
//! unsafe_code is forbidden at workspace level; per-OS FFI, when needed, is
//! confined per C-25 and decided in an ADR, not added to stubs.

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "windows")]
pub mod windows;

pub mod profile;

/// Names of the v1 jail profiles (see profiles/README.md).
pub const PROFILES: [&str; 4] = ["agentd", "mcp-stdio", "skill-script", "engined"];

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {}
}
