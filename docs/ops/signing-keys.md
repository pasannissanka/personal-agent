# Signing keys

Owner: WS10. This file records WHERE keys and credentials live and who can recover them. It never contains key material (C-21).

**Losing the Tauri updater minisign key strands every installed node**: nodes only accept updates signed by it (C-22). Treat it as the most valuable secret in the project.

## Inventory (fill in at generation; keep this table current)

| Key / credential                                       | Purpose                            | Generated                              | Primary home                                           | Backups                                                            | Rotation                                                                                |
| ------------------------------------------------------ | ---------------------------------- | -------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Tauri updater minisign private key                     | Signs update manifests and bundles | P0 week 3 (offline)                    | TODO                                                   | 2 encrypted offline copies + password-manager copy: TODO locations | Plan: key rotation needs a release signed by the old key that embeds the new public key |
| Updater public key                                     | Embedded in the app                | with the private key                   | repo (`tauri.conf.json`, P2)                           | n/a                                                                | with rotation                                                                           |
| Apple Developer ID Application cert                    | codesign macOS binaries            | at enrolment                           | Keychain on a build Mac / `release` environment secret | TODO                                                               | annual                                                                                  |
| App Store Connect API key                              | notarytool                         | at enrolment                           | `release` environment secret                           | TODO                                                               | on compromise                                                                           |
| Windows signing (SignPath Foundation or HSM-held cert) | Authenticode                       | after the decision in `procurement.md` | provider (keys HSM-held)                               | provider                                                           | per provider                                                                            |
| Cloudflare API tokens                                  | Deploy relay Workers               | P3                                     | `release` environment secret                           | n/a                                                                | scoped per Worker; rotate yearly                                                        |
| Expo / EAS token                                       | Mobile builds                      | P3                                     | `release` environment secret                           | n/a                                                                | rotate yearly                                                                           |
| Android upload key                                     | Play uploads                       | P6                                     | Play App Signing + offline backup: TODO                | TODO                                                               | per Play policy                                                                         |

## Rules

1. Generate the updater key offline on a trusted machine. Never in CI, never in a cloud IDE or agent session.
2. Hardware-key 2FA on GitHub, Apple, Cloudflare, Google. Recovery codes stored offline.
3. CI secrets exist only in the `release` environment (owner approval required). No repo-level signing secrets.
4. gitleaks runs on every push and PR (job `secrets`); `.gitignore` excludes `*.key *.pem *.p12`.
5. Restore drill: once before v1.0, decrypt a backup on a clean machine and sign a throwaway manifest. Record the date here.

## Switch the updater on

Until then every build has the updater off: the key in `apps/desktop/src-tauri/tauri.conf.json` is empty, and `tests/config.rs` checks that. The maintainer does this once, after rule 1:

1. Put the **public** key into `plugins.updater.pubkey`, and the https addresses into `endpoints`. In `tests/config.rs`, the check of `is_on` becomes `Ok(true)`. No other setting may be added: the app refuses to update itself with one (C-22).
2. Sign each finished installer with its version, as our build packs the `.deb` again after Tauri: `tauri signer sign --app-version <version> <file>`. Without `--app-version` every node refuses it.
3. The file at the address says `version`, and the `url` and `signature` for each target. The `url` must be https too.

4. Before users get it, update a real installation with it on Linux and on Windows, from the menu and while an agent works. No test does this yet, because it needs a signed release.

A session of an agent never makes, reads or asks for the private key. The tests make a key of their own and throw it away.

## If a key is compromised

Freeze the rollout, revoke at the provider (Apple, Cloudflare, SignPath), rotate secrets, publish a signed advisory through GitHub Security Advisories, and follow `rollback.md`. For the updater key, rotation is only possible while you still hold the old key; hence the backups.
