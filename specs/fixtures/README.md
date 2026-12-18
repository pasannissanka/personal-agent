# specs/fixtures

Golden fixtures for specs. Reference packs live in `packs/` subfolders (written separately) and are never bundled; they are installed only by explicit dev or user action. No real PII (C-28).

`tool-names/` is a flat valid/invalid list read only by the TypeScript tests (WS01-P0-06). WS01-P0-05 moves spec fixtures to a per-version `<spec>/v<N>/{valid,invalid}/` layout for the TS and Rust conformance harness; new specs should use that layout, not copy this one.
