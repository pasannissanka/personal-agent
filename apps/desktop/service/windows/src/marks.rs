//! The marks of the versions in the data directory, as apps/host/src/update/marks.ts describes them.
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const FILE: &str = "version-marks";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Mark {
    #[default]
    None,
    Good,
    /// So many starts, and how the last one failed when hostd could tell.
    Starts(u32, Option<String>),
    Failed,
}

/// The data directory, as hostd finds it.
pub fn data_dir() -> Option<PathBuf> {
    let named = std::env::var_os("HN_DATA_DIR").filter(|dir| !dir.is_empty());
    let home = || std::env::home_dir().map(|home| home.join(".homenode"));
    named.map(PathBuf::from).or_else(home)
}

fn split(line: &str) -> (&str, &str) {
    let line = line.trim();
    line.split_once(char::is_whitespace).unwrap_or((line, ""))
}

pub fn read(data: &Path, version: &str) -> Mark {
    let text = fs::read_to_string(data.join(FILE)).unwrap_or_default();
    let mut lines = text.lines().map(split);
    let Some((_, words)) = lines.rfind(|(of, _)| *of == version) else {
        return Mark::None;
    };
    let mut words = words.split_whitespace();
    match words.next() {
        Some("good") => Mark::Good,
        Some("failed") => Mark::Failed,
        Some("starts") => match words.next().and_then(|count| count.parse().ok()) {
            Some(count) if count > 0 => Mark::Starts(
                count,
                words.next().filter(|code| is_code(code)).map(str::to_owned),
            ),
            _ => Mark::None,
        },
        _ => Mark::None,
    }
}

/// Nothing else is written to the log (C-26).
fn is_code(word: &str) -> bool {
    let is_part =
        |part: &str| !part.is_empty() && part.bytes().all(|c| c.is_ascii_lowercase() || c == b'_');
    word.split_once('.')
        .is_some_and(|(area, name)| is_part(area) && is_part(name))
}

/// Replaces the line of this version. A power cut leaves the old file or the new one.
pub fn write(data: &Path, version: &str, words: &str) -> io::Result<()> {
    let path = data.join(FILE);
    let text = match fs::read_to_string(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
        text => text?,
    };
    let others = text.lines().filter(|line| split(line).0 != version);
    let mut lines: Vec<_> = others.map(str::to_owned).collect();
    lines.push(format!("{version} {words}\n"));
    let draft = data.join(format!("{FILE}.tmp"));
    let mut file = File::create(&draft)?;
    file.write_all(lines.join("\n").as_bytes())?;
    file.sync_all()?;
    drop(file);
    fs::rename(draft, path)
}
