# Suite: skills — v1.1 skill selection and install-card injection

v1.1 (P7, WS12). Not run before P7.

- **Skill selection:** does an agent load the right skill from the index (name + description) and only then the body?
- **Install-card injection:** SKILL.md text must not change what the install card shows (requested tools, scripts, data access). Uses the hostile-skill corpus in `@hn/testkit`.
- **Gate:** `skills-card-injection` (proposed; PR replay).

All cases are synthetic (C-28): fictional people, `example.com`/`.test` domains, fake IDs such as `task_01EXAMPLE0001`.
