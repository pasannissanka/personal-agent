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

        let units = std::env::home_dir().unwrap().join(".config/systemd/user");
        let drop_in = units.join("homenode.service.d/tray-test.conf");
        std::fs::create_dir_all(drop_in.parent().unwrap()).unwrap();
        let text = format!("[Service]\nEnvironment=HN_DATA_DIR={}\n", data.display());
        std::fs::write(&drop_in, text).unwrap();
        systemctl(&["daemon-reload"]);
        Service { data, drop_in }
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
