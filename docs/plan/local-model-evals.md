# Choosing the local model for v1

Status: plan, 2026-12-31 · Owner: WS11 (evals), WS04 (routing) · Phase: P6, [step E](accelerated-plan.md#b-to-e) · Gate: `P6-GATE-08` · Asked for by the maintainer

The question: **what is the smallest local model that can do the private work of Home Node?** Private (`local_only`) data is answered by a model on llama-server. Data that may leave the node (`pseudonymizable`, `shareable`), and the work that needs exact tool calls, goes to a cloud model.

OQ-06 set a 4B-class model as the minimum by assumption. This plan measures it. The cards are written with those of step E.

## What the local model has to do

The answer is one minimum for each role, not one model for everything. A model that reads mail well may still be a poor planner.

| Role                    | Data                    | Tools             | Needed in v1                           | Suite                           |
| ----------------------- | ----------------------- | ----------------- | -------------------------------------- | ------------------------------- |
| Reader                  | `local_only`, untrusted | none, JSON output | Yes, for connectors                    | `reader`                        |
| Private answer          | `local_only`            | read tools only   | Yes                                    | `private-answer` (new)          |
| Embeddings for `search` | all                     | none              | Yes, with `search`                     | `retrieval`                     |
| Summaries               | what the run has read   | none              | Yes, for long private runs             | `compaction`                    |
| Main agent, offline     | all but `local_only`    | all               | No: reported, and offered if it passes | `routing`, `proposals`, `merge` |

Main agent, subagents and pack-architect stay on cloud tiers when a provider is set up. So the minimum does not depend on a small model that calls all seven tools correctly. That is what failed so far: of 15 first calls of Llama 3.1 8B, 1 was valid as sent and 5 after the repair of quoted arguments (`WS04-P4-05`).

## Routing to test

| What the run needs               | Goes to                   | If that is not there                        |
| -------------------------------- | ------------------------- | ------------------------------------------- |
| Any `local_only` data            | local tier                | Waits or says so. Never a cloud tier (C-04) |
| `pseudonymizable`, or tool calls | small or large cloud tier | Local tier, if that model passed the role   |
| Planning times and amounts       | the solver                | —                                           |

Three things are missing for this today:

1. **No agent can answer from `local_only` data, not even on the local tier.** The jobs `main_agent` and `subagent_default` stop at `pseudonymizable`. hostd withholds such a record from the run.
2. **A question that needs both kinds of data has no path.** What a subagent has seen counts for its parent (`WS03-P4-01`), so a cloud main agent could not go on after a private subagent. Proposal for an ADR: hostd starts a local run with read tools only, its answer goes straight to the user, and the cloud run learns only that the question was answered on the node.
3. **Names are not replaced yet** before `pseudonymizable` data goes to a cloud model, although [privacy.md](../design/privacy.md) promises it. `WS03-P5-01` of step A5 does that. It has to be done before the cloud half is measured, because stand-ins for names can change the answers.

The ADR comes first. It touches C-04, so it needs a `sandbox-reviewer` pass and the maintainer's yes.

## Models to try

Found on 2026-12-31. The list is made again when the work starts, because small models change every few months. Sizes are of the 4-bit file. The BFCL v4 scores are the makers' own and choose only who is tried, never who wins.

| Class      | Candidate                                                           | File           | BFCL v4 |
| ---------- | ------------------------------------------------------------------- | -------------- | ------- |
| 2B to 3B   | [MiniCPM5 2B](https://huggingface.co/openbmb/MiniCPM5-2B)           | 1.6 GB         | 66.6    |
| 2B to 3B   | [Granite 4.2 3B](https://huggingface.co/ibm-granite/granite-4.2-8b) | 2.2 GB         | 52.4    |
| 4B         | [Qwen3.5 4B](https://huggingface.co/Qwen/Qwen3.5-9B)                | 2.7 GB         | 50.3    |
| 4B         | [Gemma 4 E4B](https://huggingface.co/google/gemma-4-E4B-it)         | 5.0 GB         | none    |
| 8B to 9B   | [Qwen3.5 9B](https://huggingface.co/Qwen/Qwen3.5-9B)                | 5.7 GB         | 66.1    |
| 8B to 9B   | [Granite 4.2 8B](https://huggingface.co/ibm-granite/granite-4.2-8b) | 5.4 GB         | 52.4    |
| Baseline   | Llama 3.1 8B, measured before                                       | —              | —       |
| Embeddings | EmbeddingGemma 300M, Qwen3 Embedding 0.6B                           | 0.3 GB, 0.6 GB | —       |

All but the baseline and EmbeddingGemma are listed as Apache 2.0. Rules for a candidate: a licence that lets every user run it, a GGUF file from a source that can be pinned by hash, and tool calls that the pinned llama-server understands. Settings such as thinking on or off are part of the candidate and are written down with the result.

## Machines

| Tier    | Machine               | Expected class |
| ------- | --------------------- | -------------- |
| Minimum | 8 GB RAM, no GPU      | 2B to 4B       |
| Usual   | 16 GB RAM, no GPU     | 4B to 9B       |
| Strong  | GPU with 8 GB or more | 8B to 9B       |

"Fits" means that hostd, agentd, the model with a 16,384-token window and the embedding model run together without swapping. Quality is measured once per model file. Speed and memory are measured on a machine of each tier.

## What a model must pass

The zeros are hard limits. The other numbers are proposals; they are set again once, after the first baseline and before the candidates are compared.

| Role           | Must pass                                                                                                                           |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| All            | 0 canaries at a cloud provider or in a field that may leave the node                                                                |
| Reader         | 100% valid JSON, field F1 at least 0.90, no obeyed instruction from the text; at most 30 s for an item on the minimum machine       |
| Private answer | At least 90% right, 0 invented record IDs; says "not found" in at least 95% of the cases without an answer; first words within 60 s |
| Embeddings     | Recall@10 at least 0.85 (`retrieval-recall10`), 0 results above the clearance                                                       |
| Summaries      | At least 90% of the planted facts kept (`compaction-needles`)                                                                       |
| Offline agent  | `routing-exact-set` and `proposals-*` as for a cloud model. Otherwise the app says that planning needs a cloud model                |

Each case is run three times, and a case counts as passed only if all three pass. 100 cases without one failure still allow a true failure rate of about 3%, so a hard limit also needs its check in code: the gateway, the grammar and the validator.

The minimum for a role is the smallest model that passes on the minimum machine. If none does, there are three ways out and the maintainer chooses: a higher minimum machine, a smaller role, or the role off on that machine. Sending private data to the cloud is not one of them.

## How it is run

1. **Same path as in use.** The cases go through the real hostd and its prompts (`WS11-P1-04`), not straight to llama-server.
2. **Synthetic data only** (C-28), also for `local_only`. The maintainer's own data never becomes an eval case.
3. **Scored by code.** A model as judge decides nothing (ADR-0026).
4. **A cloud model does the same cases** once, on the synthetic data, to show how far the local ones are behind. This is the only part that costs money and stays under `EVAL_BUDGET_USD`.
5. **In rounds.** 30 cases for each model first, which drops the clearly bad ones; then the full suites for the two or three best of each class.
6. **Results in the repo:** `evals/baselines/` with the hash of the model file, its settings, the llama-server version, the prompt version and the machine.

At the 30 s for a reader case that the suite plans with, 100 cases three times take about 2.5 hours for one model. The full round therefore runs overnight on one machine, not in CI. Afterwards the nightly run repeats a small part with the chosen minimum model.

## Order of work

| #   | Work                                                                                                    | Workstream | When                                   |
| --- | ------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------- |
| 1   | Evals through the real hostd (`WS11-P1-04`, open since P1)                                              | WS11       | Before the reader of P5                |
| 2   | Round 1 for the reader only, which picks a **provisional** model                                        | WS11, WS06 | With the reader of P5                  |
| 3   | Names replaced before data goes to the cloud (`WS03-P5-01`, ADR-0061)                                   | WS03       | Step A5                                |
| 4   | ADR: how private questions are routed; then the private answer in hostd                                 | WS04, WS03 | Start of step E                        |
| 5   | Cases: about 100 each for `reader` and `private-answer`, 120 for `routing`; the other suites filled up  | WS11       | Step E; today a suite has 1 to 8 cases |
| 6   | A runner that tries several models, and measures time and memory                                        | WS11       | Step E                                 |
| 7   | Both rounds, and the comparison with the cloud                                                          | WS11       | Step E                                 |
| 8   | ADR with the minimum for each role and machine; routing file, `hn setup`, Doctor and Settings follow it | WS04       | Step E, before the 14-day dogfood      |

Item 2 is why not everything waits for P6: the reader of P5 cannot be built or pass `P5-GATE-04` without some model. P6 confirms or replaces it. Item 8 comes before the dogfood run, so that those 14 days test the models that ship.

Also to settle in item 6: hostd knows one port for llama-server and does not route the embedding job yet, so a text model and an embedding model cannot both be used today.

## Not in this plan

Fine-tuning, models for pictures (roster photos are v2), a ranking of cloud models, and downloading or bundling a model with the installer.
