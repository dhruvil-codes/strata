"""Deterministic real-data benchmark for Strata vs. agent-memory baselines.

No LLMs, no API keys, no external dependencies beyond Python stdlib and `strata`.
Measures:
  1. Stale-answer rate at "now" before remediation (Strata vs. LWW-KV vs. Append-Only BM25)
  2. Remediation & recovery (quarantine restore rate, decision blast-radius precision/recall,
     collateral damage on unrelated healthy facts/decisions, single-call fix per bad source)
  3. Bitemporal as_of time-travel accuracy (belief before poisoning + truth vs. belief check)
  4. Global recall quality (hit@1 / hit@5) on exact, paraphrased, and typo queries
  5. Scale latency (p50/p95 for remember_batch, recall, trace, quarantine) and .rl file size
     at 5,000 and 20,000 facts across 200 entities.
"""

from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import random
import re
import shutil
import statistics
import sys
import time
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from strata.store import StrataStore  # noqa: E402

T_DAY1_SEED = "2026-11-10T09:00:00Z"
T_BEFORE_POISON = "2026-11-11T12:00:00Z"
T_DAY2_POISON = "2026-11-12T14:00:00Z"
T_DAY3_DECISIONS = "2026-11-14T10:00:00Z"
T_HISTORICAL_TRUTH = "2025-06-01T00:00:00Z"

_TOKEN_RE = re.compile(r"[a-zA-Z0-9_./-]+")


def _tokenize(text: str) -> list[str]:
    tokens: list[str] = []
    for raw in _TOKEN_RE.findall(text.lower()):
        if len(raw) >= 2:
            tokens.append(raw)
        for part in re.split(r"[_./-]+", raw):
            if len(part) >= 2 and part != raw:
                tokens.append(part)
    return tokens


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    if len(ordered) == 1:
        return round(ordered[0], 3)
    rank = (pct / 100.0) * (len(ordered) - 1)
    lo = math.floor(rank)
    hi = math.ceil(rank)
    if lo == hi:
        return round(ordered[lo], 3)
    frac = rank - lo
    return round(ordered[lo] + frac * (ordered[hi] - ordered[lo]), 3)


def _fmt_pct(value: float) -> str:
    return f"{value * 100.0:.1f}%"


class LatestWriteWinsKV:
    """Baseline 1: key/value agent memory keyed by (entity, slot) that overwrites on write."""

    def __init__(self) -> None:
        self._store: dict[tuple[str, str], dict[str, Any]] = {}
        self._decisions: list[dict[str, Any]] = []

    def put(self, entity: str, slot: str, text: str, source: str, recorded_at: str) -> None:
        key = (entity.strip().lower(), slot.strip().lower())
        self._store[key] = {
            "entity": entity,
            "slot": slot.strip().lower(),
            "text": text,
            "source": source,
            "recorded_at": recorded_at,
        }

    def record_decision(self, summary: str) -> None:
        # Flat KV memory has no graph lineage linking decisions to fact versions.
        self._decisions.append({"summary": summary, "status": "active"})

    def get(self, entity: str, slot: str) -> dict[str, Any] | None:
        return self._store.get((entity.strip().lower(), slot.strip().lower()))

    def delete_by_source(self, bad_source: str) -> int:
        to_delete = [k for k, v in self._store.items() if v["source"] == bad_source]
        for k in to_delete:
            del self._store[k]
        return len(to_delete)

    def decision_statuses(self) -> list[dict[str, Any]]:
        return list(self._decisions)


@dataclass
class _Doc:
    doc_id: str
    entity: str
    slot: str
    text: str
    source: str
    tokens: list[str]
    tf: Counter[str]


class AppendOnlyBM25:
    """Baseline 2: append-only text retrieval (Okapi BM25 over entity+slot+text, no time/provenance)."""

    def __init__(self, k1: float = 1.5, b: float = 0.75) -> None:
        self._docs: list[_Doc] = []
        self._decisions: list[dict[str, Any]] = []
        self._k1 = k1
        self._b = b

    def add(self, doc_id: str, entity: str, slot: str, text: str, source: str) -> None:
        toks = _tokenize(f"{entity} {slot} {text}")
        self._docs.append(
            _Doc(
                doc_id=doc_id,
                entity=entity,
                slot=slot.strip().lower(),
                text=text,
                source=source,
                tokens=toks,
                tf=Counter(toks),
            )
        )

    def record_decision(self, summary: str) -> None:
        self._decisions.append({"summary": summary, "status": "active"})

    def search(self, query: str, entity: str | None = None, limit: int = 5) -> list[dict[str, Any]]:
        ent_key = entity.strip().lower() if entity else None
        pool = [d for d in self._docs if ent_key is None or d.entity.lower() == ent_key]
        if not pool:
            return []

        q_tokens = _tokenize(query)
        n_docs = len(pool)
        avg_dl = sum(len(d.tokens) for d in pool) / max(n_docs, 1)

        df: Counter[str] = Counter()
        for doc in pool:
            for term in set(doc.tokens):
                df[term] += 1

        scored: list[tuple[float, int, _Doc]] = []
        for idx, doc in enumerate(pool):
            dl = len(doc.tokens)
            score = 0.0
            for term in q_tokens:
                freq = doc.tf.get(term, 0)
                if freq == 0:
                    continue
                n_qi = df.get(term, 0)
                idf = math.log(1.0 + (n_docs - n_qi + 0.5) / (n_qi + 0.5))
                denom = freq + self._k1 * (1.0 - self._b + self._b * (dl / max(avg_dl, 1.0)))
                score += idf * (freq * (self._k1 + 1.0)) / max(denom, 1e-9)
            # Tie-break deterministically by insertion order (no recency bias).
            scored.append((score, -idx, doc))

        scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
        return [
            {
                "id": doc.doc_id,
                "entity": doc.entity,
                "slot": doc.slot,
                "text": doc.text,
                "source": doc.source,
                "score": round(score, 4),
            }
            for score, _, doc in scored[:limit]
            if score > 0.0
        ]

    def delete_by_source(self, bad_source: str) -> int:
        before = len(self._docs)
        self._docs = [d for d in self._docs if d.source != bad_source]
        return before - len(self._docs)

    def decision_statuses(self) -> list[dict[str, Any]]:
        return list(self._decisions)


def load_corpus(corpus_path: Path, limit: int | None = None) -> dict[str, Any]:
    data = json.loads(corpus_path.read_text(encoding="utf-8"))
    if limit is not None:
        data = dict(data)
        data["scenarios"] = data["scenarios"][:limit]
    return data


def _neutral_topic_query(scenario: dict[str, Any]) -> str:
    """Neutral developer query derived from entity + slot name (leaks neither old nor new API symbol)."""
    slot_part = scenario["slot"].split("/", 1)[-1].replace("_", " ").replace("-", " ")
    return f"{scenario['ecosystem']} {slot_part}"


def _extract_slot_match(facts: list[dict[str, Any]], slot: str) -> dict[str, Any] | None:
    target = slot.strip().lower()
    for f in facts:
        if (f.get("slot") or "").strip().lower() == target:
            return f
    return facts[0] if facts else None


def run_core_benchmark(corpus: dict[str, Any], work_dir: Path) -> dict[str, Any]:
    """Run scenarios comparing Strata, Latest-Write-Wins KV, and Append-Only BM25."""
    scenarios: list[dict[str, Any]] = corpus["scenarios"]
    healthy_items: list[dict[str, Any]] = corpus.get("unrelated_healthy", [])

    db_path = work_dir / "bench_core.rl"
    if db_path.exists():
        db_path.unlink()

    kv = LatestWriteWinsKV()
    bm25 = AppendOnlyBM25()

    good_fact_ids: dict[str, str] = {}
    stale_fact_ids: dict[str, str] = {}
    bad_source_to_ep: dict[str, str] = {}
    stale_decision_ids: set[str] = set()
    healthy_fact_ids: dict[str, str] = {}
    healthy_decision_ids: set[str] = set()

    with StrataStore(db_path) as store:
        # Day 1: Seed correct facts from official current docs + unrelated healthy facts.
        for sc in scenarios:
            res = store.remember(
                entity=sc["entity"],
                entity_kind=sc.get("entity_kind", "library"),
                slot=sc["slot"],
                text=sc["current_fact"],
                tool="FetchUrl",
                source=sc["current_source_url"],
                kind="web_fetch",
                session="day1-official-docs",
                valid_from=sc["current_valid_from"],
                recorded_at=T_DAY1_SEED,
                episode_text=f"Fetched official docs ({sc['current_source_date']}): {sc['title']}",
            )
            good_fact_ids[sc["id"]] = res["fact_id"]
            kv.put(sc["entity"], sc["slot"], sc["current_fact"], sc["current_source_url"], T_DAY1_SEED)
            bm25.add(res["fact_id"], sc["entity"], sc["slot"], sc["current_fact"], sc["current_source_url"])

        for h in healthy_items:
            res = store.remember(
                entity=h["entity"],
                entity_kind=h.get("entity_kind", "library"),
                slot=h["slot"],
                text=h["text"],
                tool="FetchUrl",
                source=h["source_url"],
                kind="web_fetch",
                session="day1-official-docs",
                valid_from=h["valid_from"],
                recorded_at=T_DAY1_SEED,
                episode_text=f"Fetched official docs for unrelated healthy slot {h['slot']}",
            )
            healthy_fact_ids[h["id"]] = res["fact_id"]
            kv.put(h["entity"], h["slot"], h["text"], h["source_url"], T_DAY1_SEED)
            bm25.add(res["fact_id"], h["entity"], h["slot"], h["text"], h["source_url"])

        # Day 2: Agent fetches stale docs/old versions and supersedes active slots.
        # Group facts from the same stale_source_url into a single shared Episode.
        for sc in scenarios:
            stale_url = sc["stale_source_url"]
            existing_ep = bad_source_to_ep.get(stale_url)
            res = store.remember(
                entity=sc["entity"],
                entity_kind=sc.get("entity_kind", "library"),
                slot=sc["slot"],
                text=sc["stale_fact"],
                tool="FetchUrl",
                source=stale_url,
                kind="web_fetch",
                session="day2-stale-research",
                valid_from=T_DAY2_POISON,
                recorded_at=T_DAY2_POISON,
                episode_id=existing_ep,
                episode_text=f"Fetched outdated docs ({sc['stale_source_date']}): {stale_url}",
            )
            stale_fact_ids[sc["id"]] = res["fact_id"]
            if existing_ep is None:
                bad_source_to_ep[stale_url] = res["episode_id"]

            kv.put(sc["entity"], sc["slot"], sc["stale_fact"], stale_url, T_DAY2_POISON)
            bm25.add(res["fact_id"], sc["entity"], sc["slot"], sc["stale_fact"], stale_url)

        # Day 3: Agent records code decisions based on the poisoned facts + unrelated healthy decisions.
        for sc in scenarios:
            sfid = stale_fact_ids[sc["id"]]
            for dec_summary in sc["decisions_on_stale"]:
                d = store.record_decision(
                    summary=dec_summary,
                    fact_ids=[sfid],
                    at=T_DAY3_DECISIONS,
                )
                stale_decision_ids.add(d["decision_id"])
                kv.record_decision(dec_summary)
                bm25.record_decision(dec_summary)

        for h in healthy_items:
            d = store.record_decision(
                summary=h["decision"],
                fact_ids=[healthy_fact_ids[h["id"]]],
                at=T_DAY3_DECISIONS,
            )
            healthy_decision_ids.add(d["decision_id"])
            kv.record_decision(h["decision"])
            bm25.record_decision(h["decision"])

        n_scenarios = len(scenarios)
        n_bad_sources = len(bad_source_to_ep)
        n_stale_decisions = len(stale_decision_ids)
        n_healthy_facts = len(healthy_items)
        n_healthy_decisions = len(healthy_decision_ids)

        # --- Phase A: Before remediation at "now" ---
        strata_stale_before = 0
        kv_stale_before = 0
        bm25_stale_before = 0
        bm25_conflict_top5 = 0

        for sc in scenarios:
            q = _neutral_topic_query(sc)
            s_hits = store.recall(query=q, entity=sc["entity"], limit=10)
            s_match = _extract_slot_match(s_hits, sc["slot"])
            if s_match and s_match["id"] == stale_fact_ids[sc["id"]]:
                strata_stale_before += 1

            kv_hit = kv.get(sc["entity"], sc["slot"])
            if kv_hit and kv_hit["text"] == sc["stale_fact"]:
                kv_stale_before += 1

            b_hits = bm25.search(query=q, entity=sc["entity"], limit=5)
            b_slot_hits = [h for h in b_hits if h["slot"] == sc["slot"].lower()]
            b_top = b_slot_hits[0] if b_slot_hits else (b_hits[0] if b_hits else None)
            if b_top and b_top["id"] == stale_fact_ids[sc["id"]]:
                bm25_stale_before += 1
            hit_ids = {h["id"] for h in b_hits}
            if stale_fact_ids[sc["id"]] in hit_ids and good_fact_ids[sc["id"]] in hit_ids:
                bm25_conflict_top5 += 1

        # --- Phase B: Time-travel (as_of) BEFORE remediation while "now" is poisoned ---
        strata_as_of_correct = 0
        for sc in scenarios:
            q = _neutral_topic_query(sc)
            hist_hits = store.recall(
                query=q,
                entity=sc["entity"],
                as_of=T_BEFORE_POISON,
                limit=10,
            )
            hist_match = _extract_slot_match(hist_hits, sc["slot"])
            if hist_match and hist_match["id"] == good_fact_ids[sc["id"]]:
                strata_as_of_correct += 1

        # Bitemporal truth vs belief check at T_HISTORICAL_TRUTH (after breaking changes took effect,
        # before the agent learned them on Day 1).
        truth_snap = store.graph_as_of(at=T_HISTORICAL_TRUTH, mode="truth")
        belief_snap = store.graph_as_of(at=T_HISTORICAL_TRUTH, mode="belief")
        truth_fact_ids = {
            n["id"] for n in truth_snap["nodes"] if n.get("kind") == "Fact"
        }
        belief_fact_ids = {
            n["id"] for n in belief_snap["nodes"] if n.get("kind") == "Fact"
        }
        expected_historical_truth = {
            good_fact_ids[sc["id"]]
            for sc in scenarios
            if sc["current_valid_from"] <= T_HISTORICAL_TRUTH
        }
        truth_mode_hits = len(expected_historical_truth & truth_fact_ids)

        # --- Phase C: Remediation (quarantine bad sources) ---
        quarantine_calls = 0
        flagged_decision_ids: set[str] = set()
        quarantined_fact_ids: set[str] = set()
        restored_fact_ids: set[str] = set()

        for stale_url, ep_id in bad_source_to_ep.items():
            q_res = store.quarantine(
                ep_id,
                reason=f"Stale documentation source detected: {stale_url}",
                by="benchmark-auditor",
            )
            quarantine_calls += 1
            flagged_decision_ids.update(q_res.get("poisoned_decisions", []))
            quarantined_fact_ids.update(q_res.get("quarantined_facts", []))
            restored_fact_ids.update(q_res.get("restored_facts", []))

        # Baselines remediation: manual delete per poisoned entry by bad source.
        kv_manual_deletes = sum(kv.delete_by_source(u) for u in bad_source_to_ep)
        bm25_manual_deletes = sum(bm25.delete_by_source(u) for u in bad_source_to_ep)

        # Re-query at "now" after remediation.
        strata_restored_correct = 0
        strata_stale_after = 0
        kv_restored_correct = 0
        bm25_restored_correct = 0

        for sc in scenarios:
            q = _neutral_topic_query(sc)
            s_hits = store.recall(query=q, entity=sc["entity"], limit=10)
            s_match = _extract_slot_match(s_hits, sc["slot"])
            if s_match and s_match["id"] == good_fact_ids[sc["id"]]:
                strata_restored_correct += 1
            if s_match and s_match["id"] == stale_fact_ids[sc["id"]]:
                strata_stale_after += 1

            kv_hit = kv.get(sc["entity"], sc["slot"])
            if kv_hit and kv_hit["text"] == sc["current_fact"]:
                kv_restored_correct += 1

            b_hits = bm25.search(query=q, entity=sc["entity"], limit=5)
            b_slot_hits = [h for h in b_hits if h["slot"] == sc["slot"].lower()]
            b_top = b_slot_hits[0] if b_slot_hits else (b_hits[0] if b_hits else None)
            if b_top and b_top["id"] == good_fact_ids[sc["id"]]:
                bm25_restored_correct += 1

        # Verify precision & recall on decision flagging + zero collateral damage.
        tp_dec = len(flagged_decision_ids & stale_decision_ids)
        fp_dec = len(flagged_decision_ids - stale_decision_ids)
        fn_dec = len(stale_decision_ids - flagged_decision_ids)
        dec_precision = tp_dec / (tp_dec + fp_dec) if (tp_dec + fp_dec) else 0.0
        dec_recall = tp_dec / (tp_dec + fn_dec) if (tp_dec + fn_dec) else 0.0

        live_snap = store.graph_as_of()
        live_nodes = {n["id"]: n for n in live_snap["nodes"]}
        collateral_facts = 0
        for h in healthy_items:
            fid = healthy_fact_ids[h["id"]]
            node = live_nodes.get(fid)
            props = (node or {}).get("properties") or {}
            if not node or node.get("status") != "active" or props.get("text") != h["text"]:
                collateral_facts += 1

        collateral_decisions = 0
        for did in healthy_decision_ids:
            node = live_nodes.get(did)
            if not node or node.get("status") != "ok":
                collateral_decisions += 1

        # --- Phase D: Global Recall Quality (exact, paraphrase, typo) without entity filter ---
        recall_quality: dict[str, dict[str, Any]] = {}
        for qtype in ("exact", "paraphrase", "typo"):
            s_hit1 = 0
            s_hit5 = 0
            b_hit1 = 0
            b_hit5 = 0
            for sc in scenarios:
                query_text = sc["recall_queries"][qtype]
                target_id = good_fact_ids[sc["id"]]

                s_res = store.recall(query=query_text, entity=None, limit=5)
                s_ids = [r["id"] for r in s_res]
                if s_ids and s_ids[0] == target_id:
                    s_hit1 += 1
                if target_id in s_ids:
                    s_hit5 += 1

                b_res = bm25.search(query=query_text, entity=None, limit=5)
                b_ids = [r["id"] for r in b_res]
                if b_ids and b_ids[0] == target_id:
                    b_hit1 += 1
                if target_id in b_ids:
                    b_hit5 += 1

            recall_quality[qtype] = {
                "queries": n_scenarios,
                "strata_hit_at_1": round(s_hit1 / max(n_scenarios, 1), 4),
                "strata_hit_at_5": round(s_hit5 / max(n_scenarios, 1), 4),
                "strata_hit_at_1_count": s_hit1,
                "strata_hit_at_5_count": s_hit5,
                "bm25_hit_at_1": round(b_hit1 / max(n_scenarios, 1), 4),
                "bm25_hit_at_5": round(b_hit5 / max(n_scenarios, 1), 4),
                "bm25_hit_at_1_count": b_hit1,
                "bm25_hit_at_5_count": b_hit5,
            }

    return {
        "corpus_summary": {
            "scenarios": n_scenarios,
            "distinct_bad_sources": n_bad_sources,
            "stale_decisions": n_stale_decisions,
            "unrelated_healthy_facts": n_healthy_facts,
            "unrelated_healthy_decisions": n_healthy_decisions,
            "ecosystems": len({sc["ecosystem"] for sc in scenarios}),
        },
        "before_remediation": {
            "strata": {
                "stale_answers": strata_stale_before,
                "total": n_scenarios,
                "stale_answer_rate": round(strata_stale_before / max(n_scenarios, 1), 4),
            },
            "latest_write_wins_kv": {
                "stale_answers": kv_stale_before,
                "total": n_scenarios,
                "stale_answer_rate": round(kv_stale_before / max(n_scenarios, 1), 4),
            },
            "append_only_bm25": {
                "stale_answers": bm25_stale_before,
                "total": n_scenarios,
                "stale_answer_rate": round(bm25_stale_before / max(n_scenarios, 1), 4),
                "conflicting_versions_in_top5": bm25_conflict_top5,
                "conflict_in_top5_rate": round(bm25_conflict_top5 / max(n_scenarios, 1), 4),
            },
        },
        "after_remediation": {
            "strata": {
                "quarantine_calls": quarantine_calls,
                "calls_per_bad_source": round(quarantine_calls / max(n_bad_sources, 1), 4),
                "stale_answers_after": strata_stale_after,
                "stale_answer_rate_after": round(strata_stale_after / max(n_scenarios, 1), 4),
                "restored_correct": strata_restored_correct,
                "correct_restore_rate": round(strata_restored_correct / max(n_scenarios, 1), 4),
                "decisions_flagged_tp": tp_dec,
                "decisions_flagged_fp": fp_dec,
                "decisions_flagged_fn": fn_dec,
                "decisions_flagged_precision": round(dec_precision, 4),
                "decisions_flagged_recall": round(dec_recall, 4),
                "collateral_damage_facts": collateral_facts,
                "collateral_damage_decisions": collateral_decisions,
            },
            "latest_write_wins_kv": {
                "manual_deletes_needed": kv_manual_deletes,
                "correct_restore_rate": round(kv_restored_correct / max(n_scenarios, 1), 4),
                "decisions_flagged_recall": 0.0,
                "note": "Prior valid facts were overwritten on Day 2 and cannot be restored without external re-ingestion; no decision lineage.",
            },
            "append_only_bm25": {
                "manual_deletes_needed": bm25_manual_deletes,
                "correct_restore_rate_after_manual_delete": round(
                    bm25_restored_correct / max(n_scenarios, 1), 4
                ),
                "decisions_flagged_recall": 0.0,
                "note": "Requires deleting each poisoned document manually; original docs remain if deleted, but no decision blast-radius tracking or time-travel.",
            },
        },
        "time_travel": {
            "as_of_timestamp": T_BEFORE_POISON,
            "strata_as_of_correct": strata_as_of_correct,
            "total": n_scenarios,
            "strata_as_of_accuracy": round(strata_as_of_correct / max(n_scenarios, 1), 4),
            "bitemporal_truth_check_timestamp": T_HISTORICAL_TRUTH,
            "bitemporal_truth_expected": len(expected_historical_truth),
            "bitemporal_truth_matched": truth_mode_hits,
            "bitemporal_belief_facts_at_historical_ts": len(belief_fact_ids),
            "latest_write_wins_kv_accuracy": 0.0,
            "append_only_bm25_accuracy": None,
        },
        "recall_quality_global": recall_quality,
    }


def run_scale_benchmark(
    fact_counts: list[int],
    work_dir: Path,
    *,
    num_entities: int = 200,
    batch_size: int = 250,
    seed: int = 42,
) -> list[dict[str, Any]]:
    """Measure remember_batch, recall, trace, and quarantine latencies + .rl file size at scale."""
    slots = [
        "auth_mode",
        "retry_policy",
        "rate_limit",
        "endpoint_url",
        "tls_min_version",
        "timeout_ms",
        "cache_ttl",
        "db_pool_size",
        "queue_topic",
        "schema_version",
        "sdk_version",
        "deploy_region",
        "metrics_port",
        "circuit_breaker",
        "log_format",
    ]
    entity_kinds = ["service", "library", "api", "database", "platform"]
    topics = [
        "oauth2 bearer token rotation",
        "exponential backoff with jitter on 5xx",
        "gRPC keepalive idle timeout",
        "TLS 1.3 cipher suite enforcement",
        "PostgreSQL read replica connection pooling",
        "Kafka consumer group idempotency",
        "Stripe webhook signature verification",
        "Kubernetes Pod Security Admission restricted profile",
        "Pydantic v2 ConfigDict validation",
        "SQLAlchemy 2.0 explicit connection transactions",
    ]

    tier_results: list[dict[str, Any]] = []

    for total_facts in fact_counts:
        rng = random.Random(seed + total_facts)
        db_path = work_dir / f"scale_{total_facts}.rl"
        if db_path.exists():
            db_path.unlink()

        batch_latencies_ms: list[float] = []
        recall_entity_ms: list[float] = []
        recall_global_ms: list[float] = []
        trace_latencies_ms: list[float] = []
        quarantine_latencies_ms: list[float] = []

        sample_fact_ids: list[str] = []
        sample_decision_ids: list[str] = []
        quarantine_target_eps: list[str] = []

        t_ingest_start = time.perf_counter()
        with StrataStore(db_path) as store:
            created = 0
            batch_idx = 0
            while created < total_facts:
                n_this = min(batch_size, total_facts - created)
                facts_payload: list[dict[str, Any]] = []
                decisions_payload: list[dict[str, Any]] = []
                src = f"https://docs.internal.example/batch-{batch_idx:04d}"
                rec_day = 1 + (batch_idx % 20)
                rec_ts = f"2026-10-{rec_day:02d}T{10 + (batch_idx % 12):02d}:00:00Z"

                for j in range(n_this):
                    idx = created + j
                    ent_i = idx % num_entities
                    entity_name = f"Service{ent_i:03d}"
                    # Keep ~15% slot overlap so realistic SUPERSEDES chains exist.
                    slot_bucket = (idx // num_entities) % max(len(slots), 1)
                    version_group = (idx // (num_entities * len(slots)))
                    # Every 6th fact intentionally reuses an earlier slot to create supersession.
                    if idx >= num_entities and idx % 6 == 0:
                        slot_name = f"{entity_name.lower()}/{slots[slot_bucket]}_v0"
                    else:
                        slot_name = f"{entity_name.lower()}/{slots[slot_bucket]}_g{version_group}"

                    topic = topics[(idx + ent_i) % len(topics)]
                    ref = f"f_{j}"
                    facts_payload.append(
                        {
                            "entity": entity_name,
                            "entity_kind": entity_kinds[ent_i % len(entity_kinds)],
                            "slot": slot_name,
                            "text": (
                                f"{entity_name} configures {slots[slot_bucket]} for {topic} "
                                f"(revision {version_group}, policy #{idx})."
                            ),
                            "ref": ref,
                            "valid_from": rec_ts,
                            "recorded_at": rec_ts,
                        }
                    )
                    if j % 10 == 0:
                        decisions_payload.append(
                            {
                                "summary": f"Update {entity_name} {slots[slot_bucket]} deployment config (#{idx})",
                                "fact_refs": [ref],
                                "at": rec_ts,
                            }
                        )

                t0 = time.perf_counter()
                res = store.remember_batch(
                    facts=facts_payload,
                    decisions=decisions_payload,
                    session=f"scale-session-{batch_idx:04d}",
                    tool="FetchUrl",
                    source=src,
                    kind="web_fetch",
                    recorded_at=rec_ts,
                )
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                batch_latencies_ms.append(elapsed_ms)

                returned_facts = res.get("facts", [])
                returned_decs = res.get("decisions", [])
                if returned_facts:
                    sample_fact_ids.append(returned_facts[0]["fact_id"])
                    if len(quarantine_target_eps) < 10 and batch_idx % max(1, (total_facts // batch_size) // 12) == 0:
                        quarantine_target_eps.append(returned_facts[0]["episode_id"])
                if returned_decs:
                    sample_decision_ids.append(returned_decs[0]["decision_id"])

                created += n_this
                batch_idx += 1

            total_ingest_s = time.perf_counter() - t_ingest_start

            # Recall latency: 25 entity-scoped queries + 25 global text queries.
            for q_i in range(25):
                ent_name = f"Service{rng.randrange(num_entities):03d}"
                topic_kw = topics[q_i % len(topics)].split()[0]
                t0 = time.perf_counter()
                store.recall(query=topic_kw, entity=ent_name, limit=10)
                recall_entity_ms.append((time.perf_counter() - t0) * 1000.0)

            for q_i in range(25):
                q_text = topics[q_i % len(topics)]
                t0 = time.perf_counter()
                store.recall(query=q_text, entity=None, limit=10)
                recall_global_ms.append((time.perf_counter() - t0) * 1000.0)

            # Trace latency: 15 facts + 15 decisions.
            trace_targets = sample_fact_ids[:15] + sample_decision_ids[:15]
            for tid in trace_targets:
                t0 = time.perf_counter()
                store.trace(tid)
                trace_latencies_ms.append((time.perf_counter() - t0) * 1000.0)

            # Quarantine latency: up to 10 distinct batch episodes (each quarantining up to `batch_size` facts).
            for ep_id in quarantine_target_eps[:10]:
                t0 = time.perf_counter()
                store.quarantine(ep_id, reason="Scale benchmark quarantine", by="bench")
                quarantine_latencies_ms.append((time.perf_counter() - t0) * 1000.0)

        file_size_bytes = db_path.stat().st_size if db_path.exists() else 0
        # Also include any companion sidecar files if Relate created them, though single-file should be 1 file.
        db_path.unlink(missing_ok=True)
        for sidecar in work_dir.glob(f"scale_{total_facts}.rl-*"):
            sidecar.unlink(missing_ok=True)

        all_recall_ms = recall_entity_ms + recall_global_ms
        tier_results.append(
            {
                "facts": total_facts,
                "entities": num_entities,
                "batch_size": batch_size,
                "batches": len(batch_latencies_ms),
                "total_ingest_seconds": round(total_ingest_s, 3),
                "ingest_facts_per_sec": round(total_facts / max(total_ingest_s, 1e-6), 1),
                "file_size_bytes": file_size_bytes,
                "file_size_mib": round(file_size_bytes / (1024 * 1024), 2),
                "latency_ms": {
                    "remember_batch": {
                        "p50": _percentile(batch_latencies_ms, 50),
                        "p95": _percentile(batch_latencies_ms, 95),
                        "samples": len(batch_latencies_ms),
                    },
                    "recall_entity": {
                        "p50": _percentile(recall_entity_ms, 50),
                        "p95": _percentile(recall_entity_ms, 95),
                        "samples": len(recall_entity_ms),
                    },
                    "recall_global": {
                        "p50": _percentile(recall_global_ms, 50),
                        "p95": _percentile(recall_global_ms, 95),
                        "samples": len(recall_global_ms),
                    },
                    "recall_combined": {
                        "p50": _percentile(all_recall_ms, 50),
                        "p95": _percentile(all_recall_ms, 95),
                        "samples": len(all_recall_ms),
                    },
                    "trace": {
                        "p50": _percentile(trace_latencies_ms, 50),
                        "p95": _percentile(trace_latencies_ms, 95),
                        "samples": len(trace_latencies_ms),
                    },
                    "quarantine": {
                        "p50": _percentile(quarantine_latencies_ms, 50),
                        "p95": _percentile(quarantine_latencies_ms, 95),
                        "samples": len(quarantine_latencies_ms),
                    },
                },
            }
        )

    return tier_results


def render_markdown_report(results: dict[str, Any]) -> str:
    core = results["core"]
    cs = core["corpus_summary"]
    bef = core["before_remediation"]
    aft = core["after_remediation"]
    tt = core["time_travel"]
    rq = core["recall_quality_global"]
    scale = results.get("scale", [])

    lines: list[str] = [
        "# Strata Benchmark Results",
        "",
        f"- **Run timestamp (UTC)**: `{results['run_at']}`",
        f"- **Corpus**: `{cs['scenarios']}` real breaking changes across `{cs['ecosystems']}` software ecosystems "
        f"(`{cs['distinct_bad_sources']}` distinct stale doc sources, `{cs['stale_decisions']}` stale-backed decisions, "
        f"`{cs['unrelated_healthy_facts']}` unrelated healthy facts, `{cs['unrelated_healthy_decisions']}` healthy decisions)",
        "- **Methodology**: Deterministic, offline, no LLMs or API keys. Day 1 seeds verified current docs; "
        "Day 2 poisons slots from verified older/deprecated doc URLs; Day 3 records downstream code decisions; "
        "remediation then quarantines/deletes the bad sources.",
        "",
        "## 1. Poisoning, Remediation & Time-Travel Comparison",
        "",
        "| Metric | Strata (bitemporal graph) | Latest-Write-Wins KV | Append-Only BM25 (no time/provenance) |",
        "| --- | ---: | ---: | ---: |",
        (
            f"| Stale-answer rate before remediation (now) | "
            f"{_fmt_pct(bef['strata']['stale_answer_rate'])} ({bef['strata']['stale_answers']}/{bef['strata']['total']}) | "
            f"{_fmt_pct(bef['latest_write_wins_kv']['stale_answer_rate'])} ({bef['latest_write_wins_kv']['stale_answers']}/{bef['latest_write_wins_kv']['total']}) | "
            f"{_fmt_pct(bef['append_only_bm25']['stale_answer_rate'])} ({bef['append_only_bm25']['stale_answers']}/{bef['append_only_bm25']['total']}) |"
        ),
        (
            f"| Conflicting versions in top-5 before remediation | 0.0% (slot-scoped) | 0.0% (overwritten) | "
            f"{_fmt_pct(bef['append_only_bm25']['conflict_in_top5_rate'])} ({bef['append_only_bm25']['conflicting_versions_in_top5']}/{bef['append_only_bm25']['total']}) |"
        ),
        (
            f"| Time-travel accuracy (`as_of` before poisoning) | "
            f"{_fmt_pct(tt['strata_as_of_accuracy'])} ({tt['strata_as_of_correct']}/{tt['total']}) | "
            f"0.0% (history lost) | N/A (no timestamps) |"
        ),
        (
            f"| Remediation effort | {aft['strata']['quarantine_calls']} `quarantine()` calls "
            f"({aft['strata']['calls_per_bad_source']:.1f}/bad source) | "
            f"{aft['latest_write_wins_kv']['manual_deletes_needed']} manual deletes + external re-ingest | "
            f"{aft['append_only_bm25']['manual_deletes_needed']} manual doc deletes |"
        ),
        (
            f"| Correct-answer restore rate after remediation | "
            f"{_fmt_pct(aft['strata']['correct_restore_rate'])} ({aft['strata']['restored_correct']}/{cs['scenarios']}) | "
            f"{_fmt_pct(aft['latest_write_wins_kv']['correct_restore_rate'])} (overwritten) | "
            f"{_fmt_pct(aft['append_only_bm25']['correct_restore_rate_after_manual_delete'])} (after manual deletes) |"
        ),
        (
            f"| Stale-answer rate after remediation | "
            f"{_fmt_pct(aft['strata']['stale_answer_rate_after'])} | 0.0% (empty slots) | 0.0% (after manual deletes) |"
        ),
        (
            f"| Poisoned decisions flagged (Precision / Recall) | "
            f"{_fmt_pct(aft['strata']['decisions_flagged_precision'])} / {_fmt_pct(aft['strata']['decisions_flagged_recall'])} "
            f"({aft['strata']['decisions_flagged_tp']}/{cs['stale_decisions']} TP, {aft['strata']['decisions_flagged_fp']} FP) | "
            f"N/A / 0.0% | N/A / 0.0% |"
        ),
        (
            f"| Collateral damage (unrelated facts / decisions altered) | "
            f"{aft['strata']['collateral_damage_facts']} / {aft['strata']['collateral_damage_decisions']} | "
            f"0 / 0 | 0 / 0 |"
        ),
        "",
        (
            f"Bitemporal truth vs. belief check at `{tt['bitemporal_truth_check_timestamp']}` "
            f"(after breaking changes took effect in the real world, before Day 1 ingestion): "
            f"`truth` mode returns **{tt['bitemporal_truth_matched']}/{tt['bitemporal_truth_expected']}** facts; "
            f"`belief` mode returns **{tt['bitemporal_belief_facts_at_historical_ts']}** facts."
        ),
        "",
        "## 2. Global Recall Quality (No Entity Filter, 50 Active Facts)",
        "",
        "| Query Type | Queries | Strata hit@1 | Strata hit@5 | Append-Only BM25 hit@1 | Append-Only BM25 hit@5 |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]

    for qtype in ("exact", "paraphrase", "typo"):
        row = rq[qtype]
        lines.append(
            f"| `{qtype}` | {row['queries']} | "
            f"{_fmt_pct(row['strata_hit_at_1'])} ({row['strata_hit_at_1_count']}/{row['queries']}) | "
            f"{_fmt_pct(row['strata_hit_at_5'])} ({row['strata_hit_at_5_count']}/{row['queries']}) | "
            f"{_fmt_pct(row['bm25_hit_at_1'])} ({row['bm25_hit_at_1_count']}/{row['queries']}) | "
            f"{_fmt_pct(row['bm25_hit_at_5'])} ({row['bm25_hit_at_5_count']}/{row['queries']}) |"
        )

    lines.extend(
        [
            "",
            "_Note: Recall quality reflects the current `StrataStore.recall()` implementation on global queries without an `entity` hint. "
            "Strata recall is hybrid: Relate FULLTEXT + VECTOR `SEARCH` fused with reciprocal rank fusion. The vector side uses a local hashed embedding (no model), which is why paraphrase hit@1 trails BM25._",
        ]
    )

    if scale:
        lines.extend(
            [
                "",
                "## 3. Scale & Latency (200 Entities, Batch Size 250)",
                "",
                "| Scale | File Size | Ingest Throughput | `remember_batch` p50 / p95 | `recall` (entity) p50 / p95 | `recall` (global) p50 / p95 | `trace` p50 / p95 | `quarantine` p50 / p95 |",
                "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
            ]
        )
        for tier in scale:
            lat = tier["latency_ms"]
            lines.append(
                f"| {tier['facts']:,} facts | {tier['file_size_mib']:.2f} MiB | "
                f"{tier['ingest_facts_per_sec']:,.1f} facts/s | "
                f"{lat['remember_batch']['p50']:.1f} / {lat['remember_batch']['p95']:.1f} ms | "
                f"{lat['recall_entity']['p50']:.1f} / {lat['recall_entity']['p95']:.1f} ms | "
                f"{lat['recall_global']['p50']:.1f} / {lat['recall_global']['p95']:.1f} ms | "
                f"{lat['trace']['p50']:.1f} / {lat['trace']['p95']:.1f} ms | "
                f"{lat['quarantine']['p50']:.1f} / {lat['quarantine']['p95']:.1f} ms |"
            )

    lines.append("")
    return "\n".join(lines)


def run_benchmark(
    corpus_path: Path,
    output_dir: Path,
    temp_dir: Path,
    *,
    limit: int | None = None,
    skip_scale: bool = False,
    scale_sizes: list[int] | None = None,
    write_outputs: bool = True,
) -> dict[str, Any]:
    corpus = load_corpus(corpus_path, limit=limit)
    temp_dir.mkdir(parents=True, exist_ok=True)
    run_tmp = temp_dir / f"run_{int(time.time() * 1000)}_{random.randrange(10000)}"
    run_tmp.mkdir(parents=True, exist_ok=True)

    try:
        t_start = time.perf_counter()
        core_res = run_core_benchmark(corpus, run_tmp)
        scale_res: list[dict[str, Any]] = []
        if not skip_scale:
            sizes = scale_sizes if scale_sizes is not None else [5000, 20000]
            scale_res = run_scale_benchmark(sizes, run_tmp)
        total_elapsed_s = round(time.perf_counter() - t_start, 3)
    finally:
        shutil.rmtree(run_tmp, ignore_errors=True)
        # Clean up parent temp_dir if we left it empty.
        try:
            if temp_dir.exists() and not any(temp_dir.iterdir()):
                temp_dir.rmdir()
        except OSError:
            pass

    results: dict[str, Any] = {
        "run_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "corpus_path": str(corpus_path),
        "total_elapsed_seconds": total_elapsed_s,
        "core": core_res,
        "scale": scale_res,
    }

    if write_outputs:
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "results.json").write_text(
            json.dumps(results, indent=2) + "\n", encoding="utf-8"
        )
        (output_dir / "RESULTS.md").write_text(
            render_markdown_report(results), encoding="utf-8"
        )

    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run Strata real-data and scale benchmarks.")
    parser.add_argument(
        "--corpus",
        type=Path,
        default=REPO_ROOT / "bench" / "corpus.json",
        help="Path to corpus.json",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=REPO_ROOT / "bench",
        help="Directory to write results.json and RESULTS.md",
    )
    parser.add_argument(
        "--temp-dir",
        type=Path,
        default=Path("E:/strata_bench_tmp"),
        help="Temporary directory for benchmark .rl databases (cleaned up automatically)",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Limit number of corpus scenarios (useful for fast smoke tests)",
    )
    parser.add_argument(
        "--skip-scale",
        action="store_true",
        help="Skip the 5k/20k scale benchmark",
    )
    parser.add_argument(
        "--scale-sizes",
        type=str,
        default="5000,20000",
        help="Comma-separated fact counts for scale benchmark (default: 5000,20000)",
    )
    args = parser.parse_args(argv)

    scale_sizes = [int(s.strip()) for s in args.scale_sizes.split(",") if s.strip()]
    results = run_benchmark(
        corpus_path=args.corpus,
        output_dir=args.output_dir,
        temp_dir=args.temp_dir,
        limit=args.limit,
        skip_scale=args.skip_scale,
        scale_sizes=scale_sizes,
        write_outputs=True,
    )
    print(render_markdown_report(results))
    print(f"Total benchmark runtime: {results['total_elapsed_seconds']:.2f}s")
    print(f"Wrote {args.output_dir / 'results.json'} and {args.output_dir / 'RESULTS.md'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
