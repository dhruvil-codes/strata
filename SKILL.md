---
name: strata-memory
description: Bitemporal memory graph and provenance debugger for coding agents (Claude Code, Cursor, Windsurf, Gemini CLI, Codex, Antigravity).
---

# Strata Memory Protocol

Use Strata to store, recall, trace, and quarantine project facts in the local `./strata.rl` graph.

## When to call each tool

1. **Before changing architecture, configs, auth, or API integrations**, call `strata_recall(query=..., entity=...)` to inspect active facts and their provenance.
2. **After discovering a project convention, fixing a bug, or confirming a system behavior**, call `strata_remember(entity, slot, text, tool, source)` with:
   - `entity`: canonical component/service name (e.g., `"PaymentService"`).
   - `slot`: stable key holding one active fact at a time (e.g., `"paymentservice/auth_mode"`).
   - `text`: clear, self-contained fact statement.
   - `tool`: the tool that produced the evidence (e.g., `"Read"`, `"FetchUrl"`, `"Execute"`).
   - `source`: exact file path, URL, or command that backs the fact (e.g., `"docs/auth.md"`).
3. **When making a concrete code or config change based on recalled facts**, call `strata_record_decision(summary, fact_ids)` with the IDs of the facts you relied on.
4. **When a remembered fact turns out to be stale, wrong, or misleading**, call `strata_trace(node_id)` to see the root `Episode` and every `Decision` affected, then call `strata_quarantine(target_id, reason)` to reject the bad episode, flag poisoned decisions, and restore the prior valid fact.

## CLI equivalents

If MCP tools are unavailable, use the JSON CLI directly:

- `strata recall --entity PaymentService`
- `strata remember --entity PaymentService --slot paymentservice/auth_mode --text "..." --tool Read --source docs/auth.md`
- `strata trace <fact_or_decision_id>`
- `strata quarantine <fact_or_episode_id> --reason "..."`
