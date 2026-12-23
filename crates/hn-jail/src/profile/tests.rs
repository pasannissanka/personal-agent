use super::*;
use crate::PROFILES;
use std::{fs, path::PathBuf};

const EXE: &str = "/Users/sample/app/bin/agentd";
const SELF: &str = "/Users/sample/app/self";
const TMP: &str = "/Users/sample/app/tmp";
const HOME: &str = "/Users/sample";

fn paths<'a>([exe, self_dir, tmp, home]: [&'a str; 4]) -> ChildPaths<'a> {
    let [exe, self_dir, tmp, home] = [exe, self_dir, tmp, home].map(Path::new);
    ChildPaths {
        exe,
        self_dir,
        tmp,
        home,
    }
}

/// (file name, expected content) for every profile.
fn goldens() -> Vec<(PathBuf, String)> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("profiles/__golden__");
    let render = |name: &str| {
        let p = load(name).unwrap();
        let sb = seatbelt(&p, &paths([EXE, SELF, TMP, HOME])).unwrap();
        [
            (dir.join(format!("{name}.txt")), format!("{p:#?}\n")),
            (dir.join(format!("{name}.sb")), sb),
        ]
    };
    PROFILES.iter().flat_map(|n| render(n)).collect()
}

// C-08 profile golden files
#[test]
fn c_08_profile_golden_files() {
    for (file, actual) in goldens() {
        let golden =
            fs::read_to_string(&file).unwrap_or_else(|e| panic!("{}: {e}", file.display()));
        assert_eq!(actual, golden, "{}", file.display());
    }
}

#[test]
#[ignore = "writes the golden files"]
fn regenerate_goldens() {
    for (file, content) in goldens() {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, content).unwrap();
    }
}

const BASE: &str = r#"# comment
name = "agentd"
network = "host-socket"

read = ["$EXE", "$SELF/**", "$TMP/**"]
write = ["$TMP/**", "/dev/null"]
env = [
  "LANG",
  "TZ"
]
linux_read = ["/usr/lib/**"]
macos_code = ["/usr/lib/**", "/System/Library/**"]
macos_read = ["/", "/dev/urandom"]
macos_sysctl = ["hw.ncpu"]
"#;

/// BASE with the line that starts `key =` replaced.
fn with(key: &str, line: &str) -> String {
    let prefix = format!("{key} =");
    BASE.lines()
        .map(|l| if l.starts_with(&prefix) { line } else { l })
        .collect::<Vec<_>>()
        .join("\n")
}

// C-08 — hn-jail v1 profiles: no network for skill scripts/engined
#[test]
fn c_08_compute_only_profiles_have_no_network() {
    for name in ["engined", "skill-script"] {
        assert_eq!(load(name).unwrap().network, Network::None, "{name}");
        let text = BASE.replace("agentd", name);
        assert!(
            parse(name, &text.replace("host-socket", "none")).is_ok(),
            "{name}"
        );
        assert!(parse(name, &text).is_err(), "{name} accepted host-socket");
    }
}

// C-02 agentd has no network path to an MCP server
#[test]
fn c_02_agentd_has_no_network_path_to_an_mcp_server() {
    for name in PROFILES {
        let sb = seatbelt(&load(name).unwrap(), &paths([EXE, SELF, TMP, HOME])).unwrap();
        assert!(sb.contains("(deny default)"), "{name}");
        assert!(
            !sb.contains("network"),
            "{name}: the host is reached through an inherited fd"
        );
    }
}

// C-07 — sandbox fails closed (no silent unjailed fallback)
#[rustfmt::skip] // compact tables
#[test]
fn c_07_parser_refuses_anything_outside_the_format() {
    assert!(parse("agentd", BASE).is_ok(), "control");
    assert!(parse("mcp-stdio", BASE).is_err(), "name differs from the requested one");
    // unknown key, duplicate key, table header
    let mut bad: Vec<String> = ["status = \"x\"", "network = \"none\"", "[fs]"].map(|l| format!("{BASE}{l}\n")).into();
    // every key is required
    bad.extend(["name", "network", "read", "write", "linux_read", "macos_code", "macos_read", "macos_sysctl"].map(|k| with(k, "")));
    bad.push(BASE.replace("env = [\n  \"LANG\",\n  \"TZ\"\n]\n", ""));
    let lines = [
        r#"network = "internet""#, "network = host-socket", r#"network = "host-socket" x"#, r#"network = "host-socket"#,
        r#"macos_sysctl = ["hw.ncpu""#, r#"macos_sysctl = ["hw\ncpu"]"#, r#"write = ["/usr/lib"]"#, r#"write = ["$EXE"]"#,
        r#"read = ["/usr/lib/**"]"#, r#"linux_read = ["$SELF/**"]"#,
        r#"linux_read = ["/"]"#, r#"linux_read = ["/System/Library/**"]"#, r#"macos_code = ["/"]"#, r#"write = ["$SELF/**"]"#,
        r#"macos_sysctl = ["*"]"#, r#"macos_sysctl = ["kern.*"]"#, r#"macos_sysctl = ["kern.procargs2"]"#,
    ];
    for name in ["LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "EXAMPLE_TOKEN", "HOME", "lang", ""] {
        bad.push(BASE.replace("\"TZ\"", &format!("\"{name}\"")));
    }
    bad.extend(lines.map(|line| with(line.split(' ').next().unwrap(), line)));
    for path in ["/**", "/Users/**", "/System/**", "~/x", "$HOME/**", "$SELF/../x", "/usr/lib/../x"] {
        for key in ["read", "write", "linux_read", "macos_code", "macos_read"] {
            bad.push(with(key, &format!("{key} = [\"{path}\"]")));
        }
    }
    for text in bad {
        assert!(parse("agentd", &text).is_err(), "accepted:\n{text}");
    }
}

// C-07 — sandbox fails closed (no silent unjailed fallback)
#[test]
fn c_07_load_is_a_closed_set() {
    for name in ["nope", "", "../agentd"] {
        assert!(load(name).is_err(), "{name:?}");
    }
}

#[rustfmt::skip]
const GLOBAL_GRANTS: [&str; 6] = ["(allow file-read-metadata)", "(allow file-read*)", "(allow sysctl-read)", "process-fork", "mach-lookup", "/Users/sample/.ssh"];

// C-08 child cannot read home directory
#[test]
fn c_08_sbpl_grants_are_scoped() {
    for name in PROFILES {
        let sb = seatbelt(&load(name).unwrap(), &paths([EXE, SELF, TMP, HOME])).unwrap();
        for global in GLOBAL_GRANTS {
            assert!(!sb.contains(global), "{name}: {global}");
        }
        // Splitting on quotes puts each quoted string at an odd index, after its filter keyword.
        let parts: Vec<&str> = sb.split('"').collect();
        for i in (1..parts.len())
            .step_by(2)
            .filter(|&i| parts[i].starts_with("/Users"))
        {
            let path = Path::new(parts[i]);
            let within = [EXE, SELF, TMP].iter().any(|g| path.starts_with(g));
            let ancestor = [EXE, SELF, TMP]
                .iter()
                .any(|g| Path::new(g).starts_with(path));
            let subtree = parts[i - 1].trim_end().ends_with("subpath");
            assert!(
                within || (ancestor && !subtree),
                "{name}: {}{}",
                parts[i - 1],
                parts[i]
            );
        }
    }
}

// C-07 — sandbox fails closed (no silent unjailed fallback)
#[test]
fn c_07_seatbelt_refuses_unsafe_child_paths() {
    let profile = load("agentd").unwrap();
    let good = [EXE, SELF, TMP, HOME];
    assert!(seatbelt(&profile, &paths(good)).is_ok(), "control");
    let mut bad = vec![
        [EXE, SELF, TMP, "sample"],
        [EXE, HOME, TMP, HOME],
        [EXE, SELF, "/Users", HOME],
        [EXE, "/Users/SAMPLE", TMP, HOME],
    ];
    for path in ["rel/x", "/", "/a\"b", "/a\\b", "/a\nb", "/a/../b"] {
        for slot in 0..3 {
            let mut p = good;
            p[slot] = path;
            bad.push(p);
        }
    }
    for p in bad {
        assert!(seatbelt(&profile, &paths(p)).is_err(), "accepted {p:?}");
    }
}

// C-07 — sandbox fails closed (no silent unjailed fallback)
#[test]
fn c_07_profiles_are_compiled_in_and_ignore_the_environment() {
    let source = include_str!("mod.rs");
    assert!(
        source.contains("include_str!"),
        "profile text must be compiled in"
    );
    for banned in ["env::var", "std::env", "option_env"] {
        assert!(!source.contains(banned), "{banned}");
    }
}

// C-08 child cannot read home directory
#[cfg(target_os = "macos")]
#[test]
fn c_08_child_cannot_read_home_directory() {
    use std::process::{Command, Output};
    let root = std::env::temp_dir().join(format!("hn-jail-{}", std::process::id()));
    for dir in ["self", "tmp", "home"] {
        fs::create_dir_all(root.join(dir)).unwrap();
    }
    let root = root.canonicalize().unwrap();
    let [own, tmp, home] = ["self", "tmp", "home"].map(|d| root.join(d));
    let secret = home.join("secret");
    fs::write(&secret, "synthetic").unwrap();
    let profile = load("agentd").unwrap();
    let jailed = |exe: &str, args: &[&Path]| -> Output {
        let child = ChildPaths {
            exe: Path::new(exe),
            self_dir: &own,
            tmp: &tmp,
            home: &home,
        };
        let sb = seatbelt(&profile, &child).unwrap();
        Command::new("/usr/bin/sandbox-exec")
            .args(["-p", &sb, exe])
            .args(args)
            .output()
            .unwrap()
    };
    let ok = jailed("/usr/bin/true", &[]);
    assert!(ok.status.success(), "{ok:?}");
    assert!(
        Command::new("/usr/bin/stat")
            .arg(&secret)
            .status()
            .unwrap()
            .success()
    );
    let denied = jailed("/usr/bin/stat", &[&secret]);
    assert!(!denied.status.success());
    assert!(
        String::from_utf8_lossy(&denied.stderr).contains("Operation not permitted"),
        "{denied:?}"
    );
    fs::remove_dir_all(&root).unwrap();
}
