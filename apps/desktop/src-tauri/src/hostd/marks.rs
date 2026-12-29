//! The marks of the versions in the data directory, as apps/host/src/update/marks.ts describes them. The app only reads.
use std::fs::File;
use std::io::Read;
use std::path::Path;

use semver::Version;

const MAX_BYTES: u64 = 64 * 1024;

/// A version that did not start, so that the one before it runs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FailedVersion {
    pub version: String,
    /// None when the file does not tell.
    pub code: Option<String>,
}

/// The newest version that failed and that no good one has followed.
pub fn failed_version(data_dir: &Path) -> Option<FailedVersion> {
    let mut text = String::new();
    let file = File::open(data_dir.join("version-marks")).ok()?;
    file.take(MAX_BYTES).read_to_string(&mut text).ok()?;
    find(&text)
}

fn find(text: &str) -> Option<FailedVersion> {
    let marks = text.lines().filter_map(|line| {
        let mut words = line.split_whitespace();
        let version = Version::parse(words.next()?).ok()?;
        let state = words.next()?;
        // Nothing but a code gets into the menu (C-26).
        let code = words.next().filter(|code| is_code(code));
        matches!(state, "good" | "failed").then_some((version, state, code))
    });
    let (version, state, code) = marks.max_by(|a, b| a.0.cmp(&b.0))?;
    (state == "failed").then(|| FailedVersion {
        version: version.to_string(),
        code: code.map(str::to_owned),
    })
}

fn is_code(word: &str) -> bool {
    let is_part =
        |part: &str| !part.is_empty() && part.bytes().all(|c| c.is_ascii_lowercase() || c == b'_');
    word.len() <= 80
        && word
            .split_once('.')
            .is_some_and(|(area, name)| is_part(area) && is_part(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(text: &str) -> Option<(String, Option<String>)> {
        find(text).map(|failed| (failed.version, failed.code))
    }

    #[test]
    fn a_failed_version_shows_until_a_newer_one_is_good() {
        let failed =
            |version: &str, code: Option<&str>| Some((version.to_owned(), code.map(str::to_owned)));
        let text = "1.3.0 failed store.rolled_back\n1.2.0 good\n1.4.0 starts 1\n";
        assert_eq!(found(text), failed("1.3.0", Some("store.rolled_back")));
        assert_eq!(found("1.3.0 failed a.b\n1.10.0 good\n"), None);
        assert_eq!(found("1.3.0 failed\n"), failed("1.3.0", None));
        assert_eq!(found(""), None);
    }

    #[test]
    fn c_26_nothing_but_a_version_and_a_code_is_shown() {
        for word in ["Canary", "canary", ".", "a.", "a.b.c", "a.B"] {
            let text = format!("1.3.0 failed {word}\n");
            assert_eq!(found(&text), Some(("1.3.0".to_owned(), None)), "{word}");
        }
        assert_eq!(found("canary failed a.b\n"), None);
    }
}
