# Strata Benchmark Results

- **Run timestamp (UTC)**: `2026-12-11T14:58:04.335676Z`
- **Corpus**: `40` real breaking changes across `20` software ecosystems (`38` distinct stale doc sources, `80` stale-backed decisions, `10` unrelated healthy facts, `10` healthy decisions)
- **Methodology**: Deterministic, offline, no LLMs or API keys. Day 1 seeds verified current docs; Day 2 poisons slots from verified older/deprecated doc URLs; Day 3 records downstream code decisions; remediation then quarantines/deletes the bad sources.

## 1. Poisoning, Remediation & Time-Travel Comparison

| Metric | Strata (bitemporal graph) | Latest-Write-Wins KV | Append-Only BM25 (no time/provenance) |
| --- | ---: | ---: | ---: |
| Stale-answer rate before remediation (now) | 100.0% (40/40) | 100.0% (40/40) | 57.5% (23/40) |
| Conflicting versions in top-5 before remediation | 0.0% (slot-scoped) | 0.0% (overwritten) | 100.0% (40/40) |
| Time-travel accuracy (`as_of` before poisoning) | 100.0% (40/40) | 0.0% (history lost) | N/A (no timestamps) |
| Remediation effort | 38 `quarantine()` calls (1.0/bad source) | 40 manual deletes + external re-ingest | 40 manual doc deletes |
| Correct-answer restore rate after remediation | 100.0% (40/40) | 0.0% (overwritten) | 100.0% (after manual deletes) |
| Stale-answer rate after remediation | 0.0% | 0.0% (empty slots) | 0.0% (after manual deletes) |
| Poisoned decisions flagged (Precision / Recall) | 100.0% / 100.0% (80/80 TP, 0 FP) | N/A / 0.0% | N/A / 0.0% |
| Collateral damage (unrelated facts / decisions altered) | 0 / 0 | 0 / 0 | 0 / 0 |

Bitemporal truth vs. belief check at `2025-06-01T00:00:00Z` (after breaking changes took effect in the real world, before Day 1 ingestion): `truth` mode returns **40/40** facts; `belief` mode returns **0** facts.

## 2. Global Recall Quality (No Entity Filter, 50 Active Facts)

| Query Type | Queries | Strata hit@1 | Strata hit@5 | Append-Only BM25 hit@1 | Append-Only BM25 hit@5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `exact` | 40 | 100.0% (40/40) | 100.0% (40/40) | 100.0% (40/40) | 100.0% (40/40) |
| `paraphrase` | 40 | 70.0% (28/40) | 97.5% (39/40) | 82.5% (33/40) | 95.0% (38/40) |
| `typo` | 40 | 97.5% (39/40) | 100.0% (40/40) | 80.0% (32/40) | 92.5% (37/40) |

_Note: Recall quality reflects the current `StrataStore.recall()` implementation on global queries without an `entity` hint. Strata recall is hybrid: Relate FULLTEXT + VECTOR `SEARCH` fused with reciprocal rank fusion. The vector side uses a local hashed embedding (no model), which is why paraphrase hit@1 trails BM25._

## 3. Scale & Latency (200 Entities, Batch Size 250)

| Scale | File Size | Ingest Throughput | `remember_batch` p50 / p95 | `recall` (entity) p50 / p95 | `recall` (global) p50 / p95 | `trace` p50 / p95 | `quarantine` p50 / p95 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5,000 facts | 13.93 MiB | 182.3 facts/s | 1383.1 / 1504.6 ms | 10.6 / 15.1 ms | 26.3 / 53.5 ms | 76.3 / 88.9 ms | 334.2 / 377.3 ms |
| 20,000 facts | 54.00 MiB | 156.3 facts/s | 1524.8 / 2257.0 ms | 21.7 / 35.0 ms | 49.2 / 112.9 ms | 457.0 / 560.2 ms | 337.7 / 684.4 ms |
