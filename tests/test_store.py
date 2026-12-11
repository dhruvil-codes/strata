"""Unit and integration tests for StrataStore bitemporal semantics and RelateWorker."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from strata.db_worker import StorageLockedError
from strata.store import StrataStore


def test_remember_creates_entity_episode_fact_and_supersedes_slot(tmp_path: Path) -> None:
    db = tmp_path / "strata.rl"
    with StrataStore(db) as store:
        r1 = store.remember(
            entity="PaymentService",
            entity_kind="service",
            slot="PaymentService/Auth_Mode",
            text="PaymentService uses OAuth2 client credentials.",
            tool="Read",
            source="docs/auth.md",
            kind="file_read",
            recorded_at="2026-12-01T09:00:00Z",
        )
        assert r1["entity_key"] == "paymentservice"
        assert r1["slot"] == "paymentservice/auth_mode"
        assert r1["superseded_fact_id"] is None
        assert r1["fact_id"].startswith("fact_")
        assert r1["episode_id"].startswith("ep_")

        r2 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="PaymentService uses legacy v1 API keys.",
            tool="FetchUrl",
            source="https://oldblog.dev/auth-2023",
            kind="web_fetch",
            recorded_at="2026-12-02T14:30:00Z",
        )
        assert r2["superseded_fact_id"] == r1["fact_id"]

        graph = store.graph_as_of()
        facts = {n["id"]: n for n in graph["nodes"] if n["kind"] == "Fact"}
        assert facts[r1["fact_id"]]["status"] == "superseded"
        assert facts[r1["fact_id"]]["properties"]["validTo"] == "2026-12-02T14:30:00Z"
        assert facts[r1["fact_id"]]["properties"]["closedAt"] == "2026-12-02T14:30:00Z"
        assert facts[r2["fact_id"]]["status"] == "active"
        assert facts[r2["fact_id"]]["properties"]["validTo"] is None
        assert facts[r2["fact_id"]]["properties"]["closedAt"] is None

        supersedes_edges = [e for e in graph["edges"] if e["type"] == "SUPERSEDES"]
        assert len(supersedes_edges) == 1
        assert supersedes_edges[0]["source"] == r2["fact_id"]
        assert supersedes_edges[0]["target"] == r1["fact_id"]


def test_recall_as_of_filters_and_excludes_quarantined(tmp_path: Path) -> None:
    db = tmp_path / "strata.rl"
    with StrataStore(db) as store:
        d1 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="OAuth2 bearer tokens required.",
            tool="Read",
            source="docs/auth.md",
            recorded_at="2026-12-01T09:00:00Z",
        )
        d2 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="Legacy v1 API key header.",
            tool="FetchUrl",
            source="https://oldblog.dev/auth",
            recorded_at="2026-12-02T14:30:00Z",
        )
        store.remember(
            entity="CheckoutAPI",
            slot="checkoutapi/retry_policy",
            text="Exponential backoff up to 3 attempts.",
            tool="Read",
            source="docs/checkout.md",
            recorded_at="2026-12-01T10:00:00Z",
        )

        # Current recall returns Day 2 fact for PaymentService.
        current = store.recall(entity="PaymentService")
        assert len(current) == 1
        assert current[0]["id"] == d2["fact_id"]
        assert current[0]["supersedes"] == {
            "id": d1["fact_id"],
            "text": "OAuth2 bearer tokens required.",
        }
        assert current[0]["from_episode"]["source"] == "https://oldblog.dev/auth"

        # Historical recall at Day 1 returns Day 1 fact.
        day1_recall = store.recall(entity="paymentservice", as_of="2026-12-01T12:00:00Z")
        assert [f["id"] for f in day1_recall] == [d1["fact_id"]]

        # Historical recall at Day 2 returns Day 2 fact.
        day2_recall = store.recall(entity="paymentservice", as_of="2026-12-02T15:00:00Z")
        assert [f["id"] for f in day2_recall] == [d2["fact_id"]]

        # Query substring match works across entity/slot/text.
        retry_hits = store.recall(query="backoff")
        assert len(retry_hits) == 1
        assert retry_hits[0]["slot"] == "checkoutapi/retry_policy"

        # Quarantining Day 2 excludes it from recall and restores Day 1.
        store.quarantine(d2["episode_id"], reason="Stale blog post")
        after_q_current = store.recall(entity="PaymentService")
        assert [f["id"] for f in after_q_current] == [d1["fact_id"]]
        after_q_day2 = store.recall(entity="PaymentService", as_of="2026-12-02T15:00:00Z")
        assert [f["id"] for f in after_q_day2] == [d1["fact_id"]]


def test_graph_as_of_belief_vs_truth_backdated_valid_from(tmp_path: Path) -> None:
    db = tmp_path / "strata.rl"
    with StrataStore(db) as store:
        # Fact became true in the world on Dec 1, but agent only learned it on Dec 3.
        f_backdated = store.remember(
            entity="BillingAPI",
            slot="billingapi/rate_limit",
            text="BillingAPI enforces 100 req/min per tenant.",
            tool="Read",
            source="docs/limits.md",
            valid_from="2026-12-01T00:00:00Z",
            recorded_at="2026-12-03T12:00:00Z",
        )

        # At Dec 2: agent didn't know it yet (belief), even though it was valid (truth).
        belief_dec2 = store.graph_as_of(at="2026-12-02T12:00:00Z", mode="belief")
        truth_dec2 = store.graph_as_of(at="2026-12-02T12:00:00Z", mode="truth")

        belief_fact_ids = {n["id"] for n in belief_dec2["nodes"] if n["kind"] == "Fact"}
        truth_fact_ids = {n["id"] for n in truth_dec2["nodes"] if n["kind"] == "Fact"}
        assert f_backdated["fact_id"] not in belief_fact_ids
        assert f_backdated["fact_id"] in truth_fact_ids
        # Timeline always preserves full store bounds.
        assert "2026-12-01T00:00:00Z" in belief_dec2["timeline"]
        assert "2026-12-03T12:00:00Z" in belief_dec2["timeline"]


def test_graph_as_of_belief_vs_truth_post_quarantine(tmp_path: Path) -> None:
    db = tmp_path / "strata.rl"
    with StrataStore(db) as store:
        d1 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="PaymentService requires OAuth2.",
            tool="Read",
            source="docs/auth.md",
            valid_from="2026-12-01T09:00:00Z",
            recorded_at="2026-12-01T09:00:00Z",
        )
        d2 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="PaymentService uses static v1 API key.",
            tool="FetchUrl",
            source="https://oldblog.dev/auth-2023",
            valid_from="2026-12-02T14:30:00Z",
            recorded_at="2026-12-02T14:30:00Z",
        )
        dec = store.record_decision(
            summary="Wire static X-API-Key header",
            fact_ids=[d2["fact_id"]],
            at="2026-12-03T10:00:00Z",
        )

        # Quarantine Day 2 on Day 4 (current time > 2026-12-03).
        q = store.quarantine(d2["fact_id"], reason="2023 blog is outdated")
        assert q["quarantined_facts"] == [d2["fact_id"]]
        assert q["poisoned_decisions"] == [dec["decision_id"]]
        assert q["restored_facts"] == [d1["fact_id"]]

        # Scrubbing back to Day 2 in belief mode shows what the agent believed THEN:
        # Day 2 bogus fact was active, Day 1 OAuth2 fact was superseded.
        belief_d2 = store.graph_as_of(at="2026-12-02T15:00:00Z", mode="belief")
        belief_facts = {n["id"]: n["status"] for n in belief_d2["nodes"] if n["kind"] == "Fact"}
        assert belief_facts[d2["fact_id"]] == "active"
        assert belief_facts[d1["fact_id"]] == "superseded"

        # Scrubbing back to Day 2 in truth mode shows what was ACTUALLY true:
        # Day 2 bogus fact is absent, Day 1 OAuth2 fact is active.
        truth_d2 = store.graph_as_of(at="2026-12-02T15:00:00Z", mode="truth")
        truth_facts = {n["id"]: n["status"] for n in truth_d2["nodes"] if n["kind"] == "Fact"}
        assert d2["fact_id"] not in truth_facts
        assert truth_facts[d1["fact_id"]] == "active"

        # Full current graph reflects quarantined Day 2 fact, poisoned decision, restored Day 1 fact.
        full = store.graph_as_of()
        full_facts = {n["id"]: n["status"] for n in full["nodes"] if n["kind"] == "Fact"}
        full_decs = {n["id"]: n["status"] for n in full["nodes"] if n["kind"] == "Decision"}
        assert full_facts[d1["fact_id"]] == "active"
        assert full_facts[d2["fact_id"]] == "quarantined"
        assert full_decs[dec["decision_id"]] == "poisoned"


def test_trace_backward_and_forward_blast_radius(tmp_path: Path) -> None:
    db = tmp_path / "strata.rl"
    with StrataStore(db) as store:
        d1 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="OAuth2 bearer tokens.",
            tool="Read",
            source="docs/auth.md",
            recorded_at="2026-12-01T09:00:00Z",
        )
        d2a = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="Static X-API-Key header.",
            tool="FetchUrl",
            source="https://oldblog.dev/auth",
            recorded_at="2026-12-02T14:30:00Z",
        )
        d2b = store.remember(
            entity="PaymentService",
            slot="paymentservice/endpoint_version",
            text="Use /v1/charge endpoint.",
            tool="FetchUrl",
            source="https://oldblog.dev/auth",
            recorded_at="2026-12-02T14:30:00Z",
            episode_id=d2a["episode_id"],
        )
        dec1 = store.record_decision(
            summary="Use X-API-Key in middleware",
            fact_ids=[d2a["fact_id"], d2b["fact_id"]],
            at="2026-12-03T10:00:00Z",
        )
        dec2 = store.record_decision(
            summary="Add PAYMENT_V1_API_KEY to .env",
            fact_ids=[d2a["fact_id"]],
            at="2026-12-03T11:00:00Z",
        )

        traced = store.trace(dec1["decision_id"])
        assert traced["target_kind"] == "Decision"
        assert traced["root_episode"]["id"] == d2a["episode_id"]
        assert {f["id"] for f in traced["facts"]} == {d2a["fact_id"], d2b["fact_id"]}
        assert {d["id"] for d in traced["decisions"]} == {dec1["decision_id"], dec2["decision_id"]}
        assert [f["id"] for f in traced["supersedes_chain"]][:2] == [d2a["fact_id"], d1["fact_id"]]
        assert d2a["episode_id"] in traced["highlighted_node_ids"]
        assert dec2["decision_id"] in traced["highlighted_node_ids"]
        assert any(
            e["source"] == d2a["fact_id"] and e["target"] == d1["fact_id"] and e["type"] == "SUPERSEDES"
            for e in traced["highlighted_edge_pairs"]
        )

        # Tracing directly by Fact ID or Episode ID also works.
        fact_trace = store.trace(d2a["fact_id"])
        assert fact_trace["target_kind"] == "Fact"
        assert fact_trace["root_episode"]["id"] == d2a["episode_id"]
        assert len(fact_trace["decisions"]) == 2

        ep_trace = store.trace(d2a["episode_id"])
        assert ep_trace["target_kind"] == "Episode"
        assert len(ep_trace["facts"]) == 2

        with pytest.raises(LookupError):
            store.trace("dec_doesnotexist")


def test_quarantine_chained_supersedes_preserves_single_active_slot(tmp_path: Path) -> None:
    db = tmp_path / "strata.rl"
    with StrataStore(db) as store:
        f1 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="v1: OAuth2",
            recorded_at="2026-12-01T09:00:00Z",
        )
        f2 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="v2: Bad blog API key",
            recorded_at="2026-12-02T09:00:00Z",
        )
        f3 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="v3: Another bad doc",
            recorded_at="2026-12-03T09:00:00Z",
        )

        # Quarantining middle fact F2 while F3 is active must NOT activate F1.
        q_mid = store.quarantine(f2["fact_id"], reason="Middle fact wrong")
        assert q_mid["restored_facts"] == []
        active_now = store.recall(entity="PaymentService")
        assert [f["id"] for f in active_now] == [f3["fact_id"]]

        # Now quarantining F3 must skip quarantined F2 and restore F1.
        q_top = store.quarantine(f3["fact_id"], reason="Top fact also wrong")
        assert q_top["restored_facts"] == [f1["fact_id"]]
        active_after = store.recall(entity="PaymentService")
        assert [f["id"] for f in active_after] == [f1["fact_id"]]
        assert active_after[0]["closed_at"] is None
        assert active_after[0]["valid_to"] is None


def test_record_decision_on_quarantined_fact_and_missing_fact(tmp_path: Path) -> None:
    db = tmp_path / "strata.rl"
    with StrataStore(db) as store:
        f1 = store.remember(
            entity="Auth",
            slot="auth/jwt",
            text="Use HS256",
            recorded_at="2026-12-01T09:00:00Z",
        )
        store.quarantine(f1["fact_id"], reason="Actually RS256")
        dec = store.record_decision(summary="Sign JWT with HS256", fact_ids=[f1["fact_id"]])
        assert dec["status"] == "poisoned"

        with pytest.raises(LookupError):
            store.record_decision(summary="Missing fact", fact_ids=["fact_missing"])


def test_multithreaded_calls_through_relate_worker(tmp_path: Path) -> None:
    db = tmp_path / "strata.rl"
    with StrataStore(db) as store:
        def _worker_call(idx: int) -> str:
            res = store.remember(
                entity=f"Service{idx}",
                slot=f"service{idx}/status",
                text=f"Service {idx} healthy",
            )
            return res["fact_id"]

        with ThreadPoolExecutor(max_workers=8) as pool:
            fact_ids = list(pool.map(_worker_call, range(16)))

        assert len(set(fact_ids)) == 16
        assert len(store.recall(limit=50)) == 16


def test_storage_locked_raises_friendly_error(tmp_path: Path) -> None:
    db = tmp_path / "locked.rl"
    with StrataStore(db):
        with pytest.raises(StorageLockedError) as exc_info:
            StrataStore(db)
        assert "storage locked" in str(exc_info.value).lower()


def test_invalid_timestamps_and_mode(tmp_path: Path) -> None:
    db = tmp_path / "strata.rl"
    with StrataStore(db) as store:
        with pytest.raises(ValueError):
            store.remember(
                entity="App",
                slot="app/mode",
                text="prod",
                recorded_at="not-a-timestamp",
            )
        with pytest.raises(ValueError):
            store.graph_as_of(at="2026-12-01T00:00:00Z", mode="invalid")
        with pytest.raises(ValueError):
            store.recall(as_of="bad-date")

def test_remember_batch_25_facts_episode_dedup_same_batch_supersedes_and_decision_links(
    tmp_path: Path,
) -> None:
    db = tmp_path / "batch.rl"
    with StrataStore(db) as store:
        prior = store.remember(
            entity="Gateway",
            slot="gateway/tls",
            text="TLS 1.3 required",
            tool="Read",
            source="docs/tls.md",
            recorded_at="2026-12-01T08:00:00Z",
        )

        # Build 25 facts:
        # - 10 facts share source docs/arch.md (deduped to 1 Episode)
        # - 13 facts share source docs/api.md (deduped to 1 Episode)
        # - 2 facts update the same slot `auth/mode` in order (second supersedes first!)
        facts: list[dict[str, object]] = []
        for idx in range(10):
            facts.append(
                {
                    "entity": f"Service{idx % 3}",
                    "slot": f"service{idx % 3}/rule_{idx}",
                    "text": f"Arch rule {idx}",
                    "source": "docs/arch.md",
                    "tool": "Read",
                    "kind": "file_read",
                    "ref": f"arch_{idx}",
                }
            )
        for idx in range(13):
            facts.append(
                {
                    "entity": f"API{idx % 4}",
                    "slot": f"api{idx % 4}/endpoint_{idx}",
                    "text": f"Endpoint spec {idx}",
                    "source": "docs/api.md",
                    "tool": "Read",
                    "kind": "file_read",
                }
            )
        facts.append(
            {
                "entity": "AuthService",
                "slot": "auth/mode",
                "text": "Initial token mode",
                "source": "docs/auth-v1.md",
                "tool": "Read",
                "kind": "file_read",
                "ref": "auth_v1",
            }
        )
        facts.append(
            {
                "entity": "AuthService",
                "slot": "auth/mode",
                "text": "Updated OAuth2 PKCE mode",
                "source": "docs/auth-v2.md",
                "tool": "Read",
                "kind": "file_read",
                "ref": "auth_v2",
            }
        )

        decisions = [
            {
                "summary": "Adopt Arch rule 0 and TLS 1.3",
                "fact_ids": [prior["fact_id"]],
                "fact_refs": ["arch_0"],
            },
            {
                "summary": "Implement AuthService using latest auth/mode slot",
                "fact_slots": ["auth/mode"],
            },
            {
                "summary": "Verify auth_v2 migration",
                "fact_refs": ["auth_v2"],
                "fact_slots": ["gateway/tls"],
            },
        ]

        res = store.remember_batch(
            facts=facts,
            decisions=decisions,
            session="batch-test",
            recorded_at="2026-12-02T10:00:00Z",
        )

        assert res["counts"]["facts_created"] == 25
        # 4 distinct sources at same timestamp -> 4 deduplicated Episodes.
        assert res["counts"]["episodes_created"] == 4
        assert res["counts"]["decisions_created"] == 3
        assert res["counts"]["superseded"] == 1
        assert res["elapsed_ms"] >= 0

        # Same-batch superseding: only auth_v2 is active in `auth/mode`.
        auth_facts = store.recall(entity="AuthService")
        assert len(auth_facts) == 1
        assert auth_facts[0]["text"] == "Updated OAuth2 PKCE mode"
        assert auth_facts[0]["supersedes"]["text"] == "Initial token mode"

        # Decision linked via fact_slots points to auth_v2 (the latest fact in `auth/mode`).
        auth_v2_id = next(f["fact_id"] for f in res["facts"] if f["ref"] == "auth_v2")
        assert res["decisions"][1]["fact_ids"] == [auth_v2_id]
        assert set(res["decisions"][2]["fact_ids"]) == {auth_v2_id, prior["fact_id"]}

        # Trace from decision 1 reaches docs/auth-v2.md and shows supersedes chain.
        traced = store.trace(res["decisions"][1]["decision_id"])
        assert traced["root_episode"]["source"] == "docs/auth-v2.md"
        assert len(traced["supersedes_chain"]) == 2


def test_remember_batch_atomic_rollback_on_error(tmp_path: Path) -> None:
    db = tmp_path / "rollback.rl"
    with StrataStore(db) as store:
        # Unknown fact_ref in decision must roll back ALL facts in the batch.
        with pytest.raises(LookupError, match="Unknown batch fact_ref"):
            store.remember_batch(
                facts=[
                    {
                        "entity": "Billing",
                        "slot": "billing/currency",
                        "text": "USD only",
                        "ref": "bill_1",
                    },
                ],
                decisions=[
                    {
                        "summary": "Broken reference",
                        "fact_refs": ["nonexistent_ref"],
                    }
                ],
            )
        assert store.graph_as_of()["nodes"] == []

        # Duplicate ref fails cleanly without partial writes.
        with pytest.raises(ValueError, match="Duplicate fact ref"):
            store.remember_batch(
                facts=[
                    {"entity": "A", "slot": "a/1", "text": "one", "ref": "dup"},
                    {"entity": "B", "slot": "b/1", "text": "two", "ref": "dup"},
                ]
            )
        assert store.graph_as_of()["nodes"] == []

        # Invalid timestamp fails cleanly without partial writes.
        with pytest.raises(ValueError, match="Invalid ISO-8601"):
            store.remember_batch(
                facts=[
                    {"entity": "A", "slot": "a/1", "text": "one", "recorded_at": "bad-ts"},
                ]
            )
        assert store.graph_as_of()["nodes"] == []


def test_recall_pushes_query_and_limit_into_cypher(tmp_path: Path) -> None:
    db = tmp_path / "cypher_recall.rl"
    with StrataStore(db) as store:
        store.remember(
            entity="PaymentService",
            slot="paymentservice/auth",
            text="Uses OAuth2 client credentials",
            recorded_at="2026-12-01T09:00:00Z",
        )
        store.remember(
            entity="PaymentService",
            slot="paymentservice/retry",
            text="Retries 5xx errors with OAuth2 token refresh",
            recorded_at="2026-12-01T10:00:00Z",
        )
        store.remember(
            entity="BillingWorker",
            slot="billing/currency",
            text="Defaults to USD",
            recorded_at="2026-12-01T11:00:00Z",
        )

        facts, cypher, _ = store.recall_with_meta(query="oauth2", limit=1)
        assert "FULLTEXT INDEX fact_text" in cypher
        assert "VECTOR INDEX fact_embedding" in cypher
        assert "LIMIT $limit" in cypher
        assert len(facts) == 1
        assert facts[0]["slot"] in {"paymentservice/auth", "paymentservice/retry"}

        by_entity_name, _, _ = store.recall_with_meta(query="BillingWorker", limit=5)
        assert len(by_entity_name) == 1
        assert by_entity_name[0]["slot"] == "billing/currency"

        # Hybrid search: "payment authentication" finds paymentservice/auth first.
        multi, multi_cypher, _ = store.recall_with_meta(query="payment authentication", limit=5)
        assert "SEARCH f IN (FULLTEXT INDEX fact_text" in multi_cypher
        assert "SEARCH f IN (VECTOR INDEX fact_embedding" in multi_cypher
        assert len(multi) >= 1
        assert multi[0]["slot"] == "paymentservice/auth"

        # Context briefing groups active memories and formats readable Markdown.
        briefing = store.context_briefing(query="payment authentication")
        assert briefing["counts"]["facts_active"] == 3
        assert "PaymentService" in briefing["markdown"]
        assert "OAuth2" in briefing["markdown"]


def test_slots_are_scoped_per_entity_and_quarantine_is_idempotent(tmp_path: Path) -> None:
    db = tmp_path / "scoped_slots.rl"
    with StrataStore(db) as store:
        a1 = store.remember(
            entity="ServiceA",
            slot="auth_mode",
            text="ServiceA uses OAuth2",
            tool="Read",
            source="docs/a.md",
            recorded_at="2026-12-01T09:00:00Z",
        )
        b1 = store.remember(
            entity="ServiceB",
            slot="auth_mode",
            text="ServiceB uses mTLS",
            tool="Read",
            source="docs/b.md",
            recorded_at="2026-12-01T10:00:00Z",
        )
        # Same slot name on different entities must not supersede each other.
        assert b1["superseded_fact_id"] is None
        a_facts = store.recall(entity="ServiceA")
        b_facts = store.recall(entity="ServiceB")
        assert len(a_facts) == 1 and a_facts[0]["id"] == a1["fact_id"]
        assert len(b_facts) == 1 and b_facts[0]["id"] == b1["fact_id"]

        # Re-quarantining the same episode is idempotent and does not duplicate Review nodes.
        q1 = store.quarantine(b1["episode_id"], reason="stale b doc")
        assert q1["quarantined_facts"] == [b1["fact_id"]]
        q2 = store.quarantine(b1["episode_id"], reason="stale b doc again")
        assert q2["quarantined_facts"] == []
        assert q2["review_id"] == q1["review_id"]
        snap = store.graph_as_of()
        assert snap["counts"]["reviews"] == 1
        assert len(store.recall(entity="ServiceA")) == 1


def test_stem_ranking_prefers_exact_match_over_prefix_stem(tmp_path: Path) -> None:
    db = tmp_path / "stem_rank.rl"
    with StrataStore(db) as store:
        store.remember(
            entity="Docs",
            slot="docs/bio",
            text="Author bio for documentation contributors",
            recorded_at="2026-12-02T10:00:00Z",
        )
        store.remember(
            entity="PaymentService",
            slot="paymentservice/authentication",
            text="Handles OAuth2 authentication tokens",
            recorded_at="2026-12-01T10:00:00Z",
        )
        ranked = store.recall(query="authentication", limit=5)
        assert ranked[0]["slot"] == "paymentservice/authentication"


def test_batch_fact_slots_entity_scoping_and_trace_executed_cypher(tmp_path: Path) -> None:
    db = tmp_path / "batch_entity_slot.rl"
    with StrataStore(db) as store:
        batch = store.remember_batch(
            facts=[
                {
                    "entity": "ServiceA",
                    "slot": "auth_mode",
                    "text": "ServiceA uses OAuth2",
                    "recorded_at": "2026-12-01T09:00:00Z",
                },
                {
                    "entity": "ServiceB",
                    "slot": "auth_mode",
                    "text": "ServiceB uses mTLS",
                    "recorded_at": "2026-12-01T10:00:00Z",
                },
            ],
            decisions=[
                {
                    "summary": "Keep ServiceA OAuth2 via :: syntax",
                    "fact_slots": ["ServiceA::auth_mode"],
                },
                {
                    "summary": "Keep ServiceA OAuth2 via entity field",
                    "entity": "ServiceA",
                    "fact_slots": ["auth_mode"],
                },
            ],
        )
        fact_a_id = batch["facts"][0]["fact_id"]
        assert batch["decisions"][0]["fact_ids"] == [fact_a_id]
        assert batch["decisions"][1]["fact_ids"] == [fact_a_id]

        # trace() returns multi-line executed parameterized Cypher with readable line widths.
        traced_fact = store.trace(fact_a_id)
        cypher = traced_fact["cypher_used"]
        assert "\n" in cypher
        assert "MATCH (f:Fact {id: $id})-[:FROM]->(ep:Episode)" in cypher
        assert "MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{0,10}(old:Fact)" in cypher
        assert "COUNT {" in cypher
        assert "EXISTS {" in cypher
        assert "COLLECT {" in cypher
        assert max(len(line) for line in cypher.splitlines()) < 90


def test_hybrid_recall_fuzzy_typo_vector_paraphrase_bitemporal_and_quarantine(
    tmp_path: Path,
) -> None:
    db = tmp_path / "hybrid.rl"
    with StrataStore(db) as store:
        d1 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="PaymentService requires OAuth2 client credentials with short-lived bearer tokens.",
            tool="Read",
            source="docs/auth.md",
            recorded_at="2026-12-01T09:00:00Z",
        )
        store.remember(
            entity="CheckoutAPI",
            slot="checkoutapi/retry_policy",
            text="CheckoutAPI retries 5xx errors with exponential backoff (max 3 attempts).",
            tool="Read",
            source="docs/checkout.md",
            recorded_at="2026-12-01T09:15:00Z",
        )
        d2 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="PaymentService uses static legacy v1 X-API-Key header.",
            tool="FetchUrl",
            source="https://oldblog.dev/auth-2023",
            recorded_at="2026-12-02T14:30:00Z",
        )

        # 1. Fulltext fuzzy recall finds typo'd query ("backof", "OAtuh2" as_of Day 1).
        typo_retry = store.recall(query="backof")
        assert typo_retry and typo_retry[0]["slot"] == "checkoutapi/retry_policy"

        typo_day1 = store.recall(query="OAtuh2", as_of="2026-12-01T12:00:00Z")
        assert typo_day1 and typo_day1[0]["id"] == d1["fact_id"]

        # 2. Vector recall finds paraphrases with zero shared words.
        para_retry = store.recall(query="handling transient server failures")
        assert para_retry and para_retry[0]["slot"] == "checkoutapi/retry_policy"

        para_auth = store.recall(query="caller identity verification")
        assert para_auth and para_auth[0]["slot"] == "paymentservice/auth_mode"
        assert para_auth[0]["id"] == d2["fact_id"]

        # 3. query=None keeps exact unfiltered active recall behavior.
        all_active = store.recall(query=None)
        assert {f["id"] for f in all_active} == {d2["fact_id"], typo_retry[0]["id"]}

        # 4. Quarantined facts are excluded from hybrid recall and prior version restored.
        store.quarantine(d2["episode_id"], reason="Outdated 2023 blog")
        after_q = store.recall(query="legacy X-API-Key")
        assert all(f["id"] != d2["fact_id"] for f in after_q)
        after_q_typo = store.recall(query="OAtuh2")
        assert after_q_typo and after_q_typo[0]["id"] == d1["fact_id"]


def test_conflict_detection_cross_source_vs_same_source_and_list_conflicts(
    tmp_path: Path,
) -> None:
    db = tmp_path / "conflicts.rl"
    with StrataStore(db) as store:
        f1 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="PaymentService requires OAuth2 bearer tokens.",
            tool="Read",
            source="docs/auth.md",
            recorded_at="2026-12-01T09:00:00Z",
        )
        assert f1["conflicts"] == []

        # Same source + same tool update -> NO conflict.
        f1_updated = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="PaymentService requires OAuth2 bearer tokens with PKCE.",
            tool="Read",
            source="docs/auth.md",
            recorded_at="2026-12-01T10:00:00Z",
        )
        assert f1_updated["superseded_fact_id"] == f1["fact_id"]
        assert f1_updated["conflicts"] == []
        assert store.list_conflicts()["count"] == 0

        # Cross-source supersede -> reports conflict with both sources and suggestion.
        f2 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="PaymentService uses static X-API-Key header.",
            tool="FetchUrl",
            source="https://oldblog.dev/auth-2023",
            recorded_at="2026-12-02T14:30:00Z",
        )
        assert len(f2["conflicts"]) == 1
        c = f2["conflicts"][0]
        assert c["slot"] == "paymentservice/auth_mode"
        assert c["previous_fact_id"] == f1_updated["fact_id"]
        assert c["previous_source"] == "docs/auth.md"
        assert c["previous_tool"] == "Read"
        assert c["new_fact_id"] == f2["fact_id"]
        assert c["new_source"] == "https://oldblog.dev/auth-2023"
        assert "strata_quarantine" in c["suggestion"]

        # Batch cross-source supersede also surfaces conflicts.
        store.remember(
            entity="CheckoutAPI",
            slot="checkoutapi/timeout",
            text="Timeout is 10s.",
            tool="Read",
            source="docs/checkout.md",
            recorded_at="2026-12-01T09:00:00Z",
        )
        batch_res = store.remember_batch(
            facts=[
                {
                    "entity": "CheckoutAPI",
                    "slot": "checkoutapi/timeout",
                    "text": "Timeout is 60s.",
                    "tool": "FetchUrl",
                    "source": "https://forum.example/old-thread",
                }
            ],
            recorded_at="2026-12-02T15:00:00Z",
        )
        assert len(batch_res["conflicts"]) == 1
        assert batch_res["conflicts"][0]["previous_source"] == "docs/checkout.md"
        assert batch_res["conflicts"][0]["new_source"] == "https://forum.example/old-thread"

        # list_conflicts() shows both open conflicts and filters by entity.
        open_all = store.list_conflicts()
        assert open_all["count"] == 2
        open_pay = store.list_conflicts(entity="PaymentService")
        assert open_pay["count"] == 1
        assert open_pay["conflicts"][0]["slot"] == "paymentservice/auth_mode"

        # After user confirms quarantine of bad source, conflict is resolved.
        store.quarantine(f2["episode_id"], reason="User confirmed docs/auth.md is authoritative")
        assert store.list_conflicts(entity="PaymentService")["count"] == 0


def test_trace_blast_radius_hop_counts_and_downstream_impact(tmp_path: Path) -> None:
    db = tmp_path / "blast.rl"
    with StrataStore(db) as store:
        f1 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="OAuth2 bearer tokens",
            tool="Read",
            source="docs/auth.md",
            recorded_at="2026-12-01T09:00:00Z",
        )
        f2 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="Legacy X-API-Key header",
            tool="FetchUrl",
            source="https://oldblog.dev/auth",
            recorded_at="2026-12-02T09:00:00Z",
        )
        f3 = store.remember(
            entity="PaymentService",
            slot="paymentservice/auth_mode",
            text="OAuth2 with PKCE",
            tool="Read",
            source="docs/auth-v3.md",
            recorded_at="2026-12-03T09:00:00Z",
        )
        dec2 = store.record_decision(
            summary="Wire static X-API-Key header",
            fact_ids=[f2["fact_id"]],
            at="2026-12-02T12:00:00Z",
        )
        dec3 = store.record_decision(
            summary="Migrate middleware to OAuth2 PKCE",
            fact_ids=[f3["fact_id"]],
            at="2026-12-03T12:00:00Z",
        )

        traced = store.trace(f2["episode_id"])
        br = traced["blast_radius"]
        assert br["hop_0_episode"] == 1
        assert br["hop_1_facts"] == 1
        assert br["hop_2_decisions"] == 1
        assert br["hop_2_superseded_facts"] == 1  # f1
        assert br["hop_3_downstream_facts"] == 1  # f3 superseded f2
        assert br["hop_3_downstream_decisions"] == 1  # dec3 based on f3
        assert br["affected_entities"] == 1
        assert br["affected_entity_names"] == ["PaymentService"]
        assert br["has_quarantined_facts"] is False
        assert br["total_affected_nodes"] == 5
        assert [f["id"] for f in traced["downstream_facts"]] == [f3["fact_id"]]
        assert [d["id"] for d in traced["downstream_decisions"]] == [dec3["decision_id"]]
        assert dec2["decision_id"] in {d["id"] for d in traced["decisions"]}
        assert f1["fact_id"] in {f["id"] for f in traced["supersedes_chain"]}
