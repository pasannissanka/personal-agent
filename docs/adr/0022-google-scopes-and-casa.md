---

id: ADR-0022
title: Keep restricted Google scopes off the vendor OAuth client in v1
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Overview doc › Google and Microsoft access (CASA strategy); Decision log (Restricted Google scopes, Gmail and finance text)
supersedes: []
constraints: [C-04]
tags: [integrations, google, compliance]
---

# ADR-0022: Keep restricted Google scopes off the vendor OAuth client in v1

## Context

Google requires an annual CASA security assessment when an app can access restricted-scope data "from or through a third-party server", and lists no on-device exception. Gmail and full Drive are restricted scopes. Gmail and finance text also carry Limited Use and prompt-injection risk.

## Decision

Restricted scopes never sit on the vendor's OAuth client in v1.

| Source                     | Mechanism                    | OAuth client                                | Annual CASA       |
| -------------------------- | ---------------------------- | ------------------------------------------- | ----------------- |
| Google Calendar            | API, sensitive scope         | Vendor's verified client                    | No                |
| Drive (roster, statements) | `drive.file` + Google Picker | Vendor's verified client                    | No                |
| Gmail (opt-in)             | API, read-only               | The user's own Personal-mode Google project | No (personal use) |
| Gmail for everyone         | API, read-only               | Vendor's client                             | Yes (v2)          |

- Gmail and finance text are `local_only` and never leave the node (C-04); they are read by the local quarantined reader.

## Options considered

| Option                                                                                  | Pros                    | Cons                                 | Why not        |
| --------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------ | -------------- |
| Avoid restricted scopes on the vendor client; Gmail via the user's own project (chosen) | No annual CASA in v1    | Gmail setup is an advanced opt-in    | —              |
| Vendor client + CASA                                                                    | Easy Gmail for everyone | Annual audit cost and scope          | Deferred to v2 |
| No Gmail                                                                                | Simplest                | Loses booking and work email sources | Too limiting   |

## Consequences

- **Easier:** v1 ships without an audit.
- **Harder:** Calendar sensitive-scope verification needs a verified domain, privacy policy and demo video, with weeks of lead time ([procurement](../ops/procurement.md)).
- **Follow-up:** open questions on Personal-mode refresh-token lifetime (reported 7 days in Testing) and the User Data Policy wording on sending Calendar and Drive data to LLM providers.

## Revisit when

v2 schedules vendor-wide Gmail, or Google changes the Personal-mode token rules (scope valve: Gmail moves to v2).

## Links

[08-integrations](../architecture/08-integrations.md) · [privacy](../design/privacy.md) · [open questions](../plan/open-questions.md) · [ADR-0006](0006-host-is-only-mcp-client.md)
