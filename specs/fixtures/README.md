# specs/fixtures

Golden fixtures for specs. Reference packs live in `packs/` subfolders (written separately) and are never bundled; they are installed only by explicit dev or user action. No real PII (C-28).

Spec fixtures live in `<spec>/v<N>/{valid,invalid}/*.json`, one dir per spec in `specs/dist`. Every invalid case `<x>.json` has an `<x>.expect.json` sibling naming the Zod issue (`code`, `path`, optional `refine`) it must fail with; valid cases have none. The TypeScript (`packages/validate`) and Rust (`crates/hn-specs`) conformance tests run every case of a spec's latest version; older versions stay as upcaster inputs. `pnpm specs:check` runs `tools/spec-lint`, which enforces this layout and allows only reserved domains (`example.com`, `.test`, ...) in e-mail addresses and URLs.

`tool-names/` is a flat valid/invalid list of names read only by the C-14 grammar tests (WS01-P0-06); it is not a spec dir.
