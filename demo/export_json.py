"""Export a Strata .rl store to JSON for the in-browser Relate WASM playground.

Reads a *copy* of the store (Relate allows one process per .rl file, and the tracked demo file
must never be opened in place), dumps every node and relationship with all properties, and the
schema as replayable DDL. Typed values are tagged so the browser can rebuild them with Cypher:
datetimes -> datetime(), dates -> date(), vectors -> float lists.

Usage:
    python demo/export_json.py [--db demo/strata.rl] [--out landing/public/playground/strata-demo.json]
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
from pathlib import Path
import shutil
import tempfile
from typing import Any

import relate

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = ROOT / "demo" / "strata.rl"
DEFAULT_OUT = ROOT / "landing" / "public" / "playground" / "strata-demo.json"


def _iso(value: dt.datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=dt.timezone.utc)
    return value.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def _split_props(props: dict[str, Any]) -> dict[str, Any]:
    """Split properties into plain JSON values and typed buckets the importer converts back."""
    out: dict[str, Any] = {"props": {}}
    for key, value in props.items():
        if value is None:
            continue
        if isinstance(value, dt.datetime):
            out.setdefault("datetimes", {})[key] = _iso(value)
        elif isinstance(value, dt.date):
            out.setdefault("dates", {})[key] = value.isoformat()
        elif type(value).__name__ == "Vector":
            values = getattr(value, "values", value)
            out.setdefault("vectors", {})[key] = [float(x) for x in list(values)]
            out.setdefault("vectorTypes", {})[key] = {
                "dimension": int(getattr(value, "dimension", len(list(values)))),
                "coordinateType": str(getattr(value, "coordinate_type", "FLOAT32")),
            }
        elif isinstance(value, (str, int, float, bool)):
            out["props"][key] = value
        elif isinstance(value, (list, tuple)) and all(isinstance(x, (str, int, float, bool)) for x in value):
            out["props"][key] = list(value)
        elif hasattr(value, "isoformat"):
            out.setdefault("datetimes", {})[key] = str(value.isoformat())
        else:
            out["props"][key] = str(value)
    return out


def _rows(conn: Any, cypher: str) -> list[dict[str, Any]]:
    return [r.data() for r in conn.execute(cypher).fetchall()]


def _schema_statements(conn: Any) -> list[str]:
    """Rebuild DDL from SHOW CONSTRAINTS / SHOW INDEXES so new index kinds carry over on re-export."""
    stmts: list[str] = []
    owned: set[str] = set()
    try:
        constraints = _rows(conn, "SHOW CONSTRAINTS")
    except Exception:
        constraints = []
    for c in constraints:
        labels = c.get("labelsOrTypes") or []
        props = c.get("properties") or []
        if c.get("ownedIndex"):
            owned.add(c["ownedIndex"])
        if c.get("type") == "NODE_PROPERTY_UNIQUENESS" and len(labels) == 1 and props:
            req = ", ".join(f"n.{p}" for p in props)
            req = f"({req})" if len(props) > 1 else req
            stmts.append(f"CREATE CONSTRAINT {c['name']} IF NOT EXISTS FOR (n:{labels[0]}) REQUIRE {req} IS UNIQUE")
    indexes: list[dict[str, Any]] = []
    for query in ("SHOW INDEXES YIELD *", "SHOW INDEXES"):
        try:
            indexes = _rows(conn, query)
            break
        except Exception:
            continue
    for ix in indexes:
        name = ix.get("name")
        kind = (ix.get("type") or "").upper()
        labels = ix.get("labelsOrTypes") or []
        props = ix.get("properties") or []
        if not name or kind == "LOOKUP" or name in owned or ix.get("owningConstraint") or not labels or not props:
            continue
        if ix.get("createStatement"):
            # Relate's createStatement carries the full index config (vector dimensions, similarity).
            stmts.append(str(ix["createStatement"]))
        elif kind == "RANGE":
            on = ", ".join(f"n.{p}" for p in props)
            stmts.append(f"CREATE INDEX {name} IF NOT EXISTS FOR (n:{labels[0]}) ON ({on})")
        elif kind == "FULLTEXT":
            on = ", ".join(f"n.{p}" for p in props)
            stmts.append(f"CREATE FULLTEXT INDEX {name} IF NOT EXISTS FOR (n:{labels[0]}) ON EACH [{on}]")
        elif kind == "VECTOR":
            stmts.append(f"CREATE VECTOR INDEX {name} IF NOT EXISTS FOR (n:{labels[0]}) ON (n.{props[0]})")
    return stmts


def export(db: Path, out: Path) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="strata-export-", dir=os.environ.get("STRATA_EXPORT_TMP")) as tmp:
        copy = Path(tmp) / "export.rl"
        shutil.copy2(db, copy)
        conn = relate.connect(str(copy))
        try:
            nodes = [
                {"eid": r["eid"], "labels": r["labels"], **_split_props(r["props"])}
                for r in _rows(conn, "MATCH (n) RETURN elementId(n) AS eid, labels(n) AS labels, properties(n) AS props ORDER BY eid")
            ]
            rels = [
                {"type": r["type"], "start": r["s"], "end": r["e"], **_split_props(r["props"])}
                for r in _rows(
                    conn,
                    "MATCH (a)-[r]->(b) RETURN type(r) AS type, elementId(a) AS s, elementId(b) AS e, properties(r) AS props",
                )
            ]
            schema = _schema_statements(conn)
        finally:
            conn.close()

    payload = {
        "format": "strata-playground/v1",
        "source": db.name,
        "relate": getattr(relate, "__version__", None),
        "exportedAt": _iso(dt.datetime.now(dt.timezone.utc)),
        "schema": schema,
        "nodes": nodes,
        "rels": rels,
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    return {"out": str(out), "nodes": len(nodes), "rels": len(rels), "schema": len(schema)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--db", default=str(DEFAULT_DB))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args()
    print(json.dumps(export(Path(args.db).resolve(), Path(args.out).resolve())))


if __name__ == "__main__":
    main()
