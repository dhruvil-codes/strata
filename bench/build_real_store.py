"""Reproducibly build demo/strata-real.rl from bench/corpus.json.

Seeds all 40 verified real-world breaking-change scenarios and 10 unrelated healthy facts
across 20 ecosystems, simulates stale-doc poisoning and downstream code decisions,
quarantines 35 of the 38 bad sources so the graph shows historical Review/REJECTS audit trails,
and intentionally leaves 3 high-impact poisoned sources un-quarantined for interactive exploration:
  - https://docs.stripe.com/api/charges
  - https://github.com/openai/openai-python/blob/v0.28.1/README.md
  - https://github.com/kubernetes/website/blob/release-1.18/content/en/docs/concepts/services-networking/ingress.md
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from strata.store import StrataStore  # noqa: E402

UNQUARANTINED_DEMO_SOURCES = {
    "https://docs.stripe.com/api/charges": "ep_stale_stripe_charges",
    "https://github.com/openai/openai-python/blob/v0.28.1/README.md": "ep_stale_openai_v028",
    "https://github.com/kubernetes/website/blob/release-1.18/content/en/docs/concepts/services-networking/ingress.md": "ep_stale_k8s_ingress_118",
}

T_DAY1_SEED = "2026-11-10T09:00:00Z"
T_DAY2_POISON = "2026-11-12T14:30:00Z"
T_DAY3_DECISIONS = "2026-11-14T10:15:00Z"


def build_real_store(
    corpus_path: Path,
    db_path: Path,
    *,
    leave_unquarantined: dict[str, str] = UNQUARANTINED_DEMO_SOURCES,
) -> dict[str, Any]:
    corpus = json.loads(corpus_path.read_text(encoding="utf-8"))
    scenarios: list[dict[str, Any]] = corpus["scenarios"]
    healthy_items: list[dict[str, Any]] = corpus.get("unrelated_healthy", [])

    db_path = db_path.resolve()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    if db_path.exists():
        db_path.unlink()
    for sidecar in db_path.parent.glob(f"{db_path.name}-*"):
        sidecar.unlink(missing_ok=True)

    leave_set = set(leave_unquarantined)
    bad_source_to_ep: dict[str, str] = {}
    stale_fact_ids: dict[str, str] = {}
    healthy_fact_ids: dict[str, str] = {}

    with StrataStore(db_path) as store:
        # Day 1: Seed official current documentation facts + unrelated healthy facts in a batch.
        day1_facts: list[dict[str, Any]] = []
        for sc in scenarios:
            day1_facts.append(
                {
                    "entity": sc["entity"],
                    "entity_kind": sc.get("entity_kind", "library"),
                    "slot": sc["slot"],
                    "text": sc["current_fact"],
                    "tool": "FetchUrl",
                    "source": sc["current_source_url"],
                    "kind": "web_fetch",
                    "session": "day1-official-docs",
                    "valid_from": sc["current_valid_from"],
                    "recorded_at": T_DAY1_SEED,
                    "episode_text": f"Verified official docs ({sc['current_source_date']}): {sc['title']}",
                    "ref": f"good_{sc['id']}",
                }
            )
        for h in healthy_items:
            day1_facts.append(
                {
                    "entity": h["entity"],
                    "entity_kind": h.get("entity_kind", "library"),
                    "slot": h["slot"],
                    "text": h["text"],
                    "tool": "FetchUrl",
                    "source": h["source_url"],
                    "kind": "web_fetch",
                    "session": "day1-official-docs",
                    "valid_from": h["valid_from"],
                    "recorded_at": T_DAY1_SEED,
                    "episode_text": f"Official docs for {h['slot']}",
                    "ref": f"healthy_{h['id']}",
                }
            )

        day1_res = store.remember_batch(
            facts=day1_facts,
            session="day1-official-docs",
            tool="FetchUrl",
            kind="web_fetch",
            recorded_at=T_DAY1_SEED,
        )
        # Map healthy fact IDs by slot for Day 3 decisions.
        slot_to_healthy_fid = {
            f["slot"]: f["fact_id"] for f in day1_res["facts"]
        }
        for h in healthy_items:
            healthy_fact_ids[h["id"]] = slot_to_healthy_fid[h["slot"].lower()]

        # Day 2: Agent fetches stale docs / old version pages, poisoning each scenario slot.
        # Group scenarios sharing the same stale_source_url into one shared Episode.
        for sc in scenarios:
            stale_url = sc["stale_source_url"]
            existing_ep = bad_source_to_ep.get(stale_url) or leave_unquarantined.get(stale_url)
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
                episode_text=f"Fetched outdated documentation ({sc['stale_source_date']}): {stale_url}",
            )
            stale_fact_ids[sc["id"]] = res["fact_id"]
            if stale_url not in bad_source_to_ep:
                bad_source_to_ep[stale_url] = res["episode_id"]

        # Day 3: Record downstream code decisions based on poisoned facts + healthy decisions.
        for sc in scenarios:
            sfid = stale_fact_ids[sc["id"]]
            for dec_summary in sc["decisions_on_stale"]:
                store.record_decision(
                    summary=dec_summary,
                    fact_ids=[sfid],
                    at=T_DAY3_DECISIONS,
                )

        for h in healthy_items:
            store.record_decision(
                summary=h["decision"],
                fact_ids=[healthy_fact_ids[h["id"]]],
                at=T_DAY3_DECISIONS,
            )

        # Day 4: Audit quarantines 35 stale sources and leaves 3 open incidents for live exploration.
        quarantined_sources: list[str] = []
        open_incidents: list[dict[str, Any]] = []
        for stale_url, ep_id in bad_source_to_ep.items():
            if stale_url in leave_set:
                affected = [sc for sc in scenarios if sc["stale_source_url"] == stale_url]
                open_incidents.append(
                    {
                        "episode_id": ep_id,
                        "source": stale_url,
                        "entities": sorted({sc["entity"] for sc in affected}),
                        "slots": [sc["slot"] for sc in affected],
                        "stale_fact_ids": [stale_fact_ids[sc["id"]] for sc in affected],
                    }
                )
            else:
                store.quarantine(
                    ep_id,
                    reason=f"Outdated documentation source superseded by current release: {stale_url}",
                    by="security-audit",
                )
                quarantined_sources.append(stale_url)

        snap = store.graph_as_of()
        counts = snap["counts"]

    size_bytes = db_path.stat().st_size
    return {
        "db_path": str(db_path),
        "size_bytes": size_bytes,
        "size_kib": round(size_bytes / 1024.0, 1),
        "scenarios": len(scenarios),
        "healthy_facts": len(healthy_items),
        "quarantined_sources": len(quarantined_sources),
        "open_incidents": open_incidents,
        "counts": counts,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build demo/strata-real.rl from bench/corpus.json")
    parser.add_argument(
        "--corpus",
        type=Path,
        default=REPO_ROOT / "bench" / "corpus.json",
        help="Path to corpus.json",
    )
    parser.add_argument(
        "--db",
        type=Path,
        default=REPO_ROOT / "demo" / "strata-real.rl",
        help="Output Relate database path",
    )
    args = parser.parse_args(argv)

    summary = build_real_store(args.corpus, args.db)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
