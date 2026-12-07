---
name: strata-memory
description: Bitemporal memory graph and provenance debugger for coding agents (Claude Code, Cursor, Windsurf, Gemini CLI, Codex, Antigravity).
---

# Strata Memory Protocol

Store, recall, trace, and quarantine project facts in `./strata.rl`.

## Workflow

1. **Recall before editing.** Before changing architecture, configs, auth, or API integrations, call `strata_recall(query=..., entity=...)` (optional `as_of` ISO-8601 UTC timestamp) to check active facts and where they came from.
2. **Remember with provenance.** After confirming a project convention, fixing a bug, or verifying system behavior, call `strata_remember(entity, slot, text, tool, source)` (optional `valid_from`):
   - `entity`: component or service name (for example, `"PaymentService"`).
   - `slot`: stable key holding one active fact at a time (for example, `"paymentservice/auth_mode"`). Writing to an existing slot supersedes the prior fact without deleting it.
   - `text`: concrete, self-contained statement of the fact.
   - `tool`: tool that produced the evidence (for example, `"Read"`, `"FetchUrl"`, `"Execute"`).
   - `source`: exact file path, URL, or command backing the claim (for example, `"docs/auth.md"`).
3. **Link decisions to facts.** When making a code or config change based on recalled facts, call `strata_record_decision(summary, fact_ids)` with the IDs of the facts you relied on.
4. **Trace and quarantine bad facts.** If a stored fact turns out to be stale or wrong, call `strata_trace(node_id)` to find its root `Episode` and every `Decision` that depended on it. Then call `strata_quarantine(target_id, reason)` to reject that episode, mark dependent decisions as poisoned, and restore the prior valid fact.

## CLI fallback

When MCP tools are not wired up, run the JSON CLI commands directly:

```bash
strata recall --entity PaymentService
strata remember --entity PaymentService --slot paymentservice/auth_mode --text "..." --tool Read --source docs/auth.md
strata decision --summary "..." --fact-id <fact_id>
strata trace <fact_or_decision_id>
strata quarantine <fact_or_episode_id> --reason "..."
```
