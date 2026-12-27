//! Jail profiles as data (C-08, ADR-0017). The files in `profiles/` are compiled in and chosen by name, so
//! nothing on the node's disk or in its environment selects or loosens one. Anything the parser does not
//! recognise is an error, and the caller must then refuse to start the child (C-07).

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::path::{Component, Path};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Network {
    /// No socket of any kind.
    None,
    /// One socket to hostd, inherited already connected. The child can open no other.
    HostSocket,
}

/// One child kind's grants. Paths are exact, or a whole tree when they end in `/**`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    pub name: String,
    pub network: Network,
    pub read: Vec<String>,
    pub write: Vec<String>,
    pub env: Vec<String>,
    pub linux_read: Vec<String>,
    pub macos_code: Vec<String>,
    pub macos_read: Vec<String>,
    pub macos_sysctl: Vec<String>,
}

impl Profile {
    /// Takes one grant away, for a manifest that asks for less than the profile. No item adds a grant (C-08).
    pub fn take_away(&mut self, item: &str) -> Result<(), ProfileError> {
        let without = |list: &mut Vec<String>, path: &str| list.retain(|p| !p.starts_with(path));
        match item {
            "no-self" => without(&mut self.read, "$SELF"),
            "no-network" => self.network = Network::None,
            "no-tmp" | "read-only-tmp" => {
                without(&mut self.write, "$TMP");
                without(&mut self.env, "TMPDIR");
                if item == "no-tmp" {
                    without(&mut self.read, "$TMP");
                }
            }
            _ => return err(format!("unknown item {item:?}")),
        }
        Ok(())
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct ProfileError(pub String);

impl fmt::Display for ProfileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ProfileError {}

/// Real paths behind `$EXE`, `$SELF` and `$TMP`. Resolve symlinks first: Seatbelt matches resolved paths.
pub struct ChildPaths<'a> {
    pub exe: &'a Path,
    pub self_dir: &'a Path,
    pub tmp: &'a Path,
    /// The user's home. A child path that is or contains it is refused. A path below it is not: the launcher
    /// must choose `$SELF` and `$TMP` from directories it owns.
    pub home: &'a Path,
}

// Every value a profile may name. In a path list, a trailing slash means "below here".
const LINUX: [&str; 3] = ["/usr/lib/", "/usr/lib64/", "/usr/share/"];
const MACOS: [&str; 10] = [
    "/dev/null",
    "/dev/urandom",
    "/private/etc/localtime",
    "/private/var/db/dyld/",
    "/private/var/db/timezone/",
    "/System/Cryptexes/",
    "/System/Library/",
    "/System/Volumes/Preboot/Cryptexes/",
    "/usr/lib/",
    "/usr/share/",
];
pub const VARIABLES: [&str; 3] = ["LANG", "TMPDIR", "TZ"];
/// Besides `hw.`. Others in `kern.` expose more, such as other processes' arguments (`kern.procargs2`).
const KERNEL: [&str; 8] = [
    "kern.maxfilesperproc",
    "kern.osproductversion",
    "kern.osrelease",
    "kern.ostype",
    "kern.osvariant_status",
    "kern.osversion",
    "kern.usrstack64",
    "kern.version",
];

fn err<T>(message: String) -> Result<T, ProfileError> {
    Err(ProfileError(message))
}

/// Loads a built-in profile. The set is closed.
pub fn load(name: &str) -> Result<Profile, ProfileError> {
    let text = match name {
        "agentd" => include_str!("../../profiles/agentd.toml"),
        "engined" => include_str!("../../profiles/engined.toml"),
        "mcp-stdio" => include_str!("../../profiles/mcp-stdio.toml"),
        "skill-script" => include_str!("../../profiles/skill-script.toml"),
        _ => return err(format!("unknown profile {name:?}")),
    };
    parse(name, text)
}

/// Parses a profile: a strict subset of TOML with only `key = "string"` and `key = ["a", "b"]`.
pub fn parse(name: &str, text: &str) -> Result<Profile, ProfileError> {
    let mut keys = entries(text)?;
    let mut take = |key: &str| match keys.remove(key) {
        Some(value) => Ok(value),
        None => err(format!("missing key {key}")),
    };
    if string(&take("name")?)? != name {
        return err(format!("profile is not named {name:?}"));
    }
    let network = match string(&take("network")?)? {
        "none" => Network::None,
        "host-socket" => Network::HostSocket,
        other => return err(format!("unknown network {other:?}")),
    };
    // C-08: compute-only children, whatever the file says.
    if matches!(name, "engined" | "skill-script") && network != Network::None {
        return err(format!("{name} must have no network"));
    }
    let within = |roots: &[&str], p: &str| {
        let below = |root: &&str| p == *root || (root.ends_with('/') && p.starts_with(*root));
        roots.iter().any(below)
    };
    let readable = ["$EXE", "$SELF", "$SELF/**", "$TMP", "$TMP/**"];
    let writable = ["$TMP", "$TMP/**", "/dev/null"];
    let profile = Profile {
        name: name.to_owned(),
        network,
        read: list(&take("read")?, |p| readable.contains(&p))?,
        write: list(&take("write")?, |p| writable.contains(&p))?,
        env: list(&take("env")?, |v| VARIABLES.contains(&v))?,
        linux_read: list(&take("linux_read")?, |p| within(&LINUX, p))?,
        macos_code: list(&take("macos_code")?, |p| within(&MACOS, p))?,
        // The root directory itself, never its tree: dyld reads it at start.
        macos_read: list(&take("macos_read")?, |p| p == "/" || within(&MACOS, p))?,
        macos_sysctl: list(&take("macos_sysctl")?, |v| {
            v.starts_with("hw.") || KERNEL.contains(&v)
        })?,
    };
    match keys.keys().next() {
        Some(key) => err(format!("unknown key {key:?}")),
        None => Ok(profile),
    }
}

/// Raw `key -> value` text. An array that spans lines is joined into one value.
fn entries(text: &str) -> Result<BTreeMap<&str, String>, ProfileError> {
    let mut keys = BTreeMap::new();
    let mut lines = text.lines().map(str::trim);
    while let Some(line) = lines.next() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            return err(format!("not a key = value line: {line:?}"));
        };
        let (key, mut value) = (key.trim(), value.trim().to_owned());
        while value.starts_with('[') && !value.ends_with(']') {
            match lines.next() {
                Some(more) => value.push_str(more),
                None => return err(format!("unterminated array for {key:?}")),
            }
        }
        if keys.insert(key, value).is_some() {
            return err(format!("duplicate key {key:?}"));
        }
    }
    Ok(keys)
}

/// A quoted string with nothing in it that needs escaping, here or in a Seatbelt profile.
fn string(value: &str) -> Result<&str, ProfileError> {
    match value.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
        Some(inner) if is_plain(inner) => Ok(inner),
        _ => err(format!("not a plain string: {value:?}")),
    }
}

fn is_plain(s: &str) -> bool {
    !s.contains(['"', '\\']) && !s.contains(char::is_control)
}

fn list(value: &str, allowed: impl Fn(&str) -> bool) -> Result<Vec<String>, ProfileError> {
    let inner = value.strip_prefix('[').and_then(|v| v.strip_suffix(']'));
    let Some(inner) = inner.map(str::trim) else {
        return err(format!("not an array: {value:?}"));
    };
    if inner.is_empty() {
        return Ok(Vec::new());
    }
    let item = |raw: &str| {
        let item = string(raw.trim())?;
        let path = item.strip_suffix("/**").unwrap_or(item);
        let odd = path.contains('*') && item != "hw.*";
        if odd || path.split('/').any(|part| part == "..") || !allowed(item) {
            return err(format!("value not allowed: {item:?}"));
        }
        Ok(item.to_owned())
    };
    let inner = inner.strip_suffix(',').unwrap_or(inner);
    inner.split(',').map(item).collect()
}

/// Refuses paths that would give the child its user's home, or let it write its own code. Every backend calls
/// this. Returns `$EXE`, `$SELF` and `$TMP` as text.
pub fn check_paths<'a>(paths: &ChildPaths<'a>) -> Result<[&'a str; 3], ProfileError> {
    let exe = checked(paths.exe)?;
    let own = checked(paths.self_dir)?;
    let tmp = checked(paths.tmp)?;
    let home = checked(paths.home)?;
    // The default macOS file system ignores case.
    let contains = |outer: &str, inner: &str| {
        Path::new(&inner.to_lowercase()).starts_with(outer.to_lowercase())
    };
    if [exe, own, tmp].iter().any(|path| contains(path, home)) {
        return err("a child path contains the home directory".to_owned());
    }
    if contains(tmp, exe) || contains(tmp, own) {
        return err("the child's own files are inside its writable directory".to_owned());
    }
    Ok([exe, own, tmp])
}

/// Renders the macOS Seatbelt profile. Deny by default. It has no rule for sockets, because the only one a
/// child may have is inherited already connected.
pub fn seatbelt(profile: &Profile, paths: &ChildPaths) -> Result<String, ProfileError> {
    let [exe, own, tmp] = check_paths(paths)?;
    let resolve = |list: &[String]| -> Vec<String> {
        list.iter()
            .map(|p| {
                p.replace("$EXE", exe)
                    .replace("$SELF", own)
                    .replace("$TMP", tmp)
            })
            .collect()
    };
    let mut code = vec![exe.to_owned()];
    code.extend(resolve(&profile.macos_code));
    let mut read = code.clone();
    read.extend(resolve(&profile.read));
    read.extend(resolve(&profile.macos_read));
    let write = resolve(&profile.write);
    // Path lookup stats each parent directory. Grant exactly those, never metadata reads as a whole.
    let parents: BTreeSet<String> = read
        .iter()
        .chain(&write)
        .flat_map(|p| Path::new(p).ancestors().skip(1))
        .map(|p| p.display().to_string())
        .collect();

    let mut out =
        format!("(version 1)\n(deny default)\n(allow process-exec (literal \"{exe}\"))\n");
    out.push_str("(allow signal (target self))\n");
    let sysctl = profile
        .macos_sysctl
        .iter()
        .map(|v| match v.strip_suffix('*') {
            Some(prefix) => format!("(sysctl-name-prefix \"{prefix}\")"),
            None => format!("(sysctl-name \"{v}\")"),
        });
    rule(&mut out, "sysctl-read", sysctl);
    rule(&mut out, "file-read-metadata", parents.iter().map(filter));
    rule(&mut out, "file-read*", read.iter().map(filter));
    rule(&mut out, "file-map-executable", code.iter().map(filter));
    rule(&mut out, "file-write*", write.iter().map(filter));
    Ok(out)
}

/// An `allow` rule. With no filters it writes nothing: a bare `(allow x)` would grant everything.
fn rule(out: &mut String, operation: &str, filters: impl Iterator<Item = String>) {
    let filters: BTreeSet<String> = filters.collect();
    if filters.is_empty() {
        return;
    }
    out.push_str(&format!("(allow {operation}"));
    for filter in filters {
        out.push_str(&format!("\n  {filter}"));
    }
    out.push_str(")\n");
}

fn filter(path: &String) -> String {
    match path.strip_suffix("/**") {
        Some(tree) => format!("(subpath \"{tree}\")"),
        None => format!("(literal \"{path}\")"),
    }
}

/// An absolute path in normal form, below the root, that needs no quoting.
fn checked(path: &Path) -> Result<&str, ProfileError> {
    let text = path.to_str().unwrap_or_default();
    let names: Vec<&str> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(name) => name.to_str(),
            _ => None,
        })
        .collect();
    let normal = !names.is_empty() && format!("/{}", names.join("/")) == text;
    // `C:\a\b`. A second colon would name a stream of a file.
    let drive = text
        .get(..3)
        .filter(|d| cfg!(windows) && d.ends_with(":\\"));
    let on_drive = !names.is_empty()
        && drive.is_some_and(|drive| format!("{drive}{}", names.join("\\")) == text)
        && !names.iter().any(|name| name.contains(':'));
    let plain = normal && is_plain(text) || on_drive && is_plain(&names.concat());
    if plain && !text.contains(['*', '$']) {
        return Ok(text);
    }
    err(format!("not a usable absolute path: {path:?}"))
}

#[cfg(test)]
mod tests;
