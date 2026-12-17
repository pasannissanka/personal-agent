# Contributing to Home Node

Thanks for your interest. Home Node is **pre-alpha** and maintained by one person, so reviews are best-effort and the design is still moving. Read this page before opening a pull request.

## Before you start

- **Open an issue before any large PR** (new feature, refactor, anything touching more than a few files). Small fixes and doc corrections can go straight to a PR.
- Check [docs/plan/STATUS.md](docs/plan/STATUS.md) and [docs/workstreams/](docs/workstreams/) to see what is in flight and what a task card expects.
- Set up your machine with [docs/dev/](docs/dev/) and the quick start in the [README](README.md). Other how-tos are in [docs/guides/](docs/guides/).

## Sign-off (DCO)

Every commit must carry a `Signed-off-by` line certifying the [Developer Certificate of Origin](https://developercertificate.org/). Use:

```sh
git commit -s
```

CI checks this. There is no CLA. Background: [ADR-0030](docs/adr/0030-apache-license-public-repo-dco.md).

## Commits and pull requests

- **Conventional Commits**, scoped by package directory: `feat(host): ...`, `fix(hn-jail): ...`, `docs(adr): ...`, `chore(repo): ...`.
- One logical change per PR. Keep the PR template filled in.
- **Definition of Done** is in [AGENTS.md](AGENTS.md): `pnpm verify` is green, tests and docs are updated in the same PR, and [docs/plan/STATUS.md](docs/plan/STATUS.md) is updated when a task lands.

## AI-assisted contributions

AI-assisted PRs are welcome. Tick the disclosure checkbox in the PR template. You remain accountable for every line: you must understand it, have run it, and be able to defend it in review. Unreviewed generated output will be closed. Agents working in this repo follow [AGENTS.md](AGENTS.md).

## When an ADR is required

Write an ADR (copy [docs/adr/0000-template.md](docs/adr/0000-template.md), next number, update the index) when a change:

- adds or removes a trust boundary, process, or runtime dependency in `apps/host`;
- changes a contract in `specs/` or a wire format;
- adds, relaxes or removes an invariant in [CONSTRAINTS.md](CONSTRAINTS.md);
- picks one option over a real alternative that a future reader would ask about.

Existing decisions: [docs/adr/README.md](docs/adr/README.md).

## Security-sensitive paths

Paths listed in `.github/sensitive-paths.txt` (sandbox, egress, vault, permissions, signing, and similar) need a completed **"Security review"** block in the PR description. CI fails without it, and owners are generated from the same list. Never include secrets, real user data or private keys in a PR, issue or fixture. Vulnerabilities go to [SECURITY.md](SECURITY.md), not public issues.

## Conduct

Participation is covered by the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

By contributing you agree your work is licensed under [Apache-2.0](LICENSE).
