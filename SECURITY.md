# Security policy

Home Node is pre-1.0 software maintained by one person. There is no bug bounty. Reports are still welcome and are handled in good faith.

## Report privately

Do not open a public issue, discussion or PR for a vulnerability.

1. Preferred: GitHub **Private Vulnerability Reporting** (repository Security tab, "Report a vulnerability").
2. Otherwise: email `security@<domain>` (placeholder until the project domain exists; use GitHub reporting until then).

Please include the version or commit, the platform, reproduction steps or a proof of concept, and the impact you observed. **Cite the constraint you believe is broken** (for example `C-07`) from [CONSTRAINTS.md](CONSTRAINTS.md). If no constraint fits, say so; that is itself a finding.

## What to expect

| Step                | Target                                                           |
| ------------------- | ---------------------------------------------------------------- |
| Acknowledgement     | within 5 business days                                           |
| Triage and severity | within 14 days                                                   |
| Fix or mitigation   | target 90 days, sooner for critical issues                       |
| Disclosure          | coordinated with you; credit by default unless you ask otherwise |

These are targets from a solo maintainer, not guarantees. If a deadline slips you will be told why.

## Supported versions

| Version                                                      | Supported |
| ------------------------------------------------------------ | --------- |
| `main` and the latest release (before v1.0)                  | yes       |
| From v1.0: current minor, and the previous minor for 90 days | yes       |
| Anything older                                               | no        |

## In scope (highest priority first)

- hn-jail escape, or a child process starting unjailed (C-06, C-07, C-08)
- agentd reaching tokens, the database or the keychain (C-01)
- Egress gateway bypass, SSRF, DNS rebinding (C-03)
- `local_only` data leaving the node (C-04)
- Approval or permission bypass or widening; run-scope forgery (C-10, C-11, C-12, C-13)
- Unsigned or downgraded update, forged sync bundle (C-22)
- Relay seeing plaintext; pairing or Noise handshake flaws (C-23)
- Code execution via packs, surfaces, MCP servers or imported skills (C-15, C-16, C-30)
- Prompt-injection paths that bypass fencing or quarantine (C-19, C-29)
- Secrets or user content in logs or telemetry (C-20, C-21, C-26)
- Supply chain weaknesses in this repository's build or CI (C-25)

## Out of scope

- Bugs in third-party MCP servers, skills or providers themselves
- Risk a user explicitly granted in a manifest or approval
- Root or administrator access on the machine running your own node
- Denial of service against your own install
- Social engineering of the maintainer or users
- Findings that need a compromised OS or kernel (see the attacker models in the threat model)

## Safe harbour

Good-faith research on installs you own is authorised. Do not access, change or retain other people's data. Test the hosted relay, if one exists, only with your own account and within its rate limits. We will not pursue legal action for research that follows these rules.

## Related documents

- [Threat model](docs/security/threat-model.md)
- [CONSTRAINTS.md](CONSTRAINTS.md)
- [Sandbox and egress architecture](docs/architecture/07-sandbox-and-egress.md)

This file is a sensitive path (`.github/sensitive-paths.txt`); changes need a Security review block.
