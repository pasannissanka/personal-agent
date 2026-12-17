# Procurement and lead-time checklist

Owner: WS10. Lead times are longer than phase 0, so these start early. Phase tags say when the item must be DONE; "Day 1" items start on day 1. Tick items and note the date and owner here.

- [ ] **Day 1, decision: publish as an individual or a registered company.** Decides Apple enrolment (an organization needs a D-U-N-S number, which takes weeks), Windows certificate type (OV needs an organization; an individual gets IV), and Play testing rules (new personal accounts must run a closed test with 12 testers for 14 days before production).
- [ ] **Day 1:** name and trademark check for "Home Node"; buy the domain, DNS on Cloudflare; set up `security@` (SECURITY.md) and a privacy-policy URL (stores and Google OAuth require it).
- [ ] **Day 1:** Apple Developer Program (USD 99/yr): Developer ID Application certificate and an App Store Connect API key for notarytool.
- [ ] **Day 1:** Windows signing. Evaluate the SignPath Foundation (free for OSS; suits a public Apache-2.0 repo) against an OV/IV certificate on a cloud HSM (about USD 150-300/yr; keys must be HSM-held). Also open a Microsoft Store developer account for MSIX.
- [ ] **Week 1:** GitHub organization (not a personal repo); hardware-key 2FA on GitHub, Apple, Cloudflare, Google; Cloudflare account (Workers Paid when Durable Objects are needed) with API tokens scoped per Worker.
- [ ] **Week 3:** generate the Tauri updater minisign key offline; keep 2 encrypted backups plus a password-manager copy; record locations in `signing-keys.md`.
- [ ] **By P3:** Google Play Console (USD 25) with identity verification. Open an internal/closed testing track as soon as the Android shell runs so the 12-tester, 14-day clock ends before P6. Also: notification-listener declaration, Expo/EAS account, Firebase (FCM), APNs key.
- [ ] **By P3 (needed in P5):** Google Cloud project and OAuth consent-screen verification for the Calendar sensitive scope (ADR-0022). Needs the verified domain, privacy policy and a demo video; takes weeks.
- [ ] **P6 (short lead time):** Sentry (OSS plan) with a `beforeSend` that strips all text.

## Repo-side setup (Day 1, after the first push)

- [ ] `pnpm gh:bootstrap` (dry run), review, then `node tools/gh-bootstrap/src/main.ts --apply --rulesets --start YYYY-MM-DD`
- [ ] Replace `OWNER` in `.github/CODEOWNERS` and `.github/ISSUE_TEMPLATE/config.yml`; regenerate CODEOWNERS with repo-guard
- [ ] Enable private vulnerability reporting, secret-scanning push protection, Dependabot alerts (no Dependabot PRs: Renovate)
- [ ] Install the Renovate GitHub App; confirm `renovate.json` validates
- [ ] Create the `release` environment with owner-only required reviewers
- [ ] Pin every `uses:` in `.github/workflows` by SHA (Renovate does it on its first PR)
- [ ] Create `pnpm-lock.yaml` (`pnpm install`) and commit it; CI then uses `--frozen-lockfile`
