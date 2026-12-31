//! hn-specs-gen CLI: generate, determinism and `--check` drift detection (WS01-P0-02, C-18, ADR-0009).
//! Runs the built binary against the committed specs/dist and writes only into per-test temp dirs.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

const BIN: &str = env!("CARGO_BIN_EXE_hn-specs-gen");

fn specs_dist() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../specs/dist")
}

/// Removed on drop so a failing assertion does not leak temp dirs.
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("hn-specs-gen-{}-{tag}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        TempDir(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run(args: &[&Path], check: bool) -> Output {
    let mut cmd = Command::new(BIN);
    cmd.args(args);
    if check {
        cmd.arg("--check");
    }
    cmd.output().expect("spawn hn-specs-gen")
}

fn generate(specs: &Path, out: &Path) {
    let o = run(&[specs, out], false);
    assert!(
        o.status.success(),
        "generate failed: {}",
        String::from_utf8_lossy(&o.stderr)
    );
}

fn check(specs: &Path, out: &Path) -> Output {
    run(&[specs, out], true)
}

fn combined(o: &Output) -> String {
    format!(
        "{}{}",
        String::from_utf8_lossy(&o.stdout),
        String::from_utf8_lossy(&o.stderr)
    )
}

/// File name -> bytes for every file directly in dir.
fn snapshot(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    fs::read_dir(dir)
        .expect("read out dir")
        .map(|e| {
            let e = e.expect("read_dir entry");
            (
                e.file_name().to_string_lossy().into_owned(),
                fs::read(e.path()).expect("read file"),
            )
        })
        .collect()
}

/// Spec ids from `specs/dist/*.schema.json`, sorted.
fn dist_ids() -> Vec<String> {
    let mut ids: Vec<String> = fs::read_dir(specs_dist())
        .expect("specs/dist exists")
        .map(|e| {
            e.expect("read_dir entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .filter_map(|n| n.strip_suffix(".schema.json").map(str::to_owned))
        .collect();
    ids.sort();
    ids
}

fn snake(id: &str) -> String {
    id.replace('-', "_")
}

#[test]
fn writes_one_module_per_spec_plus_mod_rs() {
    let out = TempDir::new("layout");
    generate(&specs_dist(), out.path());

    let mut expected: Vec<String> = dist_ids()
        .iter()
        .map(|id| format!("{}.rs", snake(id)))
        .collect();
    expected.push("mod.rs".to_owned());
    expected.sort();
    let files: Vec<String> = snapshot(out.path()).into_keys().collect();
    assert_eq!(files, expected);
}

#[test]
fn mod_rs_declares_every_module_spec_ids_and_parse() {
    let out = TempDir::new("modrs");
    generate(&specs_dist(), out.path());
    let text = fs::read_to_string(out.path().join("mod.rs")).expect("mod.rs written");

    assert!(
        text.starts_with("// @generated"),
        "mod.rs lacks the @generated header"
    );
    assert!(text.contains("pub const SPEC_IDS"), "mod.rs lacks SPEC_IDS");
    assert!(text.contains("pub fn parse"), "mod.rs lacks parse()");
    assert!(
        text.contains("UnknownSpec"),
        "mod.rs lacks ParseError::UnknownSpec"
    );
    for id in dist_ids() {
        assert!(
            text.contains(&format!("pub mod {};", snake(&id))),
            "mod.rs lacks `pub mod {}`",
            snake(&id)
        );
        assert!(text.contains(&format!("\"{id}\"")), "SPEC_IDS lacks {id:?}");
    }
}

#[test]
fn generated_modules_carry_the_generated_header() {
    let out = TempDir::new("header");
    generate(&specs_dist(), out.path());
    for (name, bytes) in snapshot(out.path()) {
        let text = String::from_utf8(bytes).expect("utf-8 output");
        assert!(
            text.contains("@generated"),
            "{name} lacks an @generated marker"
        );
    }
}

#[test]
fn is_deterministic_across_runs_and_dirs() {
    let a = TempDir::new("det-a");
    let b = TempDir::new("det-b");
    generate(&specs_dist(), a.path());
    let first = snapshot(a.path());
    generate(&specs_dist(), a.path());
    assert_eq!(
        snapshot(a.path()),
        first,
        "second run into the same dir changed output"
    );
    generate(&specs_dist(), b.path());
    assert_eq!(snapshot(b.path()), first, "a fresh dir got different bytes");
}

#[test]
fn ignores_non_schema_files_in_the_specs_dir() {
    let specs = TempDir::new("specs-copy");
    for e in fs::read_dir(specs_dist()).expect("specs/dist exists") {
        let e = e.expect("read_dir entry");
        fs::copy(e.path(), specs.path().join(e.file_name())).expect("copy schema");
    }
    fs::write(specs.path().join(".gitkeep"), "").expect("write .gitkeep");
    fs::write(specs.path().join("README.md"), "# not a schema\n").expect("write README");

    let plain = TempDir::new("plain");
    let noisy = TempDir::new("noisy");
    generate(&specs_dist(), plain.path());
    generate(specs.path(), noisy.path());
    assert_eq!(snapshot(noisy.path()), snapshot(plain.path()));
}

#[test]
fn check_exits_zero_when_in_step_and_ignores_non_rs_files() {
    let out = TempDir::new("check-ok");
    generate(&specs_dist(), out.path());
    fs::write(out.path().join(".gitkeep"), "").expect("write .gitkeep");
    let before = snapshot(out.path());
    let o = check(&specs_dist(), out.path());
    assert_eq!(
        o.status.code(),
        Some(0),
        "--check failed on fresh output: {}",
        combined(&o)
    );
    assert_eq!(snapshot(out.path()), before, "--check modified the out dir");
}

#[test]
fn check_exits_one_on_a_hand_edited_file_and_writes_nothing() {
    let out = TempDir::new("check-changed");
    generate(&specs_dist(), out.path());
    let target = out.path().join("run_handle.rs");
    let mut text = fs::read_to_string(&target).expect("run_handle.rs written");
    text.push_str("\n// hand edit\n");
    fs::write(&target, &text).expect("edit file");
    let before = snapshot(out.path());

    let o = check(&specs_dist(), out.path());
    assert_eq!(
        o.status.code(),
        Some(1),
        "--check missed a hand edit: {}",
        combined(&o)
    );
    assert!(
        combined(&o).contains("run_handle.rs"),
        "--check did not name the changed file: {}",
        combined(&o)
    );
    assert_eq!(snapshot(out.path()), before, "--check modified the out dir");
}

#[test]
fn check_exits_one_on_a_stale_file_and_write_mode_removes_it() {
    let out = TempDir::new("check-stale");
    generate(&specs_dist(), out.path());
    fs::write(out.path().join("retired_spec.rs"), "// old\n").expect("write stale file");

    let o = check(&specs_dist(), out.path());
    assert_eq!(
        o.status.code(),
        Some(1),
        "--check missed a stale file: {}",
        combined(&o)
    );
    assert!(
        combined(&o).contains("retired_spec.rs"),
        "--check did not name the stale file: {}",
        combined(&o)
    );
    assert!(
        out.path().join("retired_spec.rs").exists(),
        "--check deleted a file"
    );

    generate(&specs_dist(), out.path());
    assert!(
        !out.path().join("retired_spec.rs").exists(),
        "write mode kept a stale module"
    );
    assert_eq!(check(&specs_dist(), out.path()).status.code(), Some(0));
}

#[test]
fn check_exits_one_on_a_missing_file() {
    let out = TempDir::new("check-missing");
    generate(&specs_dist(), out.path());
    fs::remove_file(out.path().join("ipc_host_request.rs")).expect("remove module");

    let o = check(&specs_dist(), out.path());
    assert_eq!(
        o.status.code(),
        Some(1),
        "--check missed a missing file: {}",
        combined(&o)
    );
    assert!(
        combined(&o).contains("ipc_host_request.rs"),
        "--check did not name the missing file: {}",
        combined(&o)
    );
    assert!(
        !out.path().join("ipc_host_request.rs").exists(),
        "--check wrote a file"
    );
}

#[test]
fn check_exits_one_on_an_empty_out_dir_and_writes_nothing() {
    let out = TempDir::new("check-empty");
    let o = check(&specs_dist(), out.path());
    assert_eq!(
        o.status.code(),
        Some(1),
        "--check passed with no generated files: {}",
        combined(&o)
    );
    assert!(snapshot(out.path()).is_empty(), "--check wrote files");
}

#[test]
fn fails_without_arguments() {
    let o = Command::new(BIN).output().expect("spawn hn-specs-gen");
    assert!(!o.status.success(), "no-arg run exited 0");
}

#[test]
fn fails_when_the_specs_dir_does_not_exist() {
    let tmp = TempDir::new("no-specs");
    let out = tmp.path().join("out");
    let o = run(&[&tmp.path().join("no-such-dist"), &out], false);
    assert!(!o.status.success(), "missing specs dir exited 0");
}

#[test]
fn fails_when_the_specs_dir_has_no_schemas() {
    let specs = TempDir::new("empty-specs");
    let out = TempDir::new("empty-specs-out");
    let o = run(&[specs.path(), out.path()], false);
    assert!(
        !o.status.success(),
        "empty specs dir exited 0 (would wipe generated output)"
    );
}

#[test]
fn c_21_a_write_only_field_that_cannot_be_hidden_is_an_error() {
    let specs = TempDir::new("secret-specs");
    let out = TempDir::new("secret-out");
    let schema = |field: &str| {
        format!(
            r#"{{"type":"object","properties":{{"key":{field}}},"required":["key"],"additionalProperties":false}}"#
        )
    };
    let file = specs.path().join("probe.schema.json");
    fs::write(
        &file,
        schema(r#"{"type":"string","pattern":"^a+$","writeOnly":true}"#),
    )
    .expect("write schema");
    generate(specs.path(), out.path());
    let text = fs::read_to_string(out.path().join("probe.rs")).expect("probe.rs written");
    assert!(text.contains("[redacted]"), "{text}");
    for field in [
        r#"{"type":"string","writeOnly":true}"#,
        r#"{"anyOf":[{"type":"string","pattern":"^a+$","writeOnly":true},{"type":"null"}]}"#,
        r#"{"type":"array","items":{"type":"string","pattern":"^a+$","writeOnly":true}}"#,
    ] {
        fs::write(&file, schema(field)).expect("write schema");
        let o = run(&[specs.path(), out.path()], false);
        assert!(!o.status.success(), "{field}");
        assert!(combined(&o).contains("writeOnly"), "{}", combined(&o));
    }
}
