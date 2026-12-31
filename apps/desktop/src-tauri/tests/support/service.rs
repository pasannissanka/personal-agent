//! The installed systemd service, with data of its own.
use std::path::{Path, PathBuf};
use std::process::Command;

pub fn private_dir(name: &str) -> PathBuf {
    use std::os::unix::fs::DirBuilderExt;
    let dir = std::env::temp_dir().join(format!("hn-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
    dir
}

pub fn systemctl(words: &[&str]) -> String {
    let output = Command::new("systemctl")
        .arg("--user")
        .args(words)
        .output()
        .unwrap();
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

/// The unit runs with the data of the test as long as this lives.
pub struct Service {
    pub data: PathBuf,
    drop_in: PathBuf,
}

impl Service {
    /// `prepare` writes the settings into the empty data directory.
    pub fn new(prepare: impl FnOnce(&Path)) -> Service {
        let is = |question| systemctl(&[question, "homenode"]);
        let found = [is("is-active"), is("is-enabled")];
        assert_eq!(
            found,
            ["inactive", "disabled"],
            "this test would stop your own node"
        );
        let data = private_dir("service");
        prepare(&data);

        // Not in ~/.config: what a killed test leaves here is gone after the session.
        let units = std::env::var_os("XDG_RUNTIME_DIR").expect("a user session");
        let drop_in = Path::new(&units).join("systemd/user/homenode.service.d/tray-test.conf");
        std::fs::create_dir_all(drop_in.parent().unwrap()).unwrap();
        let text = format!("[Service]\nEnvironment=HN_DATA_DIR={}\n", data.display());
        std::fs::write(&drop_in, text).unwrap();
        let service = Service { data, drop_in };
        systemctl(&["daemon-reload"]);
        let set = systemctl(&["show", "--property", "Environment", "homenode"]);
        let own = format!("HN_DATA_DIR={}", service.data.display());
        assert!(set.contains(&own), "this test would start your own node");
        service
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        systemctl(&["disable", "--now", "homenode"]);
        let _ = std::fs::remove_file(&self.drop_in);
        systemctl(&["daemon-reload"]);
        let _ = std::fs::remove_dir_all(&self.data);
    }
}
