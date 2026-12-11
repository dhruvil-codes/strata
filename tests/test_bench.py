"""Fast smoke tests for bench/corpus.json, bench/run_bench.py, and demo/strata-real.rl."""

from __future__ import annotations

import json
from pathlib import Path
import time

from bench.run_bench import load_corpus, render_markdown_report, run_benchmark
from strata.store import StrataStore

REPO_ROOT = Path(__file__).resolve().parent.parent
CORPUS_PATH = REPO_ROOT / "bench" / "corpus.json"
REAL_DEMO_DB = REPO_ROOT / "demo" / "strata-real.rl"


def test_corpus_schema_and_minimum_size() -> None:
    corpus = load_corpus(CORPUS_PATH)
    scenarios = corpus["scenarios"]
    assert len(scenarios) >= 30

    seen_ids: set[str] = set()
    seen_slots: set[tuple[str, str]] = set()
    for sc in scenarios:
        assert sc["id"] not in seen_ids
        seen_ids.add(sc["id"])

        slot_key = (sc["entity"].lower(), sc["slot"].lower())
        assert slot_key not in seen_slots
        seen_slots.add(slot_key)

        assert sc["current_source_url"].startswith("https://")
        assert sc["stale_source_url"].startswith("https://")
        assert sc["current_fact"].strip()
        assert sc["stale_fact"].strip()
        assert sc["current_valid_from"].endswith("Z")
        assert sc["verified_at"].endswith("Z")
        assert len(sc["decisions_on_stale"]) >= 2
        for qk in ("exact", "paraphrase", "typo"):
            assert sc["recall_queries"][qk].strip()

    assert len(corpus.get("unrelated_healthy", [])) >= 5


def test_run_bench_smoke_three_items(tmp_path: Path) -> None:
    out_dir = tmp_path / "out"
    tmp_db_dir = tmp_path / "work"

    t0 = time.perf_counter()
    results = run_benchmark(
        corpus_path=CORPUS_PATH,
        output_dir=out_dir,
        temp_dir=tmp_db_dir,
        limit=3,
        skip_scale=True,
        write_outputs=True,
    )
    elapsed = time.perf_counter() - t0
    assert elapsed < 20.0, f"Smoke benchmark took too long: {elapsed:.2f}s"

    assert (out_dir / "results.json").is_file()
    assert (out_dir / "RESULTS.md").is_file()
    parsed = json.loads((out_dir / "results.json").read_text(encoding="utf-8"))
    assert parsed["core"]["corpus_summary"]["scenarios"] == 3

    core = results["core"]
    assert core["before_remediation"]["strata"]["stale_answer_rate"] == 1.0
    assert core["before_remediation"]["latest_write_wins_kv"]["stale_answer_rate"] == 1.0

    assert core["time_travel"]["strata_as_of_accuracy"] == 1.0
    assert core["time_travel"]["bitemporal_truth_matched"] == 3
    assert core["time_travel"]["bitemporal_belief_facts_at_historical_ts"] == 0

    aft_strata = core["after_remediation"]["strata"]
    assert aft_strata["calls_per_bad_source"] == 1.0
    assert aft_strata["correct_restore_rate"] == 1.0
    assert aft_strata["stale_answer_rate_after"] == 0.0
    assert aft_strata["decisions_flagged_precision"] == 1.0
    assert aft_strata["decisions_flagged_recall"] == 1.0
    assert aft_strata["collateral_damage_facts"] == 0
    assert aft_strata["collateral_damage_decisions"] == 0

    assert core["after_remediation"]["latest_write_wins_kv"]["correct_restore_rate"] == 0.0

    md = render_markdown_report(results)
    assert "Strata Benchmark Results" in md
    assert "Global Recall Quality" in md


def test_real_demo_store_exists_and_open_incidents_traceable() -> None:
    assert REAL_DEMO_DB.is_file()
    size_bytes = REAL_DEMO_DB.stat().st_size
    assert size_bytes < 5 * 1024 * 1024, f"demo/strata-real.rl too large: {size_bytes} bytes"

    with StrataStore(REAL_DEMO_DB) as store:
        tr = store.trace("ep_stale_openai_v028")
        assert tr["target_kind"] == "Episode"
        assert len(tr["facts"]) == 2
        assert len(tr["decisions"]) == 4
