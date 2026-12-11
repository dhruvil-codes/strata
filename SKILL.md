---
name: strata-memory
description: Bitemporal memory graph and provenance debugger for coding agents (Claude Code, Codex, Cursor, Factory Droid, Windsurf, Gemini CLI, Antigravity).
---

# Strata Memory Protocol

Store, recall, trace, and quarantine project facts in `./strata.rl` for Claude Code, Codex, Cursor, Factory Droid, Windsurf, Gemini CLI, and Antigravity.

## Workflow

1. **Load context before editing.** At the start of a task or before changing architecture, configs, auth, or APIs, call `strata_context(query=..., entity=...)` (for a compact project briefing) or `strata_recall(query=..., entity=...)` (optional `as_of` ISO-8601 UTC timestamp) to check active memories and where they came from.
2. **Batch multiple memories in one call.** When recording two or more facts or facts with linked decisions, prefer `strata_remember_batch(facts, decisions=...)` (or `strata batch`). It writes everything in a single fast transaction, deduplicates shared sources, and lets decisions link via `fact_refs` or `fact_slots`.
3. **Remember single facts with provenance.** For one-off facts, call `strata_remember(entity, slot, text, tool, source)` (optional `valid_from`):
   - `entity`: component or service name (for example, `"PaymentService"`).
   - `slot`: stable key holding one current memory at a time (for example, `"paymentservice/auth_mode"`). Writing to an existing slot supersedes the prior version without deleting it.
   - `text`: concrete, self-contained statement of the fact.
   - `tool`: tool that produced the evidence (for example, `"Read"`, `"FetchUrl"`, `"Execute"`).
   - `source`: exact file path, URL, or command backing the claim (for example, `"docs/auth.md"`).
4. **Link code decisions to memories.** When making a code or config change based on recalled memories, call `strata_record_decision(summary, fact_ids)` (or pass `decisions` inside `strata_remember_batch`).
5. **Surface source conflicts and ask the user.** Whenever `strata_remember`, `strata_remember_batch`, or `strata_conflicts()` returns a conflict (a slot superseded by a different source or tool), do **not** silently quarantine either source. Show the user both sources and claims in plain English and ask which one to trust (for example: `"docs/auth.md says OAuth2; oldblog.dev (2023) says API key. Block oldblog.dev?"`). Only call `strata_quarantine(target_id, reason)` after the user confirms (or if the user has already instructed you to auto-block bad sources).
6. **Trace and quarantine bad memories.** When a stored fact is confirmed stale or wrong, call `strata_trace(node_id)` to inspect its root source, version chain, and hop-by-hop blast radius, then call `strata_quarantine(target_id, reason)` to reject that source, flag affected decisions, and restore the prior valid version.
7. **Report back in plain English.** When summarizing saved or recalled memories for the user, group points by component in plain English. Do not dump raw internal IDs (`fact_xxxx`, `ep_xxxx`, `dec_xxxx`) unless the user specifically asks for them.

## CLI fallback

When MCP tools are not wired up, run the CLI directly (auto-outputs JSON when piped, or pass `--json` / `--pretty`):

```bash
strata status
strata context
strata recall --entity PaymentService
strata conflicts
strata batch --file memories.json
strata remember --entity PaymentService --slot paymentservice/auth_mode --text "..." --tool Read --source docs/auth.md
strata decision --summary "..." --fact-id <fact_id>
strata trace <fact_or_decision_id>
strata quarantine <fact_or_episode_id> --reason "..."
```
