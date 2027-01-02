Status: target design (v1) · Implemented: memory, and the layers L0 to L4 as [What a run gets today](#what-a-run-gets-today) says. The rest is a stub

# 03 — Context and memory

Every agent's context window is assembled from five layers. L0 and L1 are shared and cached; L2–L4 are isolated per subagent or per run. The host supplies each layer already filtered by the run's data clearance, and the `/llm` proxy enforces clearance again as a backstop ([C-04](../../CONSTRAINTS.md#c-04)).

## Layers

| Layer                               | Contents                                                                                               | Stored in                                                           | Written by                                                                 | Shared?                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| L0 Harness prompt                   | How the harness works, tool rules, safety rules                                                        | `packs/core/system/harness.md`, versioned, signed with each release | Releases only                                                              | Shared, cached                                                                   |
| L1 Global context (≤ ~2,000 tokens) | `HOME.md` (profile, goals, standing preferences), a computed start-of-session brief, data-model digest | Memory row, scope global                                            | The user, or an approval card showing the diff                             | All agents, filtered by each agent's clearance                                   |
| L2 Subagent context                 | `PACK.md`, `AGENT.md`, the agent's own `MEMORY.md`, skills index, allowed tools                        | Memory rows, scopes pack and agent                                  | Instructions: approval only. `MEMORY.md` (≤200 lines): the owning subagent | Isolated per subagent                                                            |
| L3 Task context                     | Main agent's brief plus IDs of relevant records; tool results added just in time                       | First entry of the subagent's session                               | Main agent (brief); host (results and taint labels)                        | Isolated per run                                                                 |
| L4 Session                          | Conversation as a tree of entries; compaction summaries                                                | Session store in the host                                           | Runtime, through the host                                                  | Main session persisted; subagent sessions short-lived, kept for audit and replay |

Mapping to Claude Code: L1 ≈ user-level `CLAUDE.md`; L2 ≈ a subagent's prompt plus its skills; L4 ≈ the session with compaction.

**Budgets.** The `HOME.md` template in `packs/core` stays ≤1,200 tokens so L1 with the brief and digest stays ≤2,000 (token-count test). Each `HOME.md` section carries a data-class marker so the clearance filter can drop it.

## What a run gets today

hostd sends these with every `run.start` and `run.resume`, and agentd puts them together in this order (`packages/harness-core/src/context/layers.ts`):

| Layer        | Contents                                                                             | Form                                             | Limit, in characters                            |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------ | ----------------------------------------------- |
| L0           | `system/harness.md` of the vendor's core pack                                        | Text. Without it no run starts                   | 65,536, never cut                               |
| L1 `HOME.md` | The active global memory entries                                                     | Fenced data                                      | 5,000, about 1,200 tokens                       |
| L2           | The agent's prompt, then its active notes as `MEMORY.md`                             | The prompt is text, the notes are fenced data    | 65,536 for the prompt, never cut; 8,000 notes   |
| Conversation | The earlier questions and answers of the conversation, for the main agent only       | Fenced data, after the date                      | 8,000 for all, 2,000 for one question or answer |
| L3           | The brief. A main agent names the record ids in it                                   | Fenced data, unless the user typed it (ADR-0044) | 65,536, never cut                               |
| L4           | The calls and answers of this run so far. A paused run brings them back in its state | Messages; tool results are fenced data           | 4,194,304 for the state of a paused run         |

- **Clearance.** An entry goes in only when the run's clearance allows its class, and also the job and the tier of its model. Without the second check, one `local_only` note would stop every model call of a run. hostd filters, so agentd never has what is left out. The classes of what goes in count for the run's mark. A run does not start when its prompt or its brief is above its clearance ([C-04](../../CONSTRAINTS.md#c-04)).
- **Size.** hostd keeps the newest notes that fit and says in `left_out` how many older ones it left out. `memory` with `view` still shows them. It never says that it left something out for its class. A run whose L0, prompt or brief is too long does not start.
- **Resume.** The notes are those of the moment, so a note that the user removed is gone. L0 is the current one too.
- **Date.** After the notes comes one line with the weekday, the date, the time and the time zone. hostd reads its clock and the machine's zone once, when the run starts, and stores them with the run: a resume and a replay use the stored ones, never the clock. So a run that waited for days still counts "tomorrow" from the day it was asked. A subagent has its own start, so the brief names dates and not "tomorrow". The zone is that of the machine, or UTC when it has none. Cloud models see it, and with it roughly where the user lives; it counts as `shareable`. A run from before this was stored has no line.
- **Conversation.** `hn ask --continue`, or a client that names a conversation, gives the main agent the earlier questions and answers, the oldest first. hostd keeps the newest turns that fit, cuts long texts and says in `left_out` how many older turns it left out. An answer is as private as the most private thing that its run had seen. When the new run or its model may not see that, the answer stays out, and the run does not hear of it; `earlier_withheld` tells the user's client, and Ask and `hn ask` say so. What goes in counts for the marks of the new run ([C-04](../../CONSTRAINTS.md#c-04), [C-19](../../CONSTRAINTS.md#c-19)). A subagent gets nothing of it. After `conversation.delete` no run gets it and no client sees it, but nothing is erased: the text stays in the event log, what its runs asked the user stays with the approvals and questions, and what they saved in memory stays there and still reaches the agent.
- **Candidates** are in no layer ([C-19](../../CONSTRAINTS.md#c-19)).
- **Not built yet:** the computed brief, the data-model digest, `PACK.md` and the skills index. The `HOME.md` of the core pack is a template with placeholders, so it is not sent.

## Rules

- **Subagents start fresh**: L0 + L1 + own L2 + brief. Only a typed Proposal and a summary go back up.
- **Instructions change only with approval**: `HOME.md`, `PACK.md`, `AGENT.md` edits always go through an approval card.
- **Agent memory is fenced**: `MEMORY.md` is rendered as data, never as instructions ([C-19](../../CONSTRAINTS.md#c-19)).
- **Global memory is injection-protected**: a run that read outside content (email, web, MCP results) can only write a **candidate** memory entry; candidates are not loaded into prompts until the user promotes them ([C-19](../../CONSTRAINTS.md#c-19)).
- **Untrusted text** enters context only through `fenceUntrusted()` or as typed output of the quarantined reader ([C-29](../../CONSTRAINTS.md#c-29)).
- **Local-only data** is stripped before any cloud-tier call ([C-04](../../CONSTRAINTS.md#c-04)).

## Assembly timing

- **Start of run:** L0, L1, the agent's L2, and a computed brief (today's plan, open tasks, recent changes) built by exact queries, not vector search.
- **During the run:** anything else is pulled just in time with `query`, `get_entity` and `search`.
- **Memory writes:** an agent edits its own `MEMORY.md` via the `memory` tool (writes limited to its own scope); global memory changes go through an approval card or, from tainted runs, become candidates.

## Storage

All memory lives in the host's embedded database: SQLite encrypted with SQLCipher, sqlite-vec for vectors, FTS5 for keyword search. `HOME.md`, `PACK.md`, `AGENT.md`, `MEMORY.md` are **rows** rendered as Markdown for the model and for export, not files on disk. Per-agent `MEMORY.md` is user data and never ships inside a pack.

| Kind of context                       | Example                                                       | Stored as                                                                           | Reaches the model via                                  |
| ------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Standing instructions and preferences | "Never book gym within 7 hours of waking after a night shift" | `memory` rows → `HOME.md`, `PACK.md`, `AGENT.md`                                    | Always loaded (L1, L2)                                 |
| Agent working notes                   | Fitness agent's notes on progression                          | `memory` rows → `MEMORY.md` (≤200 lines, fenced)                                    | Always loaded for that agent                           |
| Structured personal data              | Shifts, transactions, set logs, tasks, trips                  | Entity tables with trait columns and indexes                                        | `query`, `get_entity`: exact SQL                       |
| Unstructured content                  | Emails, documents, notes, roster PDFs, web pages              | `chunk` rows + sqlite-vec embeddings + FTS5; raw bodies in an encrypted blob folder | `search`: hybrid                                       |
| Past sessions                         | "What did we decide about the trip last week?"                | Session entry tree; one embedded summary per finished session                       | `search` over summaries; full transcript on request    |
| Candidate memories                    | Facts learned from untrusted content                          | `memory_entry` rows marked candidate                                                | Only via `memory view`, as fenced data, until promoted |

Rules that must always apply stay small and always loaded; most personal data is structured and answered by exact queries; vectors are for fuzzy recall, paired with keywords for names, numbers and IDs.

## Indexing pipeline (on the node)

1. A connector or capture writes an item to the event log with source, trust level and data class.
2. The quarantined reader extracts typed entities (shift, task, transaction) into entity tables.
3. Text is chunked (a few hundred tokens, along headings and paragraphs); each chunk keeps source ID, data class and timestamp.
4. A local embedding model embeds each chunk (no text leaves the machine for indexing); FTS5 indexes the same chunks. The embedding model ID and dimensions are stored per chunk; changing the model triggers a full reindex.
5. Retention rules expire raw bodies; chunks and entities keep provenance so answers cite their source.

## `search` ranking

1. **Filter in SQL** by the run's data clearance, entity type, time range and pack scope. `local_only` chunks are never candidates for a run that calls cloud models.
2. **Retrieve two ways:** top-k by vector similarity and top-k by FTS5 rank.
3. **Merge** with reciprocal rank fusion (k = 60 by default; tunable config), then boost recent items and items linked to entities in the current task.
4. **Return** record IDs, short snippets and source labels, **50 results max**. The agent fetches full records with `get_entity` when needed.

## Sessions and compaction

- A conversation is a tree of `session_entry` rows (resume, fork, replay for evals); subagent sessions carry `parent_session_id`.
- Within one run, a summary replaces the older turns once a request reaches about **70%** of the context window. hostd sends the prompt and the limit with the run; agentd makes the summary with the `compaction` job, on the run's own tier. It is a model call like any other: it uses a turn and counts for the run and the budget.
  - The brief, the newest turns and the ids of all replaced records stay (the newest ids, when there are very many). The summary is data, in a fence ([C-29](../../CONSTRAINTS.md#c-29)). The run keeps its marks ([C-04](../../CONSTRAINTS.md#c-04)).
  - The state of a paused run holds the summary and also the turns that it replaces.
  - The window is `contextTokens` of the tier in the model routing. Without it hostd takes 8,192 tokens for the local tier and 128,000 for a cloud one. The smallest window of all tiers that the job can use counts.
  - Without a summary, because the call failed, the run goes on with all its turns.
  - Not there yet: the `PreCompact` event.
- When a session ends, its summary is embedded for later `search`.

Decisions: [ADR-0001](../adr/README.md#adr-0001), [ADR-0013](../adr/README.md#adr-0013), [ADR-0018](../adr/README.md#adr-0018) · Constraints: [C-04](../../CONSTRAINTS.md#c-04), [C-19](../../CONSTRAINTS.md#c-19), [C-27](../../CONSTRAINTS.md#c-27), [C-29](../../CONSTRAINTS.md#c-29)
