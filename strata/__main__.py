"""Allow running Strata via `python -m strata` even if Scripts/ is not on PATH."""

from strata.cli import app

if __name__ == "__main__":
    app()
