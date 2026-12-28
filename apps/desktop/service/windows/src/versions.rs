//! Which version runs. Going back from one that fails comes with WS10-P2-10.
use std::fs;
use std::path::Path;

use semver::Version;

/// The newest complete version in `root/versions`. Only a folder with its final name is complete.
pub fn newest(root: &Path) -> Option<String> {
    let entries = fs::read_dir(root.join("versions")).ok()?;
    entries
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let name = entry.file_name().into_string().ok()?;
            let version = Version::parse(&name).ok()?;
            let is_complete = version.build.is_empty() && !name.ends_with(".tmp");
            (is_complete && entry.path().is_dir()).then_some(version)
        })
        .max()
        .map(|version| version.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chosen(test: &str, folders: &[&str]) -> Option<String> {
        let root = std::env::temp_dir().join(format!("hn-starter-{test}-{}", std::process::id()));
        for folder in folders {
            fs::create_dir_all(root.join("versions").join(folder)).unwrap();
        }
        fs::create_dir_all(root.join("versions")).unwrap();
        fs::write(root.join("versions/99.0.0"), "a file").unwrap();
        let version = newest(&root);
        fs::remove_dir_all(&root).unwrap();
        version
    }

    #[test]
    fn takes_the_newest() {
        let pairs = [
            ("0.9.0", "0.10.0"),
            ("1.9.9", "10.0.0"),
            ("1.0.0-rc.1", "1.0.0"),
            ("1.0.0-rc.2", "1.0.0-rc.10"),
            ("1.0.0", "1.0.1-rc.1"),
        ];
        for (older, newer) in pairs {
            assert_eq!(chosen("newest", &[newer, older]).as_deref(), Some(newer));
        }
    }

    #[test]
    fn ignores_what_is_not_a_complete_version() {
        let others = [
            "2.0.0.tmp",
            "2.0.0-rc.1.tmp",
            "2.0.0+x",
            "old",
            "v9.0.0",
            "9.0",
        ];
        assert_eq!(chosen("none", &others), None);
        let with_one = [&others[..], &["1.0.0"]].concat();
        assert_eq!(chosen("one", &with_one).as_deref(), Some("1.0.0"));
    }

    #[test]
    fn without_a_folder_there_is_none() {
        assert_eq!(newest(Path::new("/nowhere/at/all")), None);
    }
}
