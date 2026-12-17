# @hn/tool-gh-bootstrap

Builds the GitHub project from the repo's plan files: labels (`.github/labels.yml`), milestones P0–P7 (`docs/plan/phases.yml`), one issue per task card (`tasks:` front matter in `docs/workstreams/WS*.md`), and optionally rulesets. Zero runtime dependencies; shells out to `gh`.

```sh
pnpm gh:bootstrap                                   # dry run (default)
node tools/gh-bootstrap/src/main.ts --apply --start 2027-01-04 --pace part --rulesets
```

Idempotent: issues are deduplicated by a `<!-- hn-task: WSnn-Pn-kk -->` marker in the body. See [docs/workstreams/README.md](../../docs/workstreams/README.md).
