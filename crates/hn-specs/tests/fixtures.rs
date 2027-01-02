//! Schema conformance (Rust side, WS01-P0-02, WS01-P0-05, C-18): every committed valid fixture deserializes into
//! the typify type generated for its spec, and every invalid one is rejected except `KNOWN_TYPIFY_GAPS`. Fixtures
//! are read from each spec's latest version, `specs/fixtures/<id>/v<N>/{valid,invalid}/*.json` (highest N); the
//! TypeScript twin is `packages/validate/src/conformance.test.ts`.

use std::fs;
use std::path::{Path, PathBuf};

use hn_specs::generated::{ParseError, SPEC_IDS, parse};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn fixtures_dir() -> PathBuf {
    repo_root().join("specs/fixtures")
}

/// Sorted `*.json` files in `dir`; empty when the dir does not exist.
fn json_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .map(|e| e.expect("read_dir entry").path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    files
}

/// `specs/fixtures/<id>/v<N>` for the highest N, or None when the spec has no version dirs.
fn latest_version_dir(spec_dir: &Path) -> Option<PathBuf> {
    fs::read_dir(spec_dir)
        .ok()?
        .filter_map(|e| {
            let path = e.expect("read_dir entry").path();
            let n: u32 = path
                .file_name()?
                .to_str()?
                .strip_prefix('v')?
                .parse()
                .ok()?;
            path.is_dir().then_some((n, path))
        })
        .max_by_key(|(n, _)| *n)
        .map(|(_, path)| path)
}

/// Sorted case files of `<id>`'s latest version, `kind` = "valid" | "invalid"; `.expect.json` siblings excluded.
fn cases(spec_dir: &Path, kind: &str) -> Vec<PathBuf> {
    latest_version_dir(spec_dir)
        .map(|v| json_files(&v.join(kind)))
        .unwrap_or_default()
        .into_iter()
        .filter(|p| {
            !p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(".expect.json"))
        })
        .collect()
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

fn ipc_host_request_fixture(name: &str) -> serde_json::Value {
    let path = latest_version_dir(&fixtures_dir().join("ipc-host-request"))
        .expect("ipc-host-request fixtures")
        .join("valid")
        .join(name);
    serde_json::from_str(&read(&path)).expect("fixture is JSON")
}

#[test]
fn spec_ids_are_sorted_and_unique() {
    assert!(!SPEC_IDS.is_empty(), "SPEC_IDS is empty");
    let mut sorted: Vec<&str> = SPEC_IDS.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(SPEC_IDS, sorted.as_slice());
}

#[test]
fn spec_ids_match_specs_dist() {
    let mut dist: Vec<String> = fs::read_dir(repo_root().join("specs/dist"))
        .expect("specs/dist exists")
        .map(|e| {
            e.expect("read_dir entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .filter_map(|n| n.strip_suffix(".schema.json").map(str::to_owned))
        .collect();
    dist.sort();
    let ids: Vec<String> = SPEC_IDS.iter().map(|s| (*s).to_owned()).collect();
    assert_eq!(ids, dist, "generated SPEC_IDS drifted from specs/dist");
}

#[test]
fn every_fixture_spec_with_valid_cases_is_generated() {
    let mut missing = Vec::new();
    for entry in fs::read_dir(fixtures_dir()).expect("specs/fixtures exists") {
        let entry = entry.expect("read_dir entry");
        if cases(&entry.path(), "valid").is_empty() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().into_owned();
        if !SPEC_IDS.contains(&id.as_str()) {
            missing.push(id);
        }
    }
    assert!(
        missing.is_empty(),
        "fixture specs with no generated type: {missing:?}"
    );
}

#[test]
fn every_valid_fixture_parses_with_its_generated_type() {
    let mut failures = Vec::new();
    let mut parsed = 0usize;
    for id in SPEC_IDS {
        for file in cases(&fixtures_dir().join(id), "valid") {
            match parse(id, &read(&file)) {
                Ok(()) => parsed += 1,
                Err(e) => failures.push(format!("{id}: {}: {e:?}", file.display())),
            }
        }
    }
    assert!(
        failures.is_empty(),
        "valid fixtures rejected:\n{}",
        failures.join("\n")
    );
    // Guard against a vacuous pass (wrong fixtures path, empty SPEC_IDS): every valid fixture on disk was parsed.
    let on_disk: usize = fs::read_dir(fixtures_dir())
        .expect("specs/fixtures exists")
        .map(|e| cases(&e.expect("read_dir entry").path(), "valid").len())
        .sum();
    assert!(
        on_disk > 0,
        "no valid fixtures found under {}",
        fixtures_dir().display()
    );
    assert_eq!(parsed, on_disk, "some valid fixtures were not checked");
}

#[test]
fn parse_rejects_an_unknown_spec_id() {
    assert!(matches!(
        parse("no-such-spec", "{}"),
        Err(ParseError::UnknownSpec)
    ));
}

#[test]
fn parse_reports_malformed_json_as_a_json_error() {
    assert!(SPEC_IDS.contains(&"run-handle"));
    assert!(matches!(
        parse("run-handle", "{ not json"),
        Err(ParseError::Json(_))
    ));
}

#[test]
fn ipc_host_request_run_resume_frame_parses() {
    let frame = ipc_host_request_fixture("run-resume.json");
    let r = parse("ipc-host-request", &frame.to_string());
    assert!(r.is_ok(), "run.resume rejected: {r:?}");
}

/// Merge-bug guard: if oneOf variants share one typify name, run.resume silently gets run.start params.
#[test]
fn ipc_host_request_run_resume_frame_with_run_start_params_is_rejected() {
    let start = ipc_host_request_fixture("run-start.json");
    let mut frame = ipc_host_request_fixture("run-resume.json");
    frame["params"] = start["params"].clone();
    assert!(matches!(
        parse("ipc-host-request", &frame.to_string()),
        Err(ParseError::Json(_))
    ));
}

#[test]
fn ipc_host_request_run_start_frame_with_run_resume_params_is_rejected() {
    let resume = ipc_host_request_fixture("run-resume.json");
    let mut frame = ipc_host_request_fixture("run-start.json");
    frame["params"] = resume["params"].clone();
    assert!(matches!(
        parse("ipc-host-request", &frame.to_string()),
        Err(ParseError::Json(_))
    ));
}

#[test]
fn ipc_host_request_unknown_method_is_rejected() {
    let mut frame = ipc_host_request_fixture("run-resume.json");
    frame["method"] = serde_json::Value::from("run.unknown");
    assert!(matches!(
        parse("ipc-host-request", &frame.to_string()),
        Err(ParseError::Json(_))
    ));
}

/// Invalid fixtures the generated types still accept. typify drops some JSON Schema keywords: integer
/// `minimum`/`maximum` (beyond NonZero), `minItems`, boolean `const`, and Zod-only refinements (`x-hn-refine`). The generated
/// types are therefore NOT a validator: Rust consumers range-check these or go through `@hn/validate` (C-18).
/// This list may only shrink; a new entry needs a reason in the PR.
const KNOWN_TYPIFY_GAPS: &[&str] = &[
    "capability-manifest/data-out-below-data-in", // x-hn-refine c04-answer-class (Zod only)
    "capability-manifest/field-beginning-of-another", // x-hn-refine manifest-approved-tools (Zod only)
    "capability-manifest/no-approved-tools",          // minItems
    "capability-manifest/tool-approved-twice", // x-hn-refine manifest-approved-tools (Zod only)
    "entity-person/empty-names",               // minItems
    "entity-person/importance-too-high",       // maximum
    "entity-place/lat-out-of-range",           // number minimum/maximum
    "entity-task/priority-too-high",           // maximum
    "ipc-agent-event/negative-tokens",         // integer minimum 0 (emitted as i64)
    "ipc-cassette/agent-sends-run-start",      // x-hn-refine c09-cassette-frames (Zod only)
    "ipc-cassette/answered-twice",             // x-hn-refine c09-cassette-frames
    "ipc-cassette/empty-frames",               // minItems
    "ipc-cassette/model-call-acked",           // x-hn-refine c09-cassette-frames
    "ipc-cassette/model-call-duplicate-call-id", // x-hn-refine c09-cassette-frames
    "ipc-cassette/model-call-failed",          // x-hn-refine c09-cassette-frames
    "ipc-cassette/model-chunk-no-open-call",   // x-hn-refine c09-cassette-frames
    "ipc-cassette/response-from-the-requester", // x-hn-refine c09-cassette-frames
    "ipc-cassette/response-to-unsent-id",      // x-hn-refine c09-cassette-frames
    "ipc-cassette/reused-request-id",          // x-hn-refine c09-cassette-frames
    "ipc-cassette/tool-call-acked",            // x-hn-refine c09-cassette-frames
    "ipc-cassette/tool-call-answered",         // x-hn-refine c09-cassette-frames
    "ipc-cassette/unanswered-request",         // x-hn-refine c09-cassette-frames
    "ipc-error/negative-id",                   // integer minimum 0 (emitted as i64)
    "ipc-host-request/run-start-agents-empty-entries", // minItems
    "ipc-host-request/run-start-context-empty-entries", // minItems
    "ipc-host-request/run-start-context-negative-left-out", // integer minimum 0 (emitted as i64)
    "ipc-host-request/run-start-earlier-empty-turns", // minItems
    "ipc-host-request/run-start-earlier-too-many-turns", // maxItems
    "ipc-host-request/run-start-earlier-negative-left-out", // integer minimum 0 (emitted as i64)
    "ipc-host-request/run-start-negative-max-turns", // integer minimum 0 (emitted as i64)
    "ipc-host-request/run-start-routing-above-clearance", // x-hn-refine c04-routing-clearance
    "ipc-host-request/run-start-routing-active-with-todo", // x-hn-refine c27-active-routing-complete
    "ipc-response/answered-status-too-high",               // integer maximum (emitted as i64)
    "ipc-response/answered-status-too-low",                // integer minimum (emitted as i64)
    "local-request/setup-preview-negative-price",          // minimum
    "local-event/run-asked-nothing",                       // minItems
    "local-request/setup-preview-port-too-high",           // maximum
    "local-request/setup-preview-price-too-high",          // maximum
    "local-request/connector-add-empty-command",           // minItems
    "local-request/connector-add-empty-data-in",           // minItems
    "local-request/connector-add-no-tools-in-list",        // minItems
    "local-request/connector-add-too-many-hosts",          // maxItems
    "local-request/connector-add-too-many-secret-names",   // maxItems
    "local-request/connector-add-too-many-tools",          // maxItems
    "local-request/connector-approve-new-files-false",     // const of a boolean
    "local-request/connector-preview-too-many-secrets",    // maxItems
    "local-request/connector-sign-in-too-many-scopes",     // maxItems
    "local-response/connectors-too-many-models",           // maxItems
    "local-response/sign-in-ended-with-a-message", // extra field of an adjacently tagged enum
    "local-response/question-too-many-choices",    // maxItems
    "local-response/setup-applied-too-many-unchecked", // maxItems
    "local-response/setup-change-too-many-checks", // maxItems
    "local-response/setup-change-too-many-free-models", // maxItems
    "local-response/setup-change-too-many-tiers",  // maxItems
    "local-response/setup-change-unreadable-with-more", // extra field of a variant without fields
    "log-event/negative-logical",                  // integer minimum 0
    "mcp-server/approved-tool-without-definition", // x-hn-refine mcp-server-tools (Zod only)
    "mcp-server/tool-not-approved",                // x-hn-refine mcp-server-tools
    "model-routing/active-with-todo",              // x-hn-refine c27-active-routing-complete
    "model-routing/cloud-fallback-allowed",        // boolean const (emitted as bool)
    "model-routing/context-tokens-too-small",      // minimum
    "model-routing/local-only-job-falls-back-to-cloud", // x-hn-refine c04-routing-clearance
    "model-routing/local-only-job-on-cloud-tier",  // x-hn-refine c04-routing-clearance
    "model-routing/negative-weekly-budget",        // number minimum
    "model-routing/queue-not-last",                // x-hn-refine c04-routing-clearance
    "proposal/create-without-required-field",      // x-hn-refine proposal-fields
    "proposal/envelope-data-class",                // x-hn-refine proposal-fields
    "proposal/envelope-trust",                     // x-hn-refine proposal-fields
    "proposal/hidden-in-metrics",                  // x-hn-refine proposal-fields
    "proposal/null-for-required-field",            // x-hn-refine proposal-fields
    "proposal/record-changed-twice",               // x-hn-refine proposal-changes
    "proposal/unknown-field",                      // x-hn-refine proposal-fields
    "proposal/update-without-fields",              // x-hn-refine proposal-changes
    "query/field-twice",                           // x-hn-refine query-gives
    "query/gives-nothing",                         // x-hn-refine query-gives
    "query/empty-totals",                          // x-hn-refine query-gives
    "query/limit-too-high",                        // integer maximum
    "query/no-fields",                             // minItems
    "query/op-not-for-kind",                       // x-hn-refine query-gives
    "query/order-by-list",                         // x-hn-refine query-gives
    "query/sql-as-field",                          // x-hn-refine query-gives
    "query/sql-as-shown-field",                    // x-hn-refine query-gives
    "query/sum-of-a-text",                         // x-hn-refine query-gives
    "query/sum-of-money",                          // x-hn-refine query-gives
    "query/today-for-a-text",                      // x-hn-refine query-gives
    "query/today-too-far",                         // integer maximum
    "query/today-too-long-ago",                    // integer minimum
    "query/too-many-conditions",                   // maxItems
    "query/too-many-fields",                       // maxItems
    "query/too-many-totals",                       // x-hn-refine query-gives
    "query/total-called-rows",                     // x-hn-refine query-gives
    "query/trust-as-field",                        // x-hn-refine query-gives
    "solve-request/fixed-block-after-the-horizon", // x-hn-refine solve-request-references
    "solve-request/gap-names-a-task-twice",        // x-hn-refine solve-request-references
    "solve-request/gap-of-one-task",               // minItems
    "solve-request/horizon-too-long",              // integer maximum
    "solve-request/id-used-twice",                 // x-hn-refine solve-request-references
    "solve-request/negative-seed",                 // integer minimum 0
    "solve-request/negative-start",                // integer minimum 0
    "solve-request/no-tasks",                      // minItems
    "solve-request/no-window",                     // minItems
    "solve-request/priority-too-high",             // integer maximum
    "solve-request/rule-names-no-task",            // x-hn-refine solve-request-references
    "solve-request/task-before-itself",            // x-hn-refine solve-request-references
    "solve-request/window-after-the-horizon",      // x-hn-refine solve-request-references
    "solve-result/conflict-names-one-twice",       // x-hn-refine solve-result-ids
    "solve-result/empty-conflict",                 // minItems
    "solve-result/placed-and-unplaced",            // x-hn-refine solve-result-ids
    "solve-result/placed-twice",                   // x-hn-refine solve-result-ids
    "surface/no-components",                       // minItems
    "surface/too-many-components",                 // maxItems
    "surface-component/no-children",               // minItems
    "surface-component/progress-of-zero",          // number exclusiveMinimum
    "surface-component/too-many-children",         // maxItems
    "surface-component/too-many-rows",             // integer maximum
    "tool-args-ask-user/five-choices",             // maxItems
    "tool-args-ask-user/one-choice",               // minItems
    "tool-args-propose/record-changed-twice",      // x-hn-refine proposal-changes
    "tool-args-propose/unknown-field",             // x-hn-refine proposal-fields
    "tool-args-query/field-of-another-type",       // x-hn-refine tool-args-query-fields
    "tool-args-query/limit-too-high",              // integer maximum
    "tool-args-query/op-not-for-kind",             // x-hn-refine tool-args-query-fields
    "tool-args-query/order-by-ref",                // x-hn-refine tool-args-query-fields
    "tool-args-query/order-by-unknown-field",      // x-hn-refine tool-args-query-fields
    "tool-args-query/prototype-as-field",          // x-hn-refine tool-args-query-fields
    "tool-args-query/sql-as-field",                // x-hn-refine tool-args-query-fields
    "tool-args-query/too-many-conditions",         // maxItems
    "tool-args-query/trust-as-field",              // x-hn-refine tool-args-query-fields
    "tool-args-query/wrong-value-kind",            // x-hn-refine tool-args-query-fields
    "tool-args-solve/between-backwards",           // x-hn-refine tool-args-solve-references
    "tool-args-solve/between-outside-window",      // x-hn-refine tool-args-solve-references
    "tool-args-solve/empty-between",               // minItems
    "tool-args-solve/end-before-start",            // x-hn-refine tool-args-solve-references
    "tool-args-solve/fixed-twice",                 // x-hn-refine tool-args-solve-references
    "tool-args-solve/gap-names-a-task-twice",      // x-hn-refine tool-args-solve-references
    "tool-args-solve/gap-of-one-task",             // minItems
    "tool-args-solve/length-too-high",             // integer maximum
    "tool-args-solve/no-tasks",                    // minItems
    "tool-args-solve/priority-too-high",           // integer maximum
    "tool-args-solve/rule-names-fixed-record",     // x-hn-refine tool-args-solve-references
    "tool-args-solve/rule-names-unknown-task",     // x-hn-refine tool-args-solve-references
    "tool-args-solve/task-also-fixed",             // x-hn-refine tool-args-solve-references
    "tool-args-solve/task-before-itself",          // x-hn-refine tool-args-solve-references
    "tool-args-solve/task-twice",                  // x-hn-refine tool-args-solve-references
    "tool-args-solve/too-many-between",            // maxItems
    "tool-args-solve/too-many-fixed",              // maxItems
    "tool-args-solve/too-many-rules",              // maxItems
    "tool-args-solve/too-many-tasks",              // maxItems
    "tool-args-solve/window-too-long",             // x-hn-refine tool-args-solve-references
    "trait-actionable/negative-effort",            // minimum
    "trait-located/lat-out-of-range",              // number minimum/maximum
    "trait-located/lon-out-of-range",              // number minimum/maximum
    "ui-catalog-entry/no-states",                  // minItems
];

#[test]
fn every_invalid_fixture_is_rejected_except_known_typify_gaps() {
    let mut accepted = Vec::new();
    for id in SPEC_IDS {
        for path in cases(&fixtures_dir().join(id), "invalid") {
            if parse(id, &read(&path)).is_ok() {
                let case = path
                    .file_stem()
                    .and_then(|n| n.to_str())
                    .unwrap_or_default();
                accepted.push(format!("{id}/{case}"));
            }
        }
    }
    let unexpected: Vec<&String> = accepted
        .iter()
        .filter(|c| !KNOWN_TYPIFY_GAPS.contains(&c.as_str()))
        .collect();
    let fixed: Vec<&&str> = KNOWN_TYPIFY_GAPS
        .iter()
        .filter(|g| !accepted.iter().any(|c| c == *g))
        .collect();
    assert!(
        unexpected.is_empty(),
        "invalid fixtures accepted by the generated types: {unexpected:?}"
    );
    assert!(
        fixed.is_empty(),
        "now rejected; remove from KNOWN_TYPIFY_GAPS: {fixed:?}"
    );
}

#[test]
fn c_21_the_type_of_a_providers_key_never_prints_it() {
    use hn_specs::generated::local_request::LocalRequest;
    let path = latest_version_dir(&fixtures_dir().join("local-request"))
        .expect("local-request fixtures")
        .join("valid/setup-apply-new-key.json");
    let text = read(&path);
    let request: LocalRequest = serde_json::from_str(&text).expect("a valid fixture");
    let LocalRequest::SetupApply { params, .. } = &request else {
        panic!("not a setup.apply");
    };
    let key = params.key.as_ref().expect("a key");
    assert!(text.contains(key.as_str()));
    let printed = format!("{request:?} {params:?} {key:?} {key}");
    assert!(!printed.contains(key.as_str()), "{printed}");
    assert!(printed.contains("[redacted]"), "{printed}");
    // It is still sent.
    let sent = serde_json::to_string(&request).expect("serializes");
    assert!(sent.contains(key.as_str()));
}

#[test]
fn c_21_the_types_of_a_connectors_secrets_never_print_them() {
    use hn_specs::generated::local_request::LocalRequest;
    let dir = latest_version_dir(&fixtures_dir().join("local-request"))
        .expect("local-request fixtures")
        .join("valid");
    for (file, secret) in [
        ("connector-preview-stdio", "synthetic-token-not-real"),
        ("connector-apply-add", "synthetic-token-not-real"),
        (
            "connector-sign-in-client",
            "synthetic-client-secret-not-real",
        ),
    ] {
        let text = read(&dir.join(format!("{file}.json")));
        let request: LocalRequest = serde_json::from_str(&text).expect("a valid fixture");
        let printed = format!("{request:?}");
        assert!(!printed.contains(secret), "{printed}");
        assert!(printed.contains("[redacted]"), "{printed}");
        // It is still sent.
        let sent = serde_json::to_string(&request).expect("serializes");
        assert!(sent.contains(secret));
    }
}
