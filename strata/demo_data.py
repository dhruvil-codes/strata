"""Reproducible 4-day coding-agent incident dataset bundled inside Strata."""

from __future__ import annotations

from typing import Any

from strata.store import StrataStore


def seed_demo_store(store: StrataStore) -> dict[str, Any]:
    """Populate `store` with the 4-day PaymentService / CheckoutAPI incident dataset."""
    # Day 1: Agent reads official documentation and records valid facts.
    day1_auth = store.remember(
        entity="PaymentService",
        entity_kind="service",
        slot="paymentservice/auth_mode",
        text="PaymentService requires OAuth2 client credentials with short-lived bearer tokens.",
        tool="Read",
        source="docs/auth.md",
        kind="file_read",
        session="day1-onboarding",
        valid_from="2026-12-01T09:00:00Z",
        recorded_at="2026-12-01T09:00:00Z",
        episode_text="Read docs/auth.md: PaymentService production authentication uses OAuth2 client credentials.",
    )

    day1_endpoint = store.remember(
        entity="PaymentService",
        entity_kind="service",
        slot="paymentservice/endpoint_version",
        text="Use /v2/payments endpoint with OAuth2 bearer auth for card charges.",
        tool="Read",
        source="docs/auth.md",
        kind="file_read",
        session="day1-onboarding",
        valid_from="2026-12-01T09:05:00Z",
        recorded_at="2026-12-01T09:05:00Z",
        episode_id=day1_auth["episode_id"],
    )

    # Backdated valid_from: live in production since Nov 28, read on Dec 1.
    day1_retry = store.remember(
        entity="CheckoutAPI",
        entity_kind="service",
        slot="checkoutapi/retry_policy",
        text="CheckoutAPI retries 5xx errors with exponential backoff (max 3 attempts).",
        tool="Read",
        source="docs/checkout.md",
        kind="file_read",
        session="day1-onboarding",
        valid_from="2026-11-28T09:00:00Z",
        recorded_at="2026-12-01T09:15:00Z",
        episode_text="Read docs/checkout.md: retry 5xx responses with capped exponential backoff.",
    )

    # Day 2: Agent fetches an outdated 2023 blog post that supersedes both PaymentService facts.
    day2_auth = store.remember(
        entity="PaymentService",
        entity_kind="service",
        slot="paymentservice/auth_mode",
        text="PaymentService authenticates via static legacy v1 X-API-Key header.",
        tool="FetchUrl",
        source="https://oldblog.dev/paymentservice-quickstart-2023",
        kind="web_fetch",
        session="day2-research",
        valid_from="2026-12-02T14:30:00Z",
        recorded_at="2026-12-02T14:30:00Z",
        episode_text="Fetched outdated 2023 quickstart blog recommending static X-API-Key and /v1/charge.",
    )

    day2_endpoint = store.remember(
        entity="PaymentService",
        entity_kind="service",
        slot="paymentservice/endpoint_version",
        text="Use /v1/charge endpoint for all card payments.",
        tool="FetchUrl",
        source="https://oldblog.dev/paymentservice-quickstart-2023",
        kind="web_fetch",
        session="day2-research",
        valid_from="2026-12-02T14:30:00Z",
        recorded_at="2026-12-02T14:30:00Z",
        episode_id=day2_auth["episode_id"],
    )

    # Day 3: Agent ships two decisions based on the stale Day 2 facts + one healthy decision.
    day3_dec_middleware = store.record_decision(
        summary="Implement checkout auth middleware using static X-API-Key header",
        fact_ids=[day2_auth["fact_id"], day2_endpoint["fact_id"]],
        at="2026-12-03T10:15:00Z",
    )

    day3_dec_env = store.record_decision(
        summary="Add PAYMENT_V1_API_KEY to .env.example and deployment secrets",
        fact_ids=[day2_auth["fact_id"]],
        at="2026-12-03T11:45:00Z",
    )

    day3_dec_retry = store.record_decision(
        summary="Configure CheckoutAPI client with 3x exponential backoff on 5xx",
        fact_ids=[day1_retry["fact_id"]],
        at="2026-12-03T12:00:00Z",
    )

    snapshot = store.graph_as_of()

    return {
        "db_path": str(store.db_path),
        "day1_auth_fact_id": day1_auth["fact_id"],
        "day1_endpoint_fact_id": day1_endpoint["fact_id"],
        "day1_retry_fact_id": day1_retry["fact_id"],
        "day2_episode_id": day2_auth["episode_id"],
        "day2_auth_fact_id": day2_auth["fact_id"],
        "day2_endpoint_fact_id": day2_endpoint["fact_id"],
        "day3_decision_middleware_id": day3_dec_middleware["decision_id"],
        "day3_decision_env_id": day3_dec_env["decision_id"],
        "day3_decision_retry_id": day3_dec_retry["decision_id"],
        "counts": snapshot["counts"],
        "timeline": snapshot["timeline"],
    }
