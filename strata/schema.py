"""Relate graph schema definitions and idempotent initialization."""

from __future__ import annotations

from typing import Any

from strata.embedding import EMBEDDING_DIM, embed_fact

CONSTRAINT_STATEMENTS: dict[str, str] = {
    "entity_key": "CREATE CONSTRAINT entity_key IF NOT EXISTS FOR (e:Entity) REQUIRE e.key IS UNIQUE",
    "episode_id": "CREATE CONSTRAINT episode_id IF NOT EXISTS FOR (ep:Episode) REQUIRE ep.id IS UNIQUE",
    "fact_id": "CREATE CONSTRAINT fact_id IF NOT EXISTS FOR (f:Fact) REQUIRE f.id IS UNIQUE",
    "decision_id": "CREATE CONSTRAINT decision_id IF NOT EXISTS FOR (d:Decision) REQUIRE d.id IS UNIQUE",
    "review_id": "CREATE CONSTRAINT review_id IF NOT EXISTS FOR (r:Review) REQUIRE r.id IS UNIQUE",
}

INDEX_STATEMENTS: dict[str, str] = {
    "fact_slot": "CREATE INDEX fact_slot IF NOT EXISTS FOR (f:Fact) ON (f.slot)",
    "fact_text": "CREATE FULLTEXT INDEX fact_text IF NOT EXISTS FOR (f:Fact) ON EACH [f.text, f.slot]",
    "entity_text": "CREATE FULLTEXT INDEX entity_text IF NOT EXISTS FOR (e:Entity) ON EACH [e.name, e.key]",
    "fact_embedding": (
        "CREATE VECTOR INDEX fact_embedding IF NOT EXISTS FOR (f:Fact) ON (f.embedding) "
        f"OPTIONS {{indexConfig: {{`vector.dimensions`: {EMBEDDING_DIM}, `vector.similarity_function`: 'cosine'}}}}"
    ),
}

SCHEMA_STATEMENTS: list[str] = [
    *CONSTRAINT_STATEMENTS.values(),
    *INDEX_STATEMENTS.values(),
]


def _existing_schema_names(conn: Any, query: str) -> set[str] | None:
    try:
        cur = conn.execute(query)
        rows = cur.fetchall()
    except Exception:
        return None
    names: set[str] = set()
    for row in rows:
        if isinstance(row, dict) and row.get("name"):
            names.add(str(row["name"]))
        elif hasattr(row, "data"):
            data = row.data()
            if isinstance(data, dict) and data.get("name"):
                names.add(str(data["name"]))
    return names


def _facts_missing_embeddings(conn: Any) -> list[dict[str, Any]]:
    try:
        cur = conn.execute(
            "MATCH (f:Fact) WHERE f.embedding IS NULL "
            "OPTIONAL MATCH (f)-[:ABOUT]->(e:Entity) "
            "RETURN f.id AS id, f.slot AS slot, f.text AS text, "
            "collect(DISTINCT e.name) AS entities"
        )
        rows = cur.fetchall()
    except Exception:
        return []
    result: list[dict[str, Any]] = []
    for row in rows:
        data = row.data() if hasattr(row, "data") else row
        if isinstance(data, dict) and data.get("id"):
            result.append(data)
    return result


def ensure_schema(conn: Any) -> bool:
    """Apply missing Strata constraints, indexes, and fact embeddings without writing if already complete.

    Returns True when DDL or backfill writes were committed, False when the store was already up to date.
    """
    existing_constraints = _existing_schema_names(conn, "SHOW CONSTRAINTS")
    existing_indexes = _existing_schema_names(conn, "SHOW INDEXES")

    if existing_constraints is not None and existing_indexes is not None:
        missing_stmts = [
            stmt
            for name, stmt in CONSTRAINT_STATEMENTS.items()
            if name not in existing_constraints
        ] + [
            stmt
            for name, stmt in INDEX_STATEMENTS.items()
            if name not in existing_indexes
        ]
    else:
        missing_stmts = list(SCHEMA_STATEMENTS)

    missing_embeddings = _facts_missing_embeddings(conn)
    if not missing_stmts and not missing_embeddings:
        return False

    conn.autocommit = False
    try:
        for stmt in missing_stmts:
            conn.execute(stmt)
        for row in missing_embeddings:
            vec = embed_fact(
                slot=str(row.get("slot") or ""),
                text=str(row.get("text") or ""),
                entities=row.get("entities") or [],
            )
            conn.execute(
                f"MATCH (f:Fact {{id: $id}}) SET f.embedding = vector($vec, {EMBEDDING_DIM}, FLOAT32)",
                {"id": row["id"], "vec": vec},
            )
        conn.commit()
        return True
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
