//! Which version runs. On Linux service/linux/start.sh follows the same rules (ADR-0054).
use std::fs;
use std::path::Path;

use semver::Version;

use crate::marks::{self, Mark};

const MOST_STARTS: u32 = 3;

/// The complete versions in `root/versions`, newest first. Only a folder with its final name is complete.
fn complete(root: &Path) -> Vec<String> {
    let entries = fs::read_dir(root.join("versions")).into_iter().flatten();
    let mut versions: Vec<_> = entries
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let name = entry.file_name().into_string().ok()?;
            let version = Version::parse(&name).ok()?;
            let is_complete = version.build.is_empty() && !name.ends_with(".tmp");
            (is_complete && entry.path().is_dir()).then_some(version)
        })
        .collect();
    versions.sort_unstable_by(|a, b| b.cmp(a));
    versions.iter().map(Version::to_string).collect()
}

/// The newest of these that has served before, else the newest that has not failed.
fn to_go_back_to<'a>(data: &Path, older: &'a [String]) -> Option<&'a String> {
    let mark = |version: &String| marks::read(data, version);
    let mut all = older.iter();
    let good = all.find(|version| mark(version) == Mark::Good);
    good.or_else(|| older.iter().find(|version| mark(version) != Mark::Failed))
}

/// The version for a command such as `hn status`.
pub fn current(root: &Path, data: &Path) -> Option<String> {
    let versions = complete(root);
    let (newest, older) = versions.split_first()?;
    let back = to_go_back_to(data, older).filter(|_| marks::read(data, newest) == Mark::Failed);
    Some(back.unwrap_or(newest).clone())
}

/// The version for a start of hostd, which is counted. `check` runs a new version once without the data of the user.
/// `say` hears which one failed, and its code.
pub fn for_start(
    root: &Path,
    data: &Path,
    check: impl FnOnce(&str) -> bool,
    say: impl FnOnce(&str, &str),
) -> Option<String> {
    let versions = complete(root);
    let (newest, older) = versions.split_first()?;
    // With nothing to go back to, there is nothing to decide. The starter ends a loop (restarts.rs).
    let Some(back) = to_go_back_to(data, older) else {
        return Some(newest.clone());
    };
    let (starts, code) = match marks::read(data, newest) {
        Mark::Good => return Some(newest.clone()),
        Mark::Failed => return Some(back.clone()),
        Mark::Starts(starts, code) => (starts, code),
        Mark::None => (0, None),
    };
    let failure = if starts >= MOST_STARTS {
        Some(code.unwrap_or("starter.no_answer".to_owned()))
    } else if starts == 0 && !check(newest) {
        Some("starter.check_failed".to_owned())
    } else {
        None
    };
    // Where a mark cannot be stored, hostd cannot store anything either.
    let Some(code) = failure else {
        let _ = marks::write(data, newest, &format!("starts {}", starts + 1));
        return Some(newest.clone());
    };
    say(newest, &code);
    let _ = marks::write(data, newest, &format!("failed {code}"));
    Some(back.clone())
}

/// Takes away what nobody goes back to: once the newest version is good, all but it and the one before.
pub fn tidy(root: &Path, data: &Path) {
    let versions = complete(root);
    let Some((newest, older)) = versions.split_first() else {
        return;
    };
    if marks::read(data, newest) != Mark::Good {
        return;
    }
    let kept = to_go_back_to(data, older);
    for version in older.iter().filter(|version| Some(*version) != kept) {
        let folder = root.join("versions").join(version);
        // First the name, so that no half of it counts as complete.
        let _ = fs::rename(&folder, folder.with_file_name(format!("{version}.tmp")));
    }
    // Also what an earlier time could not take away. The installer works on no version that is older than the newest.
    for entry in fs::read_dir(root.join("versions")).into_iter().flatten() {
        let Ok(entry) = entry else { continue };
        let name = entry.file_name();
        let version = name.to_str().and_then(|name| name.strip_suffix(".tmp"));
        let version = version.and_then(|version| Version::parse(version).ok());
        if version.is_some_and(|version| Version::parse(newest).is_ok_and(|new| version < new)) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// Folders of versions, and the marks of a user.
    struct Node(PathBuf);

    impl Node {
        fn new(folders: &[&str], marks: &str) -> Node {
            static COUNT: AtomicU32 = AtomicU32::new(0);
            let count = COUNT.fetch_add(1, Ordering::Relaxed);
            let name = format!("hn-starter-{}-{count}", std::process::id());
            let root = std::env::temp_dir().join(name);
            fs::create_dir_all(root.join("versions")).unwrap();
            for folder in folders {
                fs::create_dir(root.join("versions").join(folder)).unwrap();
            }
            fs::write(root.join("versions/99.0.0"), "a file").unwrap();
            fs::write(root.join("version-marks"), marks).unwrap();
            Node(root)
        }
        fn start(&self) -> Option<String> {
            for_start(&self.0, &self.0, |_| true, |_, _| {})
        }
        fn marks(&self) -> String {
            fs::read_to_string(self.0.join("version-marks")).unwrap()
        }
    }

    impl Drop for Node {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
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
            let node = Node::new(&[newer, older], "");
            assert_eq!(node.start().as_deref(), Some(newer));
            assert_eq!(current(&node.0, &node.0).as_deref(), Some(newer));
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
        assert_eq!(Node::new(&others, "").start(), None);
        let with_one = [&others[..], &["1.0.0"]].concat();
        assert_eq!(Node::new(&with_one, "").start().as_deref(), Some("1.0.0"));
    }

    #[test]
    fn without_a_folder_there_is_none() {
        let nowhere = Path::new("/nowhere/at/all");
        assert_eq!(current(nowhere, nowhere), None);
    }

    #[test]
    fn a_version_that_never_answers_gets_three_starts_and_then_the_one_before_runs() {
        let node = Node::new(&["1.2.0", "1.3.0"], "1.2.0 good\n");
        for count in 1..=3 {
            assert_eq!(node.start().as_deref(), Some("1.3.0"));
            let expected = format!("1.2.0 good\n1.3.0 starts {count}\n");
            assert_eq!(node.marks(), expected);
        }
        for _ in 0..5 {
            assert_eq!(node.start().as_deref(), Some("1.2.0"));
            let expected = "1.2.0 good\n1.3.0 failed starter.no_answer\n";
            assert_eq!(node.marks(), expected);
        }
        assert_eq!(current(&node.0, &node.0).as_deref(), Some("1.2.0"));
        // A newer one gets its own chance.
        fs::create_dir(node.0.join("versions/1.4.0")).unwrap();
        assert_eq!(node.start().as_deref(), Some("1.4.0"));
    }

    #[test]
    fn the_code_of_the_last_start_is_kept() {
        let node = Node::new(&["1.2.0", "1.3.0"], "1.3.0 starts 3 store.closed\n");
        assert_eq!(node.start().as_deref(), Some("1.2.0"));
        assert_eq!(node.marks(), "1.3.0 failed store.closed\n");
        let node = Node::new(&["1.2.0", "1.3.0"], "1.3.0 starts 10 \u{1b}[31mCanary\n");
        assert_eq!(node.start().as_deref(), Some("1.2.0"));
        assert_eq!(node.marks(), "1.3.0 failed starter.no_answer\n");
    }

    #[test]
    fn a_new_version_is_checked_once_before_it_starts() {
        let node = Node::new(&["1.2.0", "1.3.0"], "");
        let mut said = String::new();
        let say = |version: &str, code: &str| said = format!("{version} {code}");
        let version = for_start(&node.0, &node.0, |_| false, say);
        assert_eq!(version.as_deref(), Some("1.2.0"));
        assert_eq!(said, "1.3.0 starter.check_failed");
        assert_eq!(node.marks(), "1.3.0 failed starter.check_failed\n");

        let node = Node::new(&["1.2.0", "1.3.0"], "1.3.0 starts 1\n");
        let version = for_start(&node.0, &node.0, |_| panic!("again"), |_, _| {});
        assert_eq!(version.as_deref(), Some("1.3.0"));
    }

    #[test]
    fn a_good_version_and_an_only_one_are_never_left() {
        let node = Node::new(&["1.2.0", "1.3.0"], "1.2.0 good\n1.3.0 good\n");
        let alone = Node::new(&["1.3.0"], "");
        for _ in 0..5 {
            assert_eq!(node.start().as_deref(), Some("1.3.0"));
            assert_eq!(alone.start().as_deref(), Some("1.3.0"));
        }
        assert_eq!(alone.marks(), "");
        let failed = Node::new(&["1.3.0"], "1.3.0 failed store.rolled_back\n");
        assert_eq!(failed.start().as_deref(), Some("1.3.0"));
    }

    #[test]
    fn it_goes_back_to_one_that_has_served() {
        let marks = "1.0.0 good\n1.1.0 failed a.b\n1.3.0 failed a.b\n";
        let node = Node::new(&["1.0.0", "1.1.0", "1.2.0", "1.3.0"], marks);
        assert_eq!(node.start().as_deref(), Some("1.0.0"));
        let node = Node::new(&["1.1.0", "1.2.0", "1.3.0"], marks);
        assert_eq!(node.start().as_deref(), Some("1.2.0"));
    }

    #[test]
    fn it_reads_no_mark_where_it_does_not_know_the_words() {
        for words in [
            "",
            "starts",
            "starts 0",
            "starts x",
            "starts -1",
            "paused 3",
        ] {
            let node = Node::new(&["1.2.0", "1.3.0"], &format!("1.3.0 {words}\n"));
            assert_eq!(marks::read(&node.0, "1.3.0"), Mark::None, "{words}");
        }
        // A file that a power cut has left, and a line of a version that nobody has.
        let node = Node::new(&["1.2.0", "1.3.0"], "9.0.0 new words\n");
        fs::write(node.0.join("version-marks.tmp"), "9.0.0 n").unwrap();
        assert_eq!(node.start().as_deref(), Some("1.3.0"));
        assert_eq!(node.marks(), "9.0.0 new words\n1.3.0 starts 1\n");
        assert!(!node.0.join("version-marks.tmp").exists());
    }

    #[test]
    fn it_starts_hostd_also_where_it_cannot_write() {
        let node = Node::new(&["1.2.0", "1.3.0"], "");
        let nowhere = node.0.join("nowhere");
        let version = for_start(&node.0, &nowhere, |_| true, |_, _| {});
        assert_eq!(version.as_deref(), Some("1.3.0"));
    }

    #[test]
    fn an_older_version_goes_only_when_the_newest_is_good() {
        let all = ["1.0.0", "1.1.0", "1.2.0", "1.3.0"];
        let marks = "1.0.0 good\n1.1.0 good\n1.2.0 failed a.b\n1.3.0 starts 1\n";
        let node = Node::new(&all, marks);
        tidy(&node.0, &node.0);
        assert_eq!(complete(&node.0).len(), 4);
        marks::write(&node.0, "1.3.0", "good").unwrap();
        // Of a tidying that was cut off.
        fs::create_dir(node.0.join("versions/1.0.0.tmp")).unwrap();
        tidy(&node.0, &node.0);
        assert_eq!(complete(&node.0), ["1.3.0", "1.1.0"]);
        assert!(!node.0.join("versions/1.0.0.tmp").exists());
    }
}
