//! hn-jail: OS sandbox launcher (WS03; C-06, C-07, C-08, ADR-0017).
//! `unsafe` is denied outside `sys` (C-25).

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(any(target_os = "linux", target_os = "windows"))]
mod request;
#[cfg(target_os = "linux")]
mod seccomp;
#[cfg(any(target_os = "linux", target_os = "windows"))]
mod sys;
#[cfg(target_os = "windows")]
pub mod windows;

pub mod profile;

/// Names of the v1 jail profiles (see profiles/README.md).
pub const PROFILES: [&str; 4] = ["agentd", "mcp-stdio", "skill-script", "engined"];

#[cfg(test)]
mod tests {
    use std::{fs, path::Path};

    /// `deny` can be lifted by an attribute anywhere, unlike the workspace's `forbid`.
    #[test]
    fn c_25_only_sys_may_allow_unsafe() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut dirs = vec![root.join("src"), root.join("tests")];
        let mut allowing = Vec::new();
        while let Some(dir) = dirs.pop() {
            for entry in fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    dirs.push(path);
                } else if fs::read_to_string(&path)
                    .unwrap()
                    .contains(concat!("unsafe", "_code"))
                {
                    allowing.push(path);
                }
            }
        }
        assert_eq!(allowing, [root.join("src").join("sys.rs")]);
    }
}
