"""Generate the reproducible 4-day Strata demo database at ./demo/strata.rl."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from strata.demo_data import seed_demo_store
from strata.store import StrataStore

DEFAULT_DEMO_DB = Path(__file__).resolve().parent / "strata.rl"


def build_demo_store(db_path: str | Path = DEFAULT_DEMO_DB) -> dict[str, Any]:
    """Create a fresh 4-day coding-agent incident dataset in a single .rl file."""
    target = Path(db_path).expanduser().resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        target.unlink()

    with StrataStore(target) as store:
        return seed_demo_store(store)


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate the Strata 4-day demo database.")
    parser.add_argument(
        "--db",
        default=str(DEFAULT_DEMO_DB),
        help=f"Output .rl file path (default: {DEFAULT_DEMO_DB})",
    )
    args = parser.parse_args()
    summary = build_demo_store(args.db)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
