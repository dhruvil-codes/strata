"""Bitemporal memory graph store backed by a single-file Relate database."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import re
import time
from typing import Any
import uuid

_STOP_WORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "by", "do", "for", "from",
    "how", "in", "is", "it", "of", "on", "or", "that", "the", "this", "to",
    "use", "used", "using", "was", "we", "what", "when", "where", "which", "with",
})


def _tokenize_query_parts(query: str) -> tuple[list[str], list[str]]:
    """Return (exact_terms, stem_terms) for multi-token Cypher recall and balanced ranking."""
    raw_words = [w.lower() for w in re.findall(r"[a-zA-Z0-9_./-]+", query)]
    exact_terms: list[str] = []
    stem_terms: list[str] = []
    seen_exact: set[str] = set()
    seen_stems: set[str] = set()
    for word in raw_words:
        parts = [p for p in re.split(r"[_./-]+", word) if len(p) >= 2]
        candidates = [word] if len(word) >= 2 else []
        candidates.extend(parts)
        for cand in candidates:
            if cand in _STOP_WORDS:
                continue
            if cand not in seen_exact:
                seen_exact.add(cand)
                exact_terms.append(cand)
            if len(cand) >= 7:
                stem = cand[:4]
                if stem not in _STOP_WORDS and stem not in seen_exact and stem not in seen_stems:
                    seen_stems.add(stem)
                    stem_terms.append(stem)
    return exact_terms, stem_terms


def _tokenize_query(query: str) -> list[str]:
    """Extract normalized lowercase search terms (exact terms followed by 4-char stems)."""
    exact_terms, stem_terms = _tokenize_query_parts(query)
    return exact_terms + [s for s in stem_terms if s not in exact_terms]

from strata.db_worker import RelateWorker
from strata.embedding import (
    EMBEDDING_DIM,
    VECTOR_MIN_SCORE,
    build_fulltext_query,
    embed_fact,
    embed_text,
)


def _build_conflict_record(
    *,
    slot: str,
    previous_fact_id: str,
    previous_text: str,
    previous_source: str,
    previous_tool: str,
    new_fact_id: str,
    new_text: str,
    new_source: str,
    new_tool: str,
) -> dict[str, Any] | None:
    """Return a conflict descriptor when a different source/tool supersedes an active slot."""
    prev_src = (previous_source or "").strip()
    new_src = (new_source or "").strip()
    prev_tl = (previous_tool or "").strip()
    new_tl = (new_tool or "").strip()
    if prev_src.lower() == new_src.lower() and prev_tl.lower() == new_tl.lower():
        return None
    if (previous_text or "").strip() == (new_text or "").strip():
        return None
    return {
        "slot": slot,
        "previous_fact_id": previous_fact_id,
        "previous_text": previous_text,
        "previous_source": prev_src,
        "previous_tool": prev_tl,
        "new_fact_id": new_fact_id,
        "new_text": new_text,
        "new_source": new_src,
        "new_tool": new_tl,
        "suggestion": (
            f"Conflicting sources on `{slot}`: {prev_src or 'unknown'} ({prev_tl or 'unknown'}) says "
            f'"{previous_text}"; {new_src or "unknown"} ({new_tl or "unknown"}) says "{new_text}". '
            "Show both sources to the user and ask which to trust before calling strata_quarantine."
        ),
    }


def utc_now_iso() -> str:
    """Return the current UTC time formatted as an ISO-8601 Z string."""
    return _iso(datetime.now(timezone.utc)) or ""


def parse_ts(value: str) -> datetime:
    """Parse an ISO-8601 timestamp string into a UTC-aware datetime."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Timestamp must be a non-empty ISO-8601 string")
    raw = value.strip()
    if raw.endswith(("Z", "z")):
        raw = raw[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError as exc:
        raise ValueError(f"Invalid ISO-8601 timestamp: {value!r}") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def normalize_ts(value: str) -> str:
    """Validate and normalize an ISO-8601 timestamp to canonical UTC Z format."""
    return _iso(parse_ts(value)) or ""


def _iso(value: Any) -> str | None:
    """Serialize a Relate datetime/Temporal/datetime object to an ISO-8601 UTC Z string."""
    if value is None:
        return None
    if isinstance(value, datetime):
        dt = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
        return dt.isoformat().replace("+00:00", "Z")
    if hasattr(value, "isoformat"):
        raw = str(value.isoformat())
        if raw.endswith("+00:00"):
            return raw[:-6] + "Z"
        return raw
    return str(value)


def _to_dt(value: Any) -> datetime | None:
    """Convert a Relate datetime/string value to a UTC-aware datetime for comparison."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    iso_val = _iso(value)
    return parse_ts(iso_val) if iso_val is not None else None


def _entity_node_id(key: str) -> str:
    return f"ent:{key}"


def _rows(conn: Any, cypher: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    cursor = conn.execute(cypher, params or {})
    return [record.data() for record in cursor.fetchall()]


class StrataStore:
    """Bitemporal agent memory store built on Relate by Neo4j."""

    def __init__(self, db_path: str | Path = "./strata.rl") -> None:
        self.db_path = Path(db_path).expanduser().resolve()
        self._worker = RelateWorker(self.db_path)
        # Initialize connection and schema eagerly so ./strata.rl exists immediately
        # and storage lock errors surface at open time.
        try:
            self._worker.run(lambda _conn: None)
        except Exception:
            self._worker.close()
            raise

    def ping(self) -> bool:
        """Verify the Relate connection is open, unlocked, and able to execute Cypher."""
        rows = self._worker.run(lambda conn: _rows(conn, "RETURN 1 AS ok"))
        return bool(rows and rows[0].get("ok") == 1)

    def close(self) -> None:
        """Close the underlying Relate connection and worker thread."""
        self._worker.close()

    def __enter__(self) -> StrataStore:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def remember(
        self,
        entity: str,
        slot: str,
        text: str,
        tool: str = "agent",
        source: str = "session",
        kind: str = "tool_call",
        session: str = "default",
        valid_from: str | None = None,
        recorded_at: str | None = None,
        entity_kind: str = "component",
        episode_id: str | None = None,
        episode_text: str | None = None,
    ) -> dict[str, Any]:
        """Record a new Fact with Episode provenance, superseding any active Fact in the same slot."""
        entity_name = entity.strip()
        slot_key = slot.strip().lower()
        fact_text = text.strip()
        if not entity_name:
            raise ValueError("entity must be non-empty")
        if not slot_key:
            raise ValueError("slot must be non-empty")
        if not fact_text:
            raise ValueError("text must be non-empty")

        entity_key = entity_name.lower()
        rec_ts = normalize_ts(recorded_at) if recorded_at is not None else utc_now_iso()
        val_ts = normalize_ts(valid_from) if valid_from is not None else rec_ts
        fact_id = f"fact_{uuid.uuid4().hex[:8]}"
        ep_id = episode_id.strip() if episode_id else f"ep_{uuid.uuid4().hex[:8]}"
        ep_body = episode_text if episode_text is not None else f"[{tool}] {source}: {fact_text}"

        def _op(conn: Any) -> dict[str, Any]:
            conn.execute(
                "MERGE (ent:Entity {key: $entity_key}) "
                "ON CREATE SET ent.name = $entity_name, ent.kind = $entity_kind",
                {
                    "entity_key": entity_key,
                    "entity_name": entity_name,
                    "entity_kind": entity_kind,
                },
            )

            existing_ep = _rows(
                conn,
                "MATCH (ep:Episode {id: $ep_id}) RETURN ep.id AS id",
                {"ep_id": ep_id},
            )
            if existing_ep:
                conn.execute(
                    "MATCH (ep:Episode {id: $ep_id}), (ent:Entity {key: $entity_key}) "
                    "MERGE (ep)-[:MENTIONS]->(ent)",
                    {"ep_id": ep_id, "entity_key": entity_key},
                )
            else:
                conn.execute(
                    "MATCH (ent:Entity {key: $entity_key}) "
                    "CREATE (ep:Episode {"
                    "  id: $ep_id, session: $session, kind: $kind, "
                    "  tool: $tool, source: $source, at: datetime($recorded_at), text: $ep_text"
                    "})-[:MENTIONS]->(ent)",
                    {
                        "entity_key": entity_key,
                        "ep_id": ep_id,
                        "session": session,
                        "kind": kind,
                        "tool": tool,
                        "source": source,
                        "recorded_at": rec_ts,
                        "ep_text": ep_body,
                    },
                )

            fact_vec = embed_fact(entities=entity_name, slot=slot_key, text=fact_text)
            conn.execute(
                "MATCH (ep:Episode {id: $ep_id}), (ent:Entity {key: $entity_key}) "
                "CREATE (new:Fact {"
                "  id: $fact_id, slot: $slot, text: $text, "
                f"  embedding: vector($embedding, {EMBEDDING_DIM}, FLOAT32), "
                "  validFrom: datetime($valid_from), validTo: null, "
                "  recordedAt: datetime($recorded_at), closedAt: null, "
                "  status: 'active'"
                "}) "
                "CREATE (new)-[:FROM]->(ep) "
                "CREATE (new)-[:ABOUT]->(ent)",
                {
                    "ep_id": ep_id,
                    "entity_key": entity_key,
                    "fact_id": fact_id,
                    "slot": slot_key,
                    "text": fact_text,
                    "embedding": fact_vec,
                    "valid_from": val_ts,
                    "recorded_at": rec_ts,
                },
            )

            superseded_rows = _rows(
                conn,
                "MATCH (old:Fact {slot: $slot})-[:ABOUT]->(:Entity {key: $entity_key}), "
                "(new:Fact {id: $fact_id}) "
                "WHERE old.id <> $fact_id AND old.closedAt IS NULL AND old.status = 'active' "
                "OPTIONAL MATCH (old)-[:FROM]->(old_ep:Episode) "
                "SET old.validTo = datetime($valid_from), "
                "    old.closedAt = datetime($recorded_at), "
                "    old.status = 'superseded' "
                "CREATE (new)-[:SUPERSEDES]->(old) "
                "RETURN old.id AS superseded_id, old.text AS previous_text, "
                "       old_ep.source AS previous_source, old_ep.tool AS previous_tool",
                {
                    "slot": slot_key,
                    "entity_key": entity_key,
                    "fact_id": fact_id,
                    "valid_from": val_ts,
                    "recorded_at": rec_ts,
                },
            )
            superseded_id = superseded_rows[0]["superseded_id"] if superseded_rows else None
            conflicts: list[dict[str, Any]] = []
            for row in superseded_rows:
                conflict = _build_conflict_record(
                    slot=slot_key,
                    previous_fact_id=row["superseded_id"],
                    previous_text=str(row.get("previous_text") or ""),
                    previous_source=str(row.get("previous_source") or ""),
                    previous_tool=str(row.get("previous_tool") or ""),
                    new_fact_id=fact_id,
                    new_text=fact_text,
                    new_source=source,
                    new_tool=tool,
                )
                if conflict is not None:
                    conflicts.append(conflict)

            return {
                "fact_id": fact_id,
                "episode_id": ep_id,
                "entity_key": entity_key,
                "slot": slot_key,
                "superseded_fact_id": superseded_id,
                "conflicts": conflicts,
            }

        return self._worker.tx(_op)

    def remember_batch(
        self,
        facts: list[dict[str, Any]],
        decisions: list[dict[str, Any]] | None = None,
        *,
        session: str = "default",
        tool: str = "agent",
        source: str = "session",
        kind: str = "tool_call",
        recorded_at: str | None = None,
    ) -> dict[str, Any]:
        """Record multiple Facts and optional linked Decisions in one atomic transaction."""
        if not isinstance(facts, list):
            raise ValueError("facts must be a list of fact objects")
        decision_items = decisions if decisions is not None else []
        if not isinstance(decision_items, list):
            raise ValueError("decisions must be a list of decision objects")

        t0 = time.perf_counter()
        batch_rec_ts = normalize_ts(recorded_at) if recorded_at is not None else utc_now_iso()

        normalized_facts: list[dict[str, Any]] = []
        seen_refs: set[str] = set()
        for idx, raw in enumerate(facts):
            if not isinstance(raw, dict):
                raise ValueError(f"facts[{idx}] must be an object")
            entity_name = str(raw.get("entity", "")).strip()
            slot_key = str(raw.get("slot", "")).strip().lower()
            fact_text = str(raw.get("text", "")).strip()
            if not entity_name:
                raise ValueError(f"facts[{idx}].entity must be non-empty")
            if not slot_key:
                raise ValueError(f"facts[{idx}].slot must be non-empty")
            if not fact_text:
                raise ValueError(f"facts[{idx}].text must be non-empty")

            raw_ref = raw.get("ref")
            item_ref = str(raw_ref).strip() if raw_ref is not None and str(raw_ref).strip() else None
            if item_ref is not None:
                if item_ref in seen_refs:
                    raise ValueError(f"Duplicate fact ref in batch: {item_ref!r}")
                seen_refs.add(item_ref)

            item_rec_ts = (
                normalize_ts(raw["recorded_at"])
                if raw.get("recorded_at") is not None
                else batch_rec_ts
            )
            item_val_ts = (
                normalize_ts(raw["valid_from"])
                if raw.get("valid_from") is not None
                else item_rec_ts
            )
            item_tool = str(raw.get("tool") or tool).strip() or "agent"
            item_source = str(raw.get("source") or source).strip() or "session"
            item_kind = str(raw.get("kind") or kind).strip() or "tool_call"
            item_session = str(raw.get("session") or session).strip() or "default"
            item_entity_kind = str(raw.get("entity_kind") or "component").strip() or "component"
            raw_ep_id = raw.get("episode_id")
            explicit_ep_id = (
                str(raw_ep_id).strip() if raw_ep_id is not None and str(raw_ep_id).strip() else None
            )
            ep_text = raw.get("episode_text")
            ep_body = (
                str(ep_text)
                if ep_text is not None
                else f"[{item_tool}] {item_source}: {fact_text}"
            )

            normalized_facts.append(
                {
                    "entity_name": entity_name,
                    "entity_key": entity_name.lower(),
                    "entity_kind": item_entity_kind,
                    "slot": slot_key,
                    "text": fact_text,
                    "ref": item_ref,
                    "tool": item_tool,
                    "source": item_source,
                    "kind": item_kind,
                    "session": item_session,
                    "recorded_at": item_rec_ts,
                    "valid_from": item_val_ts,
                    "explicit_episode_id": explicit_ep_id,
                    "episode_text": ep_body,
                }
            )

        normalized_decisions: list[dict[str, Any]] = []
        for idx, raw in enumerate(decision_items):
            if not isinstance(raw, dict):
                raise ValueError(f"decisions[{idx}] must be an object")
            summary = str(raw.get("summary", "")).strip()
            if not summary:
                raise ValueError(f"decisions[{idx}].summary must be non-empty")
            dec_at = normalize_ts(raw["at"]) if raw.get("at") is not None else batch_rec_ts

            raw_fact_ids = raw.get("fact_ids") or []
            raw_fact_refs = raw.get("fact_refs") or []
            raw_fact_slots = raw.get("fact_slots") or []
            if not isinstance(raw_fact_ids, list):
                raise ValueError(f"decisions[{idx}].fact_ids must be a list")
            if not isinstance(raw_fact_refs, list):
                raise ValueError(f"decisions[{idx}].fact_refs must be a list")
            if not isinstance(raw_fact_slots, list):
                raise ValueError(f"decisions[{idx}].fact_slots must be a list")

            clean_fact_ids = [str(f).strip() for f in raw_fact_ids if f and str(f).strip()]
            clean_fact_refs = [str(r).strip() for r in raw_fact_refs if r and str(r).strip()]
            clean_fact_slots = [str(s).strip() for s in raw_fact_slots if s and str(s).strip()]
            if not (clean_fact_ids or clean_fact_refs or clean_fact_slots):
                raise ValueError(
                    f"decisions[{idx}] must link to at least one fact via fact_ids, fact_refs, or fact_slots"
                )

            dec_entity = str(raw.get("entity") or "").strip()
            normalized_decisions.append(
                {
                    "summary": summary,
                    "at": dec_at,
                    "entity_key": dec_entity.lower() if dec_entity else None,
                    "fact_ids": clean_fact_ids,
                    "fact_refs": clean_fact_refs,
                    "fact_slots": clean_fact_slots,
                }
            )

        def _op(conn: Any) -> dict[str, Any]:
            episode_cache: dict[tuple[str, str, str, str, str], str] = {}
            created_episodes: set[str] = set()
            ref_to_fact_id: dict[str, str] = {}
            slot_to_latest_fact_id: dict[str, str] = {}
            entity_slot_to_latest_fact_id: dict[tuple[str, str], str] = {}
            fact_results: list[dict[str, Any]] = []
            batch_conflicts: list[dict[str, Any]] = []
            superseded_count = 0

            for item in normalized_facts:
                fact_id = f"fact_{uuid.uuid4().hex[:8]}"

                conn.execute(
                    "MERGE (ent:Entity {key: $entity_key}) "
                    "ON CREATE SET ent.name = $entity_name, ent.kind = $entity_kind",
                    {
                        "entity_key": item["entity_key"],
                        "entity_name": item["entity_name"],
                        "entity_kind": item["entity_kind"],
                    },
                )

                explicit_ep = item["explicit_episode_id"]
                if explicit_ep is not None:
                    ep_id = explicit_ep
                    existing_ep = (
                        True
                        if ep_id in created_episodes
                        else bool(
                            _rows(
                                conn,
                                "MATCH (ep:Episode {id: $ep_id}) RETURN ep.id AS id",
                                {"ep_id": ep_id},
                            )
                        )
                    )
                    if existing_ep:
                        conn.execute(
                            "MATCH (ep:Episode {id: $ep_id}), (ent:Entity {key: $entity_key}) "
                            "MERGE (ep)-[:MENTIONS]->(ent)",
                            {"ep_id": ep_id, "entity_key": item["entity_key"]},
                        )
                    else:
                        conn.execute(
                            "MATCH (ent:Entity {key: $entity_key}) "
                            "CREATE (ep:Episode {"
                            "  id: $ep_id, session: $session, kind: $kind, "
                            "  tool: $tool, source: $source, at: datetime($recorded_at), text: $ep_text"
                            "})-[:MENTIONS]->(ent)",
                            {
                                "entity_key": item["entity_key"],
                                "ep_id": ep_id,
                                "session": item["session"],
                                "kind": item["kind"],
                                "tool": item["tool"],
                                "source": item["source"],
                                "recorded_at": item["recorded_at"],
                                "ep_text": item["episode_text"],
                            },
                        )
                        created_episodes.add(ep_id)
                else:
                    ep_key = (
                        item["session"],
                        item["tool"],
                        item["source"],
                        item["kind"],
                        item["recorded_at"],
                    )
                    cached_ep = episode_cache.get(ep_key)
                    if cached_ep is not None:
                        ep_id = cached_ep
                        conn.execute(
                            "MATCH (ep:Episode {id: $ep_id}), (ent:Entity {key: $entity_key}) "
                            "MERGE (ep)-[:MENTIONS]->(ent)",
                            {"ep_id": ep_id, "entity_key": item["entity_key"]},
                        )
                    else:
                        ep_id = f"ep_{uuid.uuid4().hex[:8]}"
                        conn.execute(
                            "MATCH (ent:Entity {key: $entity_key}) "
                            "CREATE (ep:Episode {"
                            "  id: $ep_id, session: $session, kind: $kind, "
                            "  tool: $tool, source: $source, at: datetime($recorded_at), text: $ep_text"
                            "})-[:MENTIONS]->(ent)",
                            {
                                "entity_key": item["entity_key"],
                                "ep_id": ep_id,
                                "session": item["session"],
                                "kind": item["kind"],
                                "tool": item["tool"],
                                "source": item["source"],
                                "recorded_at": item["recorded_at"],
                                "ep_text": item["episode_text"],
                            },
                        )
                        episode_cache[ep_key] = ep_id
                        created_episodes.add(ep_id)

                fact_vec = embed_fact(
                    entities=item["entity_name"],
                    slot=item["slot"],
                    text=item["text"],
                )
                conn.execute(
                    "MATCH (ep:Episode {id: $ep_id}), (ent:Entity {key: $entity_key}) "
                    "CREATE (new:Fact {"
                    "  id: $fact_id, slot: $slot, text: $text, "
                    f"  embedding: vector($embedding, {EMBEDDING_DIM}, FLOAT32), "
                    "  validFrom: datetime($valid_from), validTo: null, "
                    "  recordedAt: datetime($recorded_at), closedAt: null, "
                    "  status: 'active'"
                    "}) "
                    "CREATE (new)-[:FROM]->(ep) "
                    "CREATE (new)-[:ABOUT]->(ent)",
                    {
                        "ep_id": ep_id,
                        "entity_key": item["entity_key"],
                        "fact_id": fact_id,
                        "slot": item["slot"],
                        "text": item["text"],
                        "embedding": fact_vec,
                        "valid_from": item["valid_from"],
                        "recorded_at": item["recorded_at"],
                    },
                )

                superseded_rows = _rows(
                    conn,
                    "MATCH (old:Fact {slot: $slot})-[:ABOUT]->(:Entity {key: $entity_key}), "
                    "(new:Fact {id: $fact_id}) "
                    "WHERE old.id <> $fact_id AND old.closedAt IS NULL AND old.status = 'active' "
                    "OPTIONAL MATCH (old)-[:FROM]->(old_ep:Episode) "
                    "SET old.validTo = datetime($valid_from), "
                    "    old.closedAt = datetime($recorded_at), "
                    "    old.status = 'superseded' "
                    "CREATE (new)-[:SUPERSEDES]->(old) "
                    "RETURN old.id AS superseded_id, old.text AS previous_text, "
                    "       old_ep.source AS previous_source, old_ep.tool AS previous_tool",
                    {
                        "slot": item["slot"],
                        "entity_key": item["entity_key"],
                        "fact_id": fact_id,
                        "valid_from": item["valid_from"],
                        "recorded_at": item["recorded_at"],
                    },
                )
                superseded_id = superseded_rows[0]["superseded_id"] if superseded_rows else None
                if superseded_id is not None:
                    superseded_count += 1
                for srow in superseded_rows:
                    conflict = _build_conflict_record(
                        slot=item["slot"],
                        previous_fact_id=srow["superseded_id"],
                        previous_text=str(srow.get("previous_text") or ""),
                        previous_source=str(srow.get("previous_source") or ""),
                        previous_tool=str(srow.get("previous_tool") or ""),
                        new_fact_id=fact_id,
                        new_text=item["text"],
                        new_source=item["source"],
                        new_tool=item["tool"],
                    )
                    if conflict is not None:
                        batch_conflicts.append(conflict)

                slot_to_latest_fact_id[item["slot"]] = fact_id
                entity_slot_to_latest_fact_id[(item["entity_key"], item["slot"])] = fact_id
                if item["ref"] is not None:
                    ref_to_fact_id[item["ref"]] = fact_id

                fact_results.append(
                    {
                        "fact_id": fact_id,
                        "episode_id": ep_id,
                        "entity_key": item["entity_key"],
                        "slot": item["slot"],
                        "ref": item["ref"],
                        "superseded_fact_id": superseded_id,
                    }
                )

            decision_results: list[dict[str, Any]] = []
            for dec in normalized_decisions:
                resolved_ids: list[str] = list(dec["fact_ids"])
                for ref in dec["fact_refs"]:
                    if ref not in ref_to_fact_id:
                        raise LookupError(f"Unknown batch fact_ref: {ref!r}")
                    resolved_ids.append(ref_to_fact_id[ref])
                for raw_slot in dec["fact_slots"]:
                    if "::" in raw_slot:
                        ent_part, slot_part = raw_slot.split("::", 1)
                        scoped_entity_key: str | None = ent_part.strip().lower()
                        slot = slot_part.strip().lower()
                    else:
                        scoped_entity_key = dec["entity_key"]
                        slot = raw_slot.lower()

                    if scoped_entity_key is not None:
                        pair = (scoped_entity_key, slot)
                        if pair in entity_slot_to_latest_fact_id:
                            resolved_ids.append(entity_slot_to_latest_fact_id[pair])
                        else:
                            active_slot = _rows(
                                conn,
                                "MATCH (f:Fact {slot: $slot})-[:ABOUT]->(e:Entity {key: $entity_key}) "
                                "WHERE f.closedAt IS NULL AND f.status = 'active' "
                                "RETURN f.id AS id ORDER BY f.recordedAt DESC LIMIT 1",
                                {"slot": slot, "entity_key": scoped_entity_key},
                            )
                            if not active_slot:
                                raise LookupError(f"Unknown fact_slot: {raw_slot!r}")
                            resolved_ids.append(active_slot[0]["id"])
                    elif slot in slot_to_latest_fact_id:
                        resolved_ids.append(slot_to_latest_fact_id[slot])
                    else:
                        active_slot = _rows(
                            conn,
                            "MATCH (f:Fact {slot: $slot}) "
                            "WHERE f.closedAt IS NULL AND f.status = 'active' "
                            "RETURN f.id AS id ORDER BY f.recordedAt DESC LIMIT 1",
                            {"slot": slot},
                        )
                        if not active_slot:
                            raise LookupError(f"Unknown fact_slot: {raw_slot!r}")
                        resolved_ids.append(active_slot[0]["id"])

                unique_fact_ids = list(dict.fromkeys(resolved_ids))
                if not unique_fact_ids:
                    raise ValueError(
                        f"Decision {dec['summary']!r} resolved to no facts; provide at least one fact_id, fact_ref, or fact_slot"
                    )
                matched_facts: list[dict[str, Any]] = []
                if unique_fact_ids:
                    matched_facts = _rows(
                        conn,
                        "MATCH (f:Fact) WHERE f.id IN $fact_ids RETURN f.id AS id, f.status AS status",
                        {"fact_ids": unique_fact_ids},
                    )
                    found_ids = {row["id"] for row in matched_facts}
                    missing = [fid for fid in unique_fact_ids if fid not in found_ids]
                    if missing:
                        raise LookupError(f"Fact(s) not found: {', '.join(missing)}")

                status = (
                    "poisoned"
                    if any(row["status"] == "quarantined" for row in matched_facts)
                    else "ok"
                )
                dec_id = f"dec_{uuid.uuid4().hex[:8]}"
                conn.execute(
                    "CREATE (d:Decision {id: $dec_id, summary: $summary, at: datetime($at), status: $status})",
                    {
                        "dec_id": dec_id,
                        "summary": dec["summary"],
                        "at": dec["at"],
                        "status": status,
                    },
                )
                if unique_fact_ids:
                    conn.execute(
                        "MATCH (d:Decision {id: $dec_id}), (f:Fact) "
                        "WHERE f.id IN $fact_ids "
                        "CREATE (d)-[:BASED_ON]->(f)",
                        {"dec_id": dec_id, "fact_ids": unique_fact_ids},
                    )
                decision_results.append(
                    {
                        "decision_id": dec_id,
                        "status": status,
                        "fact_ids": unique_fact_ids,
                    }
                )

            return {
                "facts": fact_results,
                "decisions": decision_results,
                "conflicts": batch_conflicts,
                "counts": {
                    "facts_created": len(fact_results),
                    "episodes_created": len(created_episodes),
                    "decisions_created": len(decision_results),
                    "superseded": superseded_count,
                },
            }

        if not normalized_facts and not normalized_decisions:
            return {
                "facts": [],
                "decisions": [],
                "conflicts": [],
                "counts": {
                    "facts_created": 0,
                    "episodes_created": 0,
                    "decisions_created": 0,
                    "superseded": 0,
                },
                "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            }

        payload = self._worker.tx(_op)
        payload["elapsed_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
        return payload

    def record_decision(
        self,
        summary: str,
        fact_ids: list[str],
        at: str | None = None,
    ) -> dict[str, Any]:
        """Record a Decision linked via BASED_ON to one or more Facts."""
        clean_summary = summary.strip()
        if not clean_summary:
            raise ValueError("summary must be non-empty")

        if not isinstance(fact_ids, list):
            raise ValueError("fact_ids must be a non-empty list of fact IDs")
        unique_fact_ids = list(
            dict.fromkeys(
                str(fid).strip() for fid in fact_ids if fid is not None and str(fid).strip()
            )
        )
        if not unique_fact_ids:
            raise ValueError("fact_ids must contain at least one non-empty fact ID")
        at_ts = normalize_ts(at) if at is not None else utc_now_iso()
        dec_id = f"dec_{uuid.uuid4().hex[:8]}"

        def _op(conn: Any) -> dict[str, Any]:
            matched_facts: list[dict[str, Any]] = []
            if unique_fact_ids:
                matched_facts = _rows(
                    conn,
                    "MATCH (f:Fact) WHERE f.id IN $fact_ids RETURN f.id AS id, f.status AS status",
                    {"fact_ids": unique_fact_ids},
                )
                found_ids = {row["id"] for row in matched_facts}
                missing = [fid for fid in unique_fact_ids if fid not in found_ids]
                if missing:
                    raise LookupError(f"Fact(s) not found: {', '.join(missing)}")

            status = (
                "poisoned"
                if any(row["status"] == "quarantined" for row in matched_facts)
                else "ok"
            )

            conn.execute(
                "CREATE (d:Decision {id: $dec_id, summary: $summary, at: datetime($at), status: $status})",
                {
                    "dec_id": dec_id,
                    "summary": clean_summary,
                    "at": at_ts,
                    "status": status,
                },
            )

            if unique_fact_ids:
                conn.execute(
                    "MATCH (d:Decision {id: $dec_id}), (f:Fact) "
                    "WHERE f.id IN $fact_ids "
                    "CREATE (d)-[:BASED_ON]->(f)",
                    {"dec_id": dec_id, "fact_ids": unique_fact_ids},
                )

            return {
                "decision_id": dec_id,
                "status": status,
                "fact_ids": unique_fact_ids,
            }

        return self._worker.tx(_op)

    def recall_with_meta(
        self,
        query: str | None = "",
        entity: str | None = None,
        as_of: str | None = None,
        limit: int = 20,
    ) -> tuple[list[dict[str, Any]], str, str | None]:
        """Recall matching facts using Relate hybrid FULLTEXT + VECTOR SEARCH with RRF."""
        if limit < 1:
            raise ValueError("limit must be >= 1")
        as_of_ts = normalize_ts(as_of) if as_of is not None else None
        q = (query or "").strip()
        ent_filter = entity.strip().lower() if entity and entity.strip() else None

        where_parts: list[str] = []
        params: dict[str, Any] = {"limit": limit}

        if as_of_ts is None:
            where_parts.append("f.closedAt IS NULL AND f.status = 'active'")
        else:
            where_parts.append(
                "f.recordedAt <= datetime($as_of)\n"
                "  AND (f.closedAt IS NULL OR f.closedAt > datetime($as_of))\n"
                "  AND f.status <> 'quarantined'"
            )
            params["as_of"] = as_of_ts

        if ent_filter is not None:
            where_parts.append(
                "EXISTS {\n"
                "    (f)-[:ABOUT]->(ef:Entity)\n"
                "    WHERE toLower(ef.key) = toLower($entity)\n"
                "       OR toLower(ef.name) = toLower($entity)\n"
                "  }"
            )
            params["entity"] = ent_filter

        where_clause = "\n  AND ".join(where_parts)

        projection_tail = (
            "CALL (f) {\n"
            "  OPTIONAL MATCH (f)-[:ABOUT]->(e:Entity)\n"
            "  RETURN collect(DISTINCT {key: e.key, name: e.name, kind: e.kind}) AS about\n"
            "}\n"
            "CALL (f) {\n"
            "  OPTIONAL MATCH (f)-[:FROM]->(ep:Episode)\n"
            "  RETURN ep.id AS ep_id, ep.session AS ep_session, ep.kind AS ep_kind,\n"
            "         ep.tool AS ep_tool, ep.source AS ep_source, ep.at AS ep_at,\n"
            "         ep.text AS ep_text\n"
            "  LIMIT 1\n"
            "}\n"
            "CALL (f) {\n"
            "  OPTIONAL MATCH (f)-[:SUPERSEDES]->(prev:Fact)\n"
            "  RETURN prev.id AS prev_id, prev.text AS prev_text\n"
            "  LIMIT 1\n"
            "}\n"
        )

        if not q:
            cypher = (
                "MATCH (f:Fact)\n"
                f"WHERE {where_clause}\n"
                + projection_tail
                + "RETURN f.id AS id, f.slot AS slot, f.text AS text, f.status AS status,\n"
                "       f.validFrom AS valid_from, f.validTo AS valid_to,\n"
                "       f.recordedAt AS recorded_at, f.closedAt AS closed_at,\n"
                "       about, ep_id, ep_session, ep_kind, ep_tool, ep_source,\n"
                "       ep_at, ep_text, prev_id, prev_text\n"
                "ORDER BY f.recordedAt DESC\n"
                "LIMIT $limit"
            )
        else:
            ft_query = build_fulltext_query(q)
            if not ft_query:
                return [], "-- Empty search query tokens", as_of_ts
            params["ft_q"] = ft_query
            params["vec"] = embed_text(q)
            params["vec_min"] = VECTOR_MIN_SCORE
            params["k"] = max(limit * 5, 64)
            cypher = (
                "CALL () {\n"
                "  MATCH (f:Fact)\n"
                "  SEARCH f IN (FULLTEXT INDEX fact_text FOR $ft_q LIMIT $k) SCORE AS s\n"
                "  WITH collect({f: f, s: s}) AS hits\n"
                "  UNWIND range(0, size(hits) - 1) AS i\n"
                "  RETURN hits[i].f AS f, 1.0 / (60.0 + i + 1) AS rrf,\n"
                "         hits[i].s AS ft_s, 0.0 AS vec_s\n"
                "  UNION ALL\n"
                "  MATCH (e:Entity)\n"
                "  SEARCH e IN (FULLTEXT INDEX entity_text FOR $ft_q LIMIT $k) SCORE AS s\n"
                "  MATCH (f:Fact)-[:ABOUT]->(e)\n"
                "  WITH collect(DISTINCT f) AS hits\n"
                "  UNWIND range(0, size(hits) - 1) AS i\n"
                "  RETURN hits[i] AS f, 0.85 / (60.0 + i + 1) AS rrf,\n"
                "         0.5 AS ft_s, 0.0 AS vec_s\n"
                "  UNION ALL\n"
                "  MATCH (f:Fact)\n"
                f"  SEARCH f IN (VECTOR INDEX fact_embedding FOR vector($vec, {EMBEDDING_DIM}, FLOAT32) LIMIT $k) SCORE AS s\n"
                "  WHERE s >= $vec_min\n"
                "  WITH collect({f: f, s: s}) AS hits\n"
                "  UNWIND range(0, size(hits) - 1) AS i\n"
                "  RETURN hits[i].f AS f, 1.0 / (60.0 + i + 1) AS rrf,\n"
                "         0.0 AS ft_s, hits[i].s AS vec_s\n"
                "}\n"
                "WITH f, sum(rrf) AS score, max(ft_s) AS ft_score, max(vec_s) AS vec_score\n"
                f"WHERE {where_clause}\n"
                + projection_tail
                + "RETURN f.id AS id, f.slot AS slot, f.text AS text, f.status AS status,\n"
                "       f.validFrom AS valid_from, f.validTo AS valid_to,\n"
                "       f.recordedAt AS recorded_at, f.closedAt AS closed_at,\n"
                "       score, ft_score, vec_score,\n"
                "       about, ep_id, ep_session, ep_kind, ep_tool, ep_source,\n"
                "       ep_at, ep_text, prev_id, prev_text\n"
                "ORDER BY score DESC, f.recordedAt DESC\n"
                "LIMIT $limit"
            )

        def _op(conn: Any) -> list[dict[str, Any]]:
            raw_rows = _rows(conn, cypher, params)
            results: list[dict[str, Any]] = []
            seen_ids: set[str] = set()

            for row in raw_rows:
                fid = row["id"]
                if fid in seen_ids:
                    continue
                seen_ids.add(fid)

                about_list = [
                    {
                        "key": item["key"],
                        "name": item["name"],
                        "kind": item["kind"],
                    }
                    for item in (row.get("about") or [])
                    if item and item.get("key") is not None
                ]
                from_episode = (
                    {
                        "id": row["ep_id"],
                        "session": row["ep_session"],
                        "kind": row["ep_kind"],
                        "tool": row["ep_tool"],
                        "source": row["ep_source"],
                        "at": _iso(row["ep_at"]),
                        "text": row["ep_text"],
                    }
                    if row.get("ep_id") is not None
                    else None
                )
                supersedes = (
                    {"id": row["prev_id"], "text": row["prev_text"]}
                    if row.get("prev_id") is not None
                    else None
                )

                fact_obj: dict[str, Any] = {
                    "id": fid,
                    "slot": row["slot"],
                    "text": row["text"],
                    "status": row["status"],
                    "valid_from": _iso(row["valid_from"]),
                    "valid_to": _iso(row["valid_to"]),
                    "recorded_at": _iso(row["recorded_at"]),
                    "closed_at": _iso(row["closed_at"]),
                    "about": about_list,
                    "from_episode": from_episode,
                    "supersedes": supersedes,
                }
                if q and row.get("score") is not None:
                    fact_obj["score"] = round(float(row["score"]), 6)
                results.append(fact_obj)

            return results[:limit]

        facts = self._worker.run(_op)
        return facts, cypher, as_of_ts

    def context_briefing(
        self,
        query: str = "",
        entity: str | None = None,
        limit: int = 30,
    ) -> dict[str, Any]:
        """Build a compact, structured + Markdown project memory briefing for coding agents."""
        facts, cypher_used, _ = self.recall_with_meta(query=query, entity=entity, limit=limit)
        matched_entity_keys = {
            str(a["key"]) for f in facts for a in (f.get("about") or []) if a.get("key")
        }

        def _load_extra(conn: Any) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, int]]:
            decisions = _rows(
                conn,
                "MATCH (d:Decision) "
                "OPTIONAL MATCH (d)-[:BASED_ON]->(f:Fact)-[:ABOUT]->(e:Entity) "
                "RETURN d.id AS id, d.summary AS summary, d.at AS at, d.status AS status, "
                "collect(DISTINCT e.name) AS entities "
                "ORDER BY d.at DESC LIMIT $dlim",
                {"dlim": min(max(limit, 10), 25)},
            )
            peer_facts: list[dict[str, Any]] = []
            if query.strip() and matched_entity_keys:
                peer_facts = _rows(
                    conn,
                    "MATCH (f:Fact)-[:ABOUT]->(e:Entity) "
                    "WHERE f.closedAt IS NULL AND f.status = 'active' AND e.key IN $ekeys "
                    "OPTIONAL MATCH (f)-[:FROM]->(ep:Episode) "
                    "RETURN DISTINCT f.id AS id, f.slot AS slot, f.text AS text, "
                    "f.recordedAt AS recorded_at, "
                    "e.name AS entity_name, e.key AS entity_key, ep.source AS source "
                    "ORDER BY recorded_at DESC LIMIT 15",
                    {"ekeys": sorted(matched_entity_keys)},
                )
            counts_rows = _rows(
                conn,
                "RETURN "
                "COUNT { (f:Fact) WHERE f.status = 'active' } AS facts_active, "
                "COUNT { (f:Fact) WHERE f.status = 'quarantined' } AS facts_quarantined, "
                "COUNT { (d:Decision) WHERE d.status = 'ok' } AS decisions_ok, "
                "COUNT { (d:Decision) WHERE d.status = 'poisoned' } AS decisions_poisoned",
            )
            counts_row = counts_rows[0] if counts_rows else {
                "facts_active": 0,
                "facts_quarantined": 0,
                "decisions_ok": 0,
                "decisions_poisoned": 0,
            }
            return decisions, peer_facts, counts_row

        raw_decisions, peer_facts, counts = self._worker.run(_load_extra)

        # Merge direct matches + 1-hop entity peers (deduplicated) for richer query context.
        seen_fids = {f["id"] for f in facts}
        related: list[dict[str, Any]] = []
        for pf in peer_facts:
            if pf["id"] not in seen_fids:
                seen_fids.add(pf["id"])
                related.append(pf)

        decisions = [
            {
                "id": d["id"],
                "summary": d["summary"],
                "at": _iso(d["at"]),
                "status": d["status"],
                "entities": [name for name in (d.get("entities") or []) if name],
            }
            for d in raw_decisions
        ]
        needs_review = [d for d in decisions if d["status"] == "poisoned"]
        ok_decisions = [d for d in decisions if d["status"] != "poisoned"]

        # Group active facts by component name.
        grouped: dict[str, list[dict[str, Any]]] = {}
        for f in facts:
            names = [a["name"] for a in (f.get("about") or []) if a.get("name")] or ["General"]
            for name in names:
                grouped.setdefault(name, []).append(f)

        lines: list[str] = []
        if facts or decisions:
            lines.append("# Strata Project Memory")
            lines.append(
                f"Active memories: {counts['facts_active']} | Decisions: {counts['decisions_ok']} "
                f"| Blocked: {counts['facts_quarantined']} | Needs review: {counts['decisions_poisoned']}"
            )
            if needs_review:
                lines.append("")
                lines.append("## Needs Review (backed by blocked sources)")
                for d in needs_review:
                    lines.append(f"- [NEEDS REVIEW] {d['summary']} ({d['id']})")
            if grouped:
                lines.append("")
                lines.append("## Active Memories")
                for comp in sorted(grouped.keys()):
                    lines.append(f"### {comp}")
                    for f in grouped[comp]:
                        src = (f.get("from_episode") or {}).get("source") or "session"
                        lines.append(f"- {f['text']} (source: {src})")
            if related:
                lines.append("")
                lines.append("## Related Context (same components)")
                for pf in related[:8]:
                    src = pf.get("source") or "session"
                    lines.append(f"- [{pf['entity_name']}] {pf['text']} (source: {src})")
            if ok_decisions:
                lines.append("")
                lines.append("## Recent Decisions")
                for d in ok_decisions[:10]:
                    lines.append(f"- {d['summary']}")
            lines.append("")
            lines.append(
                "Use `strata_remember` / `strata_remember_batch` to save new facts with their source, "
                "and `strata_record_decision` after code or config changes."
            )

        markdown = "\n".join(lines).strip()
        return {
            "db_path": str(self.db_path),
            "query": query.strip() or None,
            "entity": entity,
            "counts": counts,
            "facts": facts,
            "related_facts": related,
            "decisions": decisions,
            "needs_review": needs_review,
            "markdown": markdown,
            "cypher_used": cypher_used,
        }

    def recall(
        self,
        query: str | None = "",
        entity: str | None = None,
        as_of: str | None = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        """Recall active (or historical as_of) facts with provenance and supersedes info."""
        facts, _, _ = self.recall_with_meta(query=query, entity=entity, as_of=as_of, limit=limit)
        return facts

    def list_conflicts(
        self,
        entity: str | None = None,
        limit: int = 20,
    ) -> dict[str, Any]:
        """List open cross-source supersede conflicts on currently active slots."""
        if limit < 1:
            raise ValueError("limit must be >= 1")
        ent_filter = entity.strip().lower() if entity and entity.strip() else None
        params: dict[str, Any] = {"limit": limit}
        ent_clause = ""
        if ent_filter is not None:
            params["entity"] = ent_filter
            ent_clause = (
                "  AND EXISTS {\n"
                "    (f)-[:ABOUT]->(ef:Entity)\n"
                "    WHERE toLower(ef.key) = toLower($entity)\n"
                "       OR toLower(ef.name) = toLower($entity)\n"
                "  }\n"
            )

        cypher = (
            "MATCH (f:Fact)-[:SUPERSEDES]->(prev:Fact)\n"
            "WHERE f.status = 'active' AND f.closedAt IS NULL\n"
            "  AND prev.status = 'superseded'\n"
            + ent_clause
            + "MATCH (f)-[:FROM]->(new_ep:Episode)\n"
            "MATCH (prev)-[:FROM]->(prev_ep:Episode)\n"
            "WHERE toLower(coalesce(new_ep.source, '')) <> toLower(coalesce(prev_ep.source, ''))\n"
            "   OR toLower(coalesce(new_ep.tool, '')) <> toLower(coalesce(prev_ep.tool, ''))\n"
            "CALL (f) {\n"
            "  OPTIONAL MATCH (f)-[:ABOUT]->(e:Entity)\n"
            "  RETURN collect(DISTINCT e.name) AS entities\n"
            "}\n"
            "RETURN f.id AS new_fact_id, f.slot AS slot, f.text AS new_text,\n"
            "       f.recordedAt AS detected_at,\n"
            "       new_ep.id AS new_episode_id, new_ep.source AS new_source,\n"
            "       new_ep.tool AS new_tool,\n"
            "       prev.id AS previous_fact_id, prev.text AS previous_text,\n"
            "       prev_ep.id AS previous_episode_id, prev_ep.source AS previous_source,\n"
            "       prev_ep.tool AS previous_tool,\n"
            "       entities,\n"
            "       COUNT { (d:Decision)-[:BASED_ON]->(f) } AS dependent_decisions\n"
            "ORDER BY f.recordedAt DESC\n"
            "LIMIT $limit"
        )

        def _op(conn: Any) -> list[dict[str, Any]]:
            rows = _rows(conn, cypher, params)
            items: list[dict[str, Any]] = []
            for row in rows:
                prev_src = str(row.get("previous_source") or "")
                prev_tl = str(row.get("previous_tool") or "")
                new_src = str(row.get("new_source") or "")
                new_tl = str(row.get("new_tool") or "")
                prev_txt = str(row.get("previous_text") or "")
                new_txt = str(row.get("new_text") or "")
                if prev_txt.strip() == new_txt.strip():
                    continue
                items.append(
                    {
                        "slot": row["slot"],
                        "entities": [e for e in (row.get("entities") or []) if e],
                        "previous_fact_id": row["previous_fact_id"],
                        "previous_text": prev_txt,
                        "previous_source": prev_src,
                        "previous_tool": prev_tl,
                        "previous_episode_id": row["previous_episode_id"],
                        "new_fact_id": row["new_fact_id"],
                        "new_text": new_txt,
                        "new_source": new_src,
                        "new_tool": new_tl,
                        "new_episode_id": row["new_episode_id"],
                        "detected_at": _iso(row.get("detected_at")),
                        "dependent_decisions": int(row.get("dependent_decisions") or 0),
                        "suggestion": (
                            f"Conflicting sources on `{row['slot']}`: "
                            f"{prev_src or 'unknown'} ({prev_tl or 'unknown'}) says \"{prev_txt}\"; "
                            f"{new_src or 'unknown'} ({new_tl or 'unknown'}) says \"{new_txt}\". "
                            "Ask the user which source to trust before calling strata_quarantine."
                        ),
                    }
                )
            return items

        conflicts = self._worker.run(_op)
        return {
            "conflicts": conflicts,
            "count": len(conflicts),
            "cypher_used": cypher,
        }

    def graph_as_of(self, at: str | None = None, mode: str = "belief") -> dict[str, Any]:
        """Return the bitemporal graph snapshot at `at` in `belief` or `truth` mode."""
        if mode not in ("belief", "truth"):
            raise ValueError(f"Invalid mode {mode!r}: expected 'belief' or 'truth'")
        at_ts = normalize_ts(at) if at is not None else None
        at_dt = parse_ts(at_ts) if at_ts is not None else None

        if at_ts is None:
            cypher_used = (
                "-- Executed Relate Cypher (live snapshot)\n"
                "MATCH (e:Entity) RETURN e.key, e.name, e.kind;\n"
                "MATCH (ep:Episode) RETURN ep.id, ep.session, ep.kind, ep.tool, ep.source, ep.at, ep.text;\n"
                "MATCH (f:Fact) RETURN f.id, f.slot, f.text, f.status, f.validFrom, f.validTo, f.recordedAt, f.closedAt;\n"
                "MATCH (d:Decision) RETURN d.id, d.summary, d.at, d.status;\n"
                "MATCH (r:Review) RETURN r.id, r.by, r.at, r.reason;"
            )
        elif mode == "belief":
            cypher_used = (
                f"-- Executed Relate Cypher (mode='belief', $at='{at_ts}')\n"
                "MATCH (f:Fact) WHERE f.recordedAt <= datetime($at)\n"
                "RETURN f.id, f.slot, f.text, f.status, f.validFrom, f.validTo, f.recordedAt, f.closedAt;\n"
                "MATCH (ep:Episode) WHERE ep.at <= datetime($at) RETURN ep.id, ep.tool, ep.source, ep.at;\n"
                "MATCH (d:Decision) WHERE d.at <= datetime($at) RETURN d.id, d.summary, d.at, d.status;\n"
                "MATCH (r:Review) WHERE r.at <= datetime($at) RETURN r.id, r.by, r.at, r.reason;"
            )
        else:
            cypher_used = (
                f"-- Executed Relate Cypher (mode='truth', $at='{at_ts}')\n"
                "MATCH (f:Fact) WHERE f.status <> 'quarantined'\n"
                "  AND f.validFrom <= datetime($at)\n"
                "  AND (f.validTo IS NULL OR f.validTo > datetime($at))\n"
                "RETURN f.id, f.slot, f.text, f.status, f.validFrom, f.validTo, f.recordedAt, f.closedAt;\n"
                "MATCH (d:Decision) WHERE d.status <> 'poisoned' AND d.at <= datetime($at)\n"
                "RETURN d.id, d.summary, d.at, d.status;"
            )

        def _load_snapshot(conn: Any) -> dict[str, Any]:
            # Collect all store timestamps via Cypher so the scrubber range never collapses.
            timeline_vals: list[Any] = []
            for row in _rows(conn, "MATCH (ep:Episode) RETURN ep.at AS ts"):
                timeline_vals.append(row["ts"])
            for row in _rows(
                conn,
                "MATCH (f:Fact) RETURN f.validFrom AS vf, f.recordedAt AS ra, f.closedAt AS ca",
            ):
                timeline_vals.extend((row["vf"], row["ra"], row["ca"]))
            for row in _rows(conn, "MATCH (d:Decision) RETURN d.at AS ts"):
                timeline_vals.append(row["ts"])
            for row in _rows(conn, "MATCH (r:Review) RETURN r.at AS ts"):
                timeline_vals.append(row["ts"])

            # Push temporal predicates into Relate Cypher queries for belief / truth snapshots.
            if at_ts is None:
                entities = _rows(
                    conn,
                    "MATCH (e:Entity) RETURN e.key AS key, e.name AS name, e.kind AS kind",
                )
                episodes = _rows(
                    conn,
                    "MATCH (ep:Episode) RETURN ep.id AS id, ep.session AS session, ep.kind AS kind, "
                    "ep.tool AS tool, ep.source AS source, ep.at AS at, ep.text AS text",
                )
                facts = _rows(
                    conn,
                    "MATCH (f:Fact) RETURN f.id AS id, f.slot AS slot, f.text AS text, "
                    "f.validFrom AS valid_from, f.validTo AS valid_to, "
                    "f.recordedAt AS recorded_at, f.closedAt AS closed_at, f.status AS status",
                )
                decisions = _rows(
                    conn,
                    "MATCH (d:Decision) RETURN d.id AS id, d.summary AS summary, d.at AS at, d.status AS status",
                )
                reviews = _rows(
                    conn,
                    "MATCH (r:Review) RETURN r.id AS id, r.by AS by, r.at AS at, r.reason AS reason",
                )
            elif mode == "belief":
                p = {"at": at_ts}
                facts = _rows(
                    conn,
                    "MATCH (f:Fact) WHERE f.recordedAt <= datetime($at) "
                    "RETURN f.id AS id, f.slot AS slot, f.text AS text, "
                    "f.validFrom AS valid_from, f.validTo AS valid_to, "
                    "f.recordedAt AS recorded_at, f.closedAt AS closed_at, f.status AS status",
                    p,
                )
                episodes_by_time = _rows(
                    conn,
                    "MATCH (ep:Episode) WHERE ep.at <= datetime($at) "
                    "RETURN ep.id AS id, ep.session AS session, ep.kind AS kind, "
                    "ep.tool AS tool, ep.source AS source, ep.at AS at, ep.text AS text",
                    p,
                )
                episodes_from_facts = _rows(
                    conn,
                    "MATCH (f:Fact)-[:FROM]->(ep:Episode) WHERE f.recordedAt <= datetime($at) "
                    "RETURN DISTINCT ep.id AS id, ep.session AS session, ep.kind AS kind, "
                    "ep.tool AS tool, ep.source AS source, ep.at AS at, ep.text AS text",
                    p,
                )
                ep_map = {row["id"]: row for row in episodes_by_time}
                for row in episodes_from_facts:
                    ep_map.setdefault(row["id"], row)
                episodes = list(ep_map.values())
                decisions = _rows(
                    conn,
                    "MATCH (d:Decision) WHERE d.at <= datetime($at) "
                    "RETURN d.id AS id, d.summary AS summary, d.at AS at, d.status AS status",
                    p,
                )
                reviews = _rows(
                    conn,
                    "MATCH (r:Review) WHERE r.at <= datetime($at) "
                    "RETURN r.id AS id, r.by AS by, r.at AS at, r.reason AS reason",
                    p,
                )
                entities = _rows(
                    conn,
                    "MATCH (e:Entity) RETURN e.key AS key, e.name AS name, e.kind AS kind",
                )
            else:
                p = {"at": at_ts}
                facts = _rows(
                    conn,
                    "MATCH (f:Fact) WHERE f.status <> 'quarantined' "
                    "AND f.validFrom <= datetime($at) "
                    "AND (f.validTo IS NULL OR f.validTo > datetime($at)) "
                    "RETURN f.id AS id, f.slot AS slot, f.text AS text, "
                    "f.validFrom AS valid_from, f.validTo AS valid_to, "
                    "f.recordedAt AS recorded_at, f.closedAt AS closed_at, f.status AS status",
                    p,
                )
                episodes = _rows(
                    conn,
                    "MATCH (f:Fact)-[:FROM]->(ep:Episode) "
                    "WHERE f.status <> 'quarantined' "
                    "AND f.validFrom <= datetime($at) "
                    "AND (f.validTo IS NULL OR f.validTo > datetime($at)) "
                    "RETURN DISTINCT ep.id AS id, ep.session AS session, ep.kind AS kind, "
                    "ep.tool AS tool, ep.source AS source, ep.at AS at, ep.text AS text",
                    p,
                )
                decisions = _rows(
                    conn,
                    "MATCH (d:Decision) WHERE d.status <> 'poisoned' AND d.at <= datetime($at) "
                    "RETURN d.id AS id, d.summary AS summary, d.at AS at, d.status AS status",
                    p,
                )
                reviews = []
                entities = _rows(
                    conn,
                    "MATCH (e:Entity) RETURN e.key AS key, e.name AS name, e.kind AS kind",
                )

            edges_raw: list[dict[str, str]] = []
            for row in _rows(
                conn,
                "MATCH (ep:Episode)-[:MENTIONS]->(e:Entity) RETURN ep.id AS src, e.key AS dst_key",
            ):
                edges_raw.append(
                    {
                        "source": row["src"],
                        "target": _entity_node_id(row["dst_key"]),
                        "type": "MENTIONS",
                    }
                )
            for row in _rows(
                conn,
                "MATCH (f:Fact)-[:FROM]->(ep:Episode) RETURN f.id AS src, ep.id AS dst",
            ):
                edges_raw.append({"source": row["src"], "target": row["dst"], "type": "FROM"})
            for row in _rows(
                conn,
                "MATCH (f:Fact)-[:ABOUT]->(e:Entity) RETURN f.id AS src, e.key AS dst_key",
            ):
                edges_raw.append(
                    {
                        "source": row["src"],
                        "target": _entity_node_id(row["dst_key"]),
                        "type": "ABOUT",
                    }
                )
            for row in _rows(
                conn,
                "MATCH (f1:Fact)-[:SUPERSEDES]->(f2:Fact) RETURN f1.id AS src, f2.id AS dst",
            ):
                edges_raw.append({"source": row["src"], "target": row["dst"], "type": "SUPERSEDES"})
            for row in _rows(
                conn,
                "MATCH (d:Decision)-[:BASED_ON]->(f:Fact) RETURN d.id AS src, f.id AS dst",
            ):
                edges_raw.append({"source": row["src"], "target": row["dst"], "type": "BASED_ON"})
            for row in _rows(
                conn,
                "MATCH (r:Review)-[:REJECTS]->(f:Fact) RETURN r.id AS src, f.id AS dst",
            ):
                edges_raw.append({"source": row["src"], "target": row["dst"], "type": "REJECTS"})

            return {
                "timeline_vals": timeline_vals,
                "entities": entities,
                "episodes": episodes,
                "facts": facts,
                "decisions": decisions,
                "reviews": reviews,
                "edges": edges_raw,
            }

        raw = self._worker.run(_load_snapshot)

        # Build full timeline across the entire store (never collapses when scrubbing).
        ts_pairs: dict[str, datetime] = {}

        def _add_ts(val: Any) -> None:
            dt = _to_dt(val)
            if dt is not None:
                iso_str = _iso(dt)
                if iso_str is not None:
                    ts_pairs[iso_str] = dt

        for val in raw["timeline_vals"]:
            _add_ts(val)

        timeline = [iso_str for iso_str, _ in sorted(ts_pairs.items(), key=lambda kv: kv[1])]
        min_at = timeline[0] if timeline else None
        max_at = timeline[-1] if timeline else None

        # Index adjacency for filtering and effective-status calculation.
        mentions_by_ep: dict[str, set[str]] = {}
        from_by_fact: dict[str, set[str]] = {}
        about_by_fact: dict[str, set[str]] = {}
        supersedes_out: dict[str, set[str]] = {}
        based_on_by_dec: dict[str, set[str]] = {}
        rejects_by_rev: dict[str, set[str]] = {}
        rejects_by_fact: dict[str, set[str]] = {}

        for edge in raw["edges"]:
            etype = edge["type"]
            src, dst = edge["source"], edge["target"]
            if etype == "MENTIONS":
                mentions_by_ep.setdefault(src, set()).add(dst)
            elif etype == "FROM":
                from_by_fact.setdefault(src, set()).add(dst)
            elif etype == "ABOUT":
                about_by_fact.setdefault(src, set()).add(dst)
            elif etype == "SUPERSEDES":
                supersedes_out.setdefault(src, set()).add(dst)
            elif etype == "BASED_ON":
                based_on_by_dec.setdefault(src, set()).add(dst)
            elif etype == "REJECTS":
                rejects_by_rev.setdefault(src, set()).add(dst)
                rejects_by_fact.setdefault(dst, set()).add(src)

        entities_by_id = {_entity_node_id(e["key"]): e for e in raw["entities"]}
        episodes_by_id = {ep["id"]: ep for ep in raw["episodes"]}
        facts_by_id = {f["id"]: f for f in raw["facts"]}
        decisions_by_id = {d["id"]: d for d in raw["decisions"]}
        reviews_by_id = {r["id"]: r for r in raw["reviews"]}

        visible_entities: set[str] = set()
        visible_episodes: set[str] = set()
        visible_facts: set[str] = set()
        visible_decisions: set[str] = set()
        visible_reviews: set[str] = set()

        fact_effective_status: dict[str, str] = {}
        decision_effective_status: dict[str, str] = {}

        if at_dt is None:
            visible_entities = set(entities_by_id.keys())
            visible_episodes = set(episodes_by_id.keys())
            visible_facts = set(facts_by_id.keys())
            visible_decisions = set(decisions_by_id.keys())
            visible_reviews = set(reviews_by_id.keys())
            for fid, f in facts_by_id.items():
                fact_effective_status[fid] = f["status"]
            for did, d in decisions_by_id.items():
                decision_effective_status[did] = d["status"]
        elif mode == "belief":
            for ep_id, ep in episodes_by_id.items():
                ep_at = _to_dt(ep["at"])
                if ep_at is not None and ep_at <= at_dt:
                    visible_episodes.add(ep_id)
            for fid, f in facts_by_id.items():
                rec_at = _to_dt(f["recorded_at"])
                if rec_at is not None and rec_at <= at_dt:
                    visible_facts.add(fid)
            for did, d in decisions_by_id.items():
                d_at = _to_dt(d["at"])
                if d_at is not None and d_at <= at_dt:
                    visible_decisions.add(did)
            for rid, r in reviews_by_id.items():
                r_at = _to_dt(r["at"])
                if r_at is not None and r_at <= at_dt:
                    visible_reviews.add(rid)

            # Facts rejected by a Review existing on or before at_dt are quarantined at at_dt.
            quarantined_at_t: set[str] = set()
            for fid in visible_facts:
                if any(rid in visible_reviews for rid in rejects_by_fact.get(fid, set())):
                    quarantined_at_t.add(fid)

            # Any fact reachable via SUPERSEDES from a visible non-quarantined fact was superseded at at_dt
            # (even if a later Review after at_dt restored it and cleared closedAt).
            superseded_by_chain: set[str] = set()
            stack = [fid for fid in visible_facts if fid not in quarantined_at_t]
            visited_chain: set[str] = set()
            while stack:
                curr = stack.pop()
                for older in supersedes_out.get(curr, set()):
                    if older in visible_facts and older not in visited_chain:
                        visited_chain.add(older)
                        superseded_by_chain.add(older)
                        stack.append(older)

            for fid in visible_facts:
                f = facts_by_id[fid]
                closed_at = _to_dt(f["closed_at"])
                if fid in quarantined_at_t:
                    fact_effective_status[fid] = "quarantined"
                elif fid in superseded_by_chain or (closed_at is not None and closed_at <= at_dt):
                    fact_effective_status[fid] = "superseded"
                else:
                    fact_effective_status[fid] = "active"

            for did in visible_decisions:
                linked = based_on_by_dec.get(did, set())
                if any(fact_effective_status.get(fid) == "quarantined" for fid in linked):
                    decision_effective_status[did] = "poisoned"
                else:
                    decision_effective_status[did] = "ok"

            for ep_id in visible_episodes:
                visible_entities.update(mentions_by_ep.get(ep_id, set()))
            for fid in visible_facts:
                visible_entities.update(about_by_fact.get(fid, set()))
                visible_episodes.update(
                    ep_id for ep_id in from_by_fact.get(fid, set()) if ep_id in episodes_by_id
                )
        else:
            # mode == "truth": apply current verified knowledge to valid-time window at at_dt.
            for fid, f in facts_by_id.items():
                if f["status"] == "quarantined":
                    continue
                vf = _to_dt(f["valid_from"])
                vt = _to_dt(f["valid_to"])
                if vf is not None and vf <= at_dt and (vt is None or vt > at_dt):
                    visible_facts.add(fid)
                    fact_effective_status[fid] = "active"

            for fid in visible_facts:
                visible_episodes.update(from_by_fact.get(fid, set()))
                visible_entities.update(about_by_fact.get(fid, set()))
            for ep_id in visible_episodes:
                visible_entities.update(mentions_by_ep.get(ep_id, set()))

            for did, d in decisions_by_id.items():
                d_at = _to_dt(d["at"])
                if d["status"] == "poisoned" or d_at is None or d_at > at_dt:
                    continue
                linked = based_on_by_dec.get(did, set())
                if not linked or any(fid in visible_facts for fid in linked):
                    visible_decisions.add(did)
                    decision_effective_status[did] = "ok"

        nodes: list[dict[str, Any]] = []
        counts = {
            "entities": 0,
            "episodes": 0,
            "facts_active": 0,
            "facts_superseded": 0,
            "facts_quarantined": 0,
            "decisions_ok": 0,
            "decisions_poisoned": 0,
            "reviews": 0,
        }

        for eid in sorted(visible_entities):
            e = entities_by_id[eid]
            counts["entities"] += 1
            nodes.append(
                {
                    "id": eid,
                    "kind": "Entity",
                    "label": e["name"],
                    "status": None,
                    "stored_status": None,
                    "at": None,
                    "properties": {
                        "key": e["key"],
                        "name": e["name"],
                        "kind": e["kind"],
                    },
                }
            )

        for ep_id in sorted(visible_episodes):
            ep = episodes_by_id[ep_id]
            ep_at_iso = _iso(ep["at"])
            counts["episodes"] += 1
            nodes.append(
                {
                    "id": ep_id,
                    "kind": "Episode",
                    "label": ep["source"],
                    "status": None,
                    "stored_status": None,
                    "at": ep_at_iso,
                    "properties": {
                        "id": ep["id"],
                        "session": ep["session"],
                        "kind": ep["kind"],
                        "tool": ep["tool"],
                        "source": ep["source"],
                        "at": ep_at_iso,
                        "text": ep["text"],
                    },
                }
            )

        for fid in sorted(visible_facts):
            f = facts_by_id[fid]
            eff = fact_effective_status[fid]
            stored = f["status"]
            if eff == "active":
                counts["facts_active"] += 1
            elif eff == "superseded":
                counts["facts_superseded"] += 1
            elif eff == "quarantined":
                counts["facts_quarantined"] += 1
            rec_iso = _iso(f["recorded_at"])
            vf_iso = _iso(f["valid_from"])
            vt_iso = _iso(f["valid_to"])
            closed_iso = _iso(f["closed_at"])
            nodes.append(
                {
                    "id": fid,
                    "kind": "Fact",
                    "label": f["slot"],
                    "status": eff,
                    "stored_status": stored,
                    "at": rec_iso,
                    "properties": {
                        "id": f["id"],
                        "slot": f["slot"],
                        "text": f["text"],
                        "validFrom": vf_iso,
                        "validTo": vt_iso,
                        "recordedAt": rec_iso,
                        "closedAt": closed_iso,
                        "status": eff,
                        "storedStatus": stored,
                    },
                }
            )

        for did in sorted(visible_decisions):
            d = decisions_by_id[did]
            eff = decision_effective_status[did]
            stored = d["status"]
            if eff == "poisoned":
                counts["decisions_poisoned"] += 1
            else:
                counts["decisions_ok"] += 1
            d_at_iso = _iso(d["at"])
            nodes.append(
                {
                    "id": did,
                    "kind": "Decision",
                    "label": d["summary"],
                    "status": eff,
                    "stored_status": stored,
                    "at": d_at_iso,
                    "properties": {
                        "id": d["id"],
                        "summary": d["summary"],
                        "at": d_at_iso,
                        "status": eff,
                        "storedStatus": stored,
                    },
                }
            )

        for rid in sorted(visible_reviews):
            r = reviews_by_id[rid]
            r_at_iso = _iso(r["at"])
            counts["reviews"] += 1
            nodes.append(
                {
                    "id": rid,
                    "kind": "Review",
                    "label": r["reason"],
                    "status": None,
                    "stored_status": None,
                    "at": r_at_iso,
                    "properties": {
                        "id": r["id"],
                        "by": r["by"],
                        "at": r_at_iso,
                        "reason": r["reason"],
                    },
                }
            )

        visible_node_ids = {node["id"] for node in nodes}
        edges: list[dict[str, str]] = []
        seen_edges: set[tuple[str, str, str]] = set()
        for edge in raw["edges"]:
            src, dst, etype = edge["source"], edge["target"], edge["type"]
            key = (src, dst, etype)
            if src in visible_node_ids and dst in visible_node_ids and key not in seen_edges:
                seen_edges.add(key)
                edges.append(
                    {
                        "id": f"{src}->{etype}->{dst}",
                        "source": src,
                        "target": dst,
                        "type": etype,
                    }
                )

        return {
            "mode": mode,
            "at": at_ts,
            "nodes": nodes,
            "edges": edges,
            "timeline": timeline,
            "min_at": min_at,
            "max_at": max_at,
            "counts": counts,
            "cypher_used": cypher_used,
        }

    def trace(self, node_id: str) -> dict[str, Any]:
        """Trace provenance backward to root Episode and forward to all affected Facts & Decisions."""
        target = node_id.strip()
        if not target:
            raise LookupError("Node id must be non-empty")

        # Built dynamically in _op() from the exact Relate queries executed.

        def _format_fact(row: dict[str, Any]) -> dict[str, Any]:
            return {
                "id": row["id"],
                "slot": row["slot"],
                "text": row["text"],
                "status": row["status"],
                "valid_from": _iso(row["valid_from"]),
                "valid_to": _iso(row["valid_to"]),
                "recorded_at": _iso(row["recorded_at"]),
                "closed_at": _iso(row["closed_at"]),
            }

        def _format_decision(row: dict[str, Any]) -> dict[str, Any]:
            return {
                "id": row["id"],
                "summary": row["summary"],
                "at": _iso(row["at"]),
                "status": row["status"],
            }

        def _format_episode(row: dict[str, Any]) -> dict[str, Any]:
            return {
                "id": row["id"],
                "session": row["session"],
                "kind": row["kind"],
                "tool": row["tool"],
                "source": row["source"],
                "at": _iso(row["at"]),
                "text": row["text"],
            }

        def _op(conn: Any) -> dict[str, Any]:
            target_kind: str | None = None
            dec_rows = _rows(
                conn,
                "MATCH (d:Decision {id: $id}) RETURN d.id AS id, d.summary AS summary, d.at AS at, d.status AS status",
                {"id": target},
            )
            fact_rows: list[dict[str, Any]] = []
            ep_rows: list[dict[str, Any]] = []

            if dec_rows:
                target_kind = "Decision"
            else:
                fact_rows = _rows(
                    conn,
                    "MATCH (f:Fact {id: $id}) RETURN f.id AS id, f.slot AS slot, f.text AS text, "
                    "f.status AS status, f.validFrom AS valid_from, f.validTo AS valid_to, "
                    "f.recordedAt AS recorded_at, f.closedAt AS closed_at",
                    {"id": target},
                )
                if fact_rows:
                    target_kind = "Fact"
                else:
                    ep_rows = _rows(
                        conn,
                        "MATCH (ep:Episode {id: $id}) RETURN ep.id AS id, ep.session AS session, "
                        "ep.kind AS kind, ep.tool AS tool, ep.source AS source, ep.at AS at, ep.text AS text",
                        {"id": target},
                    )
                    if ep_rows:
                        target_kind = "Episode"

            if target_kind is None:
                raise LookupError(f"Node not found: {target}")

            root_episode: dict[str, Any] | None = None
            primary_fact_ids: list[str] = []

            if target_kind == "Decision":
                linked = _rows(
                    conn,
                    "MATCH (d:Decision {id: $id})-[:BASED_ON]->(f:Fact) "
                    "OPTIONAL MATCH (f)-[:FROM]->(ep:Episode) "
                    "RETURN f.id AS fid, f.status AS fstatus, f.recordedAt AS frec, f.slot AS fslot, "
                    "ep.id AS ep_id, ep.session AS ep_session, ep.kind AS ep_kind, "
                    "ep.tool AS ep_tool, ep.source AS ep_source, ep.at AS ep_at, ep.text AS ep_text "
                    "ORDER BY f.recordedAt DESC, f.slot ASC",
                    {"id": target},
                )
                primary_fact_ids = [r["fid"] for r in linked]
                # Prefer a quarantined fact's episode if present, otherwise most recent fact's episode.
                chosen = next(
                    (r for r in linked if r.get("ep_id") and r.get("fstatus") == "quarantined"),
                    next((r for r in linked if r.get("ep_id")), None),
                )
                if chosen is not None:
                    root_episode = {
                        "id": chosen["ep_id"],
                        "session": chosen["ep_session"],
                        "kind": chosen["ep_kind"],
                        "tool": chosen["ep_tool"],
                        "source": chosen["ep_source"],
                        "at": _iso(chosen["ep_at"]),
                        "text": chosen["ep_text"],
                    }
            elif target_kind == "Fact":
                primary_fact_ids = [target]
                ep_match = _rows(
                    conn,
                    "MATCH (f:Fact {id: $id})-[:FROM]->(ep:Episode) "
                    "RETURN ep.id AS id, ep.session AS session, ep.kind AS kind, "
                    "ep.tool AS tool, ep.source AS source, ep.at AS at, ep.text AS text",
                    {"id": target},
                )
                if ep_match:
                    root_episode = _format_episode(ep_match[0])
            else:
                root_episode = _format_episode(ep_rows[0])

            # Forward blast radius from root_episode using quantified paths and subqueries.
            blast_facts: list[dict[str, Any]] = []
            blast_decisions: list[dict[str, Any]] = []
            downstream_facts: list[dict[str, Any]] = []
            downstream_decisions: list[dict[str, Any]] = []
            highlighted_edges: list[dict[str, str]] = []
            seen_edge_keys: set[tuple[str, str, str]] = set()
            blast_radius: dict[str, Any] = {
                "hop_0_episode": 1 if root_episode is not None else 0,
                "hop_1_facts": 0,
                "hop_2_decisions": 0,
                "hop_2_superseded_facts": 0,
                "hop_3_downstream_facts": 0,
                "hop_3_downstream_decisions": 0,
                "affected_entities": 0,
                "affected_entity_names": [],
                "has_quarantined_facts": False,
                "total_affected_nodes": 0,
            }

            def _add_edge(src: str, dst: str, etype: str) -> None:
                key = (src, dst, etype)
                if key not in seen_edge_keys:
                    seen_edge_keys.add(key)
                    highlighted_edges.append({"source": src, "target": dst, "type": etype})

            if root_episode is not None:
                ep_facts = _rows(
                    conn,
                    "MATCH (f:Fact)-[:FROM]->(ep:Episode {id: $ep_id}) "
                    "RETURN f.id AS id, f.slot AS slot, f.text AS text, f.status AS status, "
                    "f.validFrom AS valid_from, f.validTo AS valid_to, "
                    "f.recordedAt AS recorded_at, f.closedAt AS closed_at "
                    "ORDER BY f.recordedAt ASC",
                    {"ep_id": root_episode["id"]},
                )
                blast_facts = [_format_fact(r) for r in ep_facts]
                for f in blast_facts:
                    _add_edge(f["id"], root_episode["id"], "FROM")
                if not primary_fact_ids:
                    primary_fact_ids = [f["id"] for f in blast_facts]

                ep_dec_edges = _rows(
                    conn,
                    "MATCH (d:Decision)-[:BASED_ON]->(f:Fact)-[:FROM]->(ep:Episode {id: $ep_id}) "
                    "RETURN d.id AS id, d.summary AS summary, d.at AS at, d.status AS status, f.id AS fid "
                    "ORDER BY d.at ASC",
                    {"ep_id": root_episode["id"]},
                )
                seen_decs: set[str] = set()
                for r in ep_dec_edges:
                    _add_edge(r["id"], r["fid"], "BASED_ON")
                    if r["id"] not in seen_decs:
                        seen_decs.add(r["id"])
                        blast_decisions.append(_format_decision(r))

                # Downstream facts that superseded facts from this episode (quantified path).
                ds_fact_rows = _rows(
                    conn,
                    "MATCH p = (newer:Fact)-[:SUPERSEDES]->{1,}(f:Fact)-[:FROM]->(ep:Episode {id: $ep_id}) "
                    "RETURN DISTINCT newer.id AS id, newer.slot AS slot, newer.text AS text, "
                    "newer.status AS status, newer.validFrom AS valid_from, newer.validTo AS valid_to, "
                    "newer.recordedAt AS recorded_at, newer.closedAt AS closed_at, "
                    "f.id AS origin_id, min(length(p)) AS hops "
                    "ORDER BY hops ASC, newer.recordedAt ASC",
                    {"ep_id": root_episode["id"]},
                )
                seen_ds_facts: set[str] = set()
                for r in ds_fact_rows:
                    if r["hops"] == 1:
                        _add_edge(r["id"], r["origin_id"], "SUPERSEDES")
                    if r["id"] not in seen_ds_facts:
                        seen_ds_facts.add(r["id"])
                        ds_item = _format_fact(r)
                        ds_item["hops"] = int(r["hops"])
                        downstream_facts.append(ds_item)

                # Downstream decisions based on those newer facts.
                ds_dec_rows = _rows(
                    conn,
                    "MATCH (d2:Decision)-[:BASED_ON]->(newer:Fact)-[:SUPERSEDES]->{1,}(f:Fact)-[:FROM]->(ep:Episode {id: $ep_id}) "
                    "RETURN DISTINCT d2.id AS id, d2.summary AS summary, d2.at AS at, "
                    "d2.status AS status, newer.id AS fid "
                    "ORDER BY d2.at ASC",
                    {"ep_id": root_episode["id"]},
                )
                seen_ds_decs: set[str] = set()
                for r in ds_dec_rows:
                    _add_edge(r["id"], r["fid"], "BASED_ON")
                    if r["id"] not in seen_ds_decs:
                        seen_ds_decs.add(r["id"])
                        downstream_decisions.append(_format_decision(r))

                # Hop-by-hop blast radius summary via COUNT{}, EXISTS{}, COLLECT{}, and quantified paths.
                radius_rows = _rows(
                    conn,
                    "MATCH (ep:Episode {id: $ep_id}) "
                    "RETURN "
                    "COUNT { (f:Fact)-[:FROM]->(ep) } AS hop_1_facts, "
                    "COUNT { MATCH (d:Decision)-[:BASED_ON]->(f:Fact)-[:FROM]->(ep) RETURN DISTINCT d } AS hop_2_decisions, "
                    "COUNT { MATCH (f:Fact)-[:FROM]->(ep) MATCH (f)-[:SUPERSEDES]->{1,}(old:Fact) RETURN DISTINCT old } AS hop_2_superseded_facts, "
                    "COUNT { MATCH (newer:Fact)-[:SUPERSEDES]->{1,}(f:Fact)-[:FROM]->(ep) RETURN DISTINCT newer } AS hop_3_downstream_facts, "
                    "COUNT { MATCH (d2:Decision)-[:BASED_ON]->(newer:Fact)-[:SUPERSEDES]->{1,}(f:Fact)-[:FROM]->(ep) RETURN DISTINCT d2 } AS hop_3_downstream_decisions, "
                    "COUNT { MATCH (f:Fact)-[:FROM]->(ep) MATCH (f)-[:ABOUT]->(e:Entity) RETURN DISTINCT e } AS affected_entities, "
                    "EXISTS { (f:Fact)-[:FROM]->(ep) WHERE f.status = 'quarantined' } AS has_quarantined_facts, "
                    "COLLECT { MATCH (f:Fact)-[:FROM]->(ep) MATCH (f)-[:ABOUT]->(e:Entity) RETURN DISTINCT e.name } AS entity_names",
                    {"ep_id": root_episode["id"]},
                )
                if radius_rows:
                    rr = radius_rows[0]
                    hop_1 = int(rr["hop_1_facts"] or 0)
                    hop_2_dec = int(rr["hop_2_decisions"] or 0)
                    hop_2_sup = int(rr["hop_2_superseded_facts"] or 0)
                    hop_3_f = int(rr["hop_3_downstream_facts"] or 0)
                    hop_3_d = int(rr["hop_3_downstream_decisions"] or 0)
                    blast_radius = {
                        "hop_0_episode": 1,
                        "hop_1_facts": hop_1,
                        "hop_2_decisions": hop_2_dec,
                        "hop_2_superseded_facts": hop_2_sup,
                        "hop_3_downstream_facts": hop_3_f,
                        "hop_3_downstream_decisions": hop_3_d,
                        "affected_entities": int(rr["affected_entities"] or 0),
                        "affected_entity_names": sorted(
                            str(n) for n in (rr.get("entity_names") or []) if n
                        ),
                        "has_quarantined_facts": bool(rr.get("has_quarantined_facts")),
                        "total_affected_nodes": 1 + hop_1 + hop_2_dec + hop_3_f + hop_3_d,
                    }
            elif target_kind == "Decision":
                blast_decisions = [_format_decision(dec_rows[0])]
                blast_radius["hop_2_decisions"] = 1
                blast_radius["total_affected_nodes"] = 1
            elif target_kind == "Fact":
                blast_facts = [_format_fact(fact_rows[0])]
                blast_radius["hop_1_facts"] = 1
                blast_radius["total_affected_nodes"] = 1

            # Ensure the queried Decision itself is always present if target_kind == "Decision".
            if target_kind == "Decision" and not any(d["id"] == target for d in blast_decisions):
                blast_decisions.insert(0, _format_decision(dec_rows[0]))

            # Supersedes version chain (newest -> oldest) via quantified path pattern.
            supersedes_chain: list[dict[str, Any]] = []
            seen_chain: set[str] = set()
            chain_seeds = primary_fact_ids
            for seed_fid in chain_seeds:
                chain_rows = _rows(
                    conn,
                    "MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{0,10}(old:Fact) "
                    "RETURN old.id AS id, old.slot AS slot, old.text AS text, old.status AS status, "
                    "old.validFrom AS valid_from, old.validTo AS valid_to, "
                    "old.recordedAt AS recorded_at, old.closedAt AS closed_at, "
                    "length(p) AS hops "
                    "ORDER BY hops ASC",
                    {"fid": seed_fid},
                )
                prev_node_id: str | None = None
                for row in chain_rows:
                    fid = row["id"]
                    if prev_node_id is not None:
                        _add_edge(prev_node_id, fid, "SUPERSEDES")
                    prev_node_id = fid
                    if fid not in seen_chain:
                        seen_chain.add(fid)
                        supersedes_chain.append(_format_fact(row))

            highlighted_nodes: list[str] = []
            for candidate in [
                target,
                *([] if root_episode is None else [root_episode["id"]]),
                *[f["id"] for f in blast_facts],
                *[d["id"] for d in blast_decisions],
                *[f["id"] for f in downstream_facts],
                *[d["id"] for d in downstream_decisions],
                *[f["id"] for f in supersedes_chain],
            ]:
                if candidate not in highlighted_nodes:
                    highlighted_nodes.append(candidate)

            executed_queries: list[str] = []
            if target_kind == "Decision":
                executed_queries.append(
                    "// 1. Resolve Decision provenance to root Episode\n"
                    "MATCH (d:Decision {id: $id})-[:BASED_ON]->(f:Fact)\n"
                    "OPTIONAL MATCH (f)-[:FROM]->(ep:Episode)\n"
                    "RETURN f.id, f.status, f.recordedAt, ep.id, ep.tool, ep.source\n"
                    "ORDER BY f.recordedAt DESC, f.slot ASC;"
                )
            elif target_kind == "Fact":
                executed_queries.append(
                    "// 1. Resolve Fact provenance to root Episode\n"
                    "MATCH (f:Fact {id: $id})-[:FROM]->(ep:Episode)\n"
                    "RETURN ep.id, ep.session, ep.kind, ep.tool, ep.source, ep.at;"
                )
            else:
                executed_queries.append(
                    "// 1. Load target Episode\n"
                    "MATCH (ep:Episode {id: $id})\n"
                    "RETURN ep.id, ep.session, ep.kind, ep.tool, ep.source, ep.at;"
                )
            if root_episode is not None:
                executed_queries.append(
                    "// 2. Hop-by-hop blast radius (COUNT{}, EXISTS{}, COLLECT{}, QPP)\n"
                    "MATCH (ep:Episode {id: $ep_id})\n"
                    "RETURN\n"
                    "  COUNT { (f:Fact)-[:FROM]->(ep) } AS hop_1_facts,\n"
                    "  COUNT { MATCH (d:Decision)-[:BASED_ON]->(f)-[:FROM]->(ep)\n"
                    "          RETURN DISTINCT d } AS hop_2_decisions,\n"
                    "  COUNT { MATCH (f)-[:FROM]->(ep)\n"
                    "          MATCH (f)-[:SUPERSEDES]->{1,}(old:Fact)\n"
                    "          RETURN DISTINCT old } AS hop_2_superseded_facts,\n"
                    "  COUNT { MATCH (n:Fact)-[:SUPERSEDES]->{1,}(f)-[:FROM]->(ep)\n"
                    "          RETURN DISTINCT n } AS hop_3_downstream_facts,\n"
                    "  COUNT { MATCH (d2:Decision)-[:BASED_ON]->(n)\n"
                    "          MATCH (n)-[:SUPERSEDES]->{1,}(f)-[:FROM]->(ep)\n"
                    "          RETURN DISTINCT d2 } AS hop_3_downstream_decisions,\n"
                    "  EXISTS { (f:Fact)-[:FROM]->(ep)\n"
                    "           WHERE f.status = 'quarantined' } AS has_quarantined,\n"
                    "  COLLECT { MATCH (f)-[:FROM]->(ep)\n"
                    "            MATCH (f)-[:ABOUT]->(e:Entity)\n"
                    "            RETURN DISTINCT e.name } AS entity_names;"
                )
            if chain_seeds:
                executed_queries.append(
                    "// 3. Supersedes version chain via quantified path pattern\n"
                    "MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{0,10}(old:Fact)\n"
                    "RETURN old.id, old.slot, old.status, length(p) AS hops\n"
                    "ORDER BY hops ASC;"
                )
            cypher_used = "\n\n".join(executed_queries)

            return {
                "target_id": target,
                "target_kind": target_kind,
                "root_episode": root_episode,
                "facts": blast_facts,
                "decisions": blast_decisions,
                "downstream_facts": downstream_facts,
                "downstream_decisions": downstream_decisions,
                "supersedes_chain": supersedes_chain,
                "blast_radius": blast_radius,
                "highlighted_node_ids": highlighted_nodes,
                "highlighted_edge_pairs": highlighted_edges,
                "cypher_used": cypher_used,
            }

        return self._worker.run(_op)

    def quarantine(
        self,
        target_id: str,
        reason: str,
        by: str = "human",
    ) -> dict[str, Any]:
        """Reject an Episode (or a Fact's Episode), poison dependent Decisions, and restore prior Facts."""
        target = target_id.strip()
        clean_reason = reason.strip()
        clean_by = by.strip() or "human"
        if not target:
            raise LookupError("target_id must be non-empty")
        if not clean_reason:
            raise ValueError("reason must be non-empty")

        now_ts = utc_now_iso()
        rev_id = f"rev_{uuid.uuid4().hex[:8]}"
        cypher_used = (
            "// Atomic Relate quarantine & rollback transaction\n"
            "MATCH (ep:Episode {id: $ep_id})\n"
            "WHERE EXISTS { (f:Fact)-[:FROM]->(ep) WHERE f.status <> 'quarantined' }\n"
            "CREATE (r:Review {id: $rev_id, by: $by, at: datetime($now), reason: $reason});\n\n"
            "MATCH (r:Review {id: $rev_id}), (f:Fact)-[:FROM]->(ep:Episode {id: $ep_id})\n"
            "WHERE f.status <> 'quarantined'\n"
            "MERGE (r)-[:REJECTS]->(f)\n"
            "SET f.status = 'quarantined', f.closedAt = coalesce(f.closedAt, datetime($now));\n\n"
            "MATCH (d:Decision)-[:BASED_ON]->(f:Fact)-[:FROM]->(ep:Episode {id: $ep_id})\n"
            "WHERE d.status <> 'poisoned'\n"
            "SET d.status = 'poisoned';\n\n"
            "MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{1,}(prev:Fact)\n"
            "WHERE prev.status <> 'quarantined'\n"
            "  AND NOT EXISTS {\n"
            "    (a:Fact {slot: $slot})-[:ABOUT]->(:Entity {key: $entity_key})\n"
            "    WHERE a.status = 'active' AND a.closedAt IS NULL\n"
            "  }\n"
            "WITH prev, length(p) AS hops ORDER BY hops ASC LIMIT 1\n"
            "SET prev.status = 'active', prev.closedAt = null, prev.validTo = null;"
        )

        def _op(conn: Any) -> dict[str, Any]:
            ep_match = _rows(
                conn,
                "MATCH (ep:Episode {id: $id}) RETURN ep.id AS ep_id",
                {"id": target},
            )
            if ep_match:
                episode_id = ep_match[0]["ep_id"]
            else:
                fact_ep = _rows(
                    conn,
                    "MATCH (f:Fact {id: $id})-[:FROM]->(ep:Episode) RETURN ep.id AS ep_id",
                    {"id": target},
                )
                if not fact_ep:
                    raise LookupError(f"Episode or Fact not found: {target}")
                episode_id = fact_ep[0]["ep_id"]

            # Idempotency check via EXISTS{}: skip creating duplicate Reviews when already quarantined.
            pending_check = _rows(
                conn,
                "MATCH (ep:Episode {id: $ep_id}) "
                "RETURN EXISTS { (f:Fact)-[:FROM]->(ep) WHERE f.status <> 'quarantined' } AS has_pending",
                {"ep_id": episode_id},
            )
            if not pending_check or not pending_check[0].get("has_pending"):
                existing_rev = _rows(
                    conn,
                    "MATCH (r:Review)-[:REJECTS]->(f:Fact)-[:FROM]->(ep:Episode {id: $ep_id}) "
                    "RETURN r.id AS review_id ORDER BY r.at DESC LIMIT 1",
                    {"ep_id": episode_id},
                )
                return {
                    "review_id": existing_rev[0]["review_id"] if existing_rev else rev_id,
                    "episode_id": episode_id,
                    "quarantined_facts": [],
                    "poisoned_decisions": [],
                    "restored_facts": [],
                    "cypher_used": cypher_used,
                }

            conn.execute(
                "CREATE (r:Review {id: $rev_id, by: $by, at: datetime($now), reason: $reason})",
                {
                    "rev_id": rev_id,
                    "by": clean_by,
                    "now": now_ts,
                    "reason": clean_reason,
                },
            )

            q_facts = _rows(
                conn,
                "MATCH (r:Review {id: $rev_id}), (f:Fact)-[:FROM]->(ep:Episode {id: $ep_id}) "
                "WHERE f.status <> 'quarantined' "
                "OPTIONAL MATCH (f)-[:ABOUT]->(e:Entity) "
                "MERGE (r)-[:REJECTS]->(f) "
                "SET f.status = 'quarantined', f.closedAt = coalesce(f.closedAt, datetime($now)) "
                "RETURN DISTINCT f.id AS fact_id, f.slot AS slot, e.key AS entity_key",
                {"rev_id": rev_id, "ep_id": episode_id, "now": now_ts},
            )

            p_decs = _rows(
                conn,
                "MATCH (d:Decision)-[:BASED_ON]->(f:Fact)-[:FROM]->(ep:Episode {id: $ep_id}) "
                "WHERE d.status <> 'poisoned' "
                "SET d.status = 'poisoned' "
                "RETURN DISTINCT d.id AS decision_id",
                {"ep_id": episode_id},
            )

            restored_ids: list[str] = []
            seen_slots: set[tuple[str | None, str]] = set()
            for row in q_facts:
                fid = row["fact_id"]
                slot = row["slot"]
                entity_key = row.get("entity_key")
                slot_scope = (entity_key, slot)
                if slot_scope in seen_slots:
                    continue
                seen_slots.add(slot_scope)

                # Walk quantified SUPERSEDES path to restore the nearest non-quarantined predecessor
                # only when no other active fact remains in the same (entity, slot).
                if entity_key:
                    prev_rows = _rows(
                        conn,
                        "MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{1,}(prev:Fact) "
                        "WHERE prev.status <> 'quarantined' "
                        "  AND NOT EXISTS { "
                        "    (a:Fact {slot: $slot})-[:ABOUT]->(:Entity {key: $entity_key}) "
                        "    WHERE a.status = 'active' AND a.closedAt IS NULL "
                        "  } "
                        "RETURN prev.id AS id, length(p) AS hops "
                        "ORDER BY hops ASC LIMIT 1",
                        {"fid": fid, "slot": slot, "entity_key": entity_key},
                    )
                else:
                    prev_rows = _rows(
                        conn,
                        "MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{1,}(prev:Fact) "
                        "WHERE prev.status <> 'quarantined' "
                        "  AND NOT EXISTS { "
                        "    (a:Fact {slot: $slot}) "
                        "    WHERE a.status = 'active' AND a.closedAt IS NULL "
                        "  } "
                        "RETURN prev.id AS id, length(p) AS hops "
                        "ORDER BY hops ASC LIMIT 1",
                        {"fid": fid, "slot": slot},
                    )
                if prev_rows:
                    prev_id = prev_rows[0]["id"]
                    conn.execute(
                        "MATCH (prev:Fact {id: $prev_id}) "
                        "SET prev.status = 'active', prev.closedAt = null, prev.validTo = null",
                        {"prev_id": prev_id},
                    )
                    if prev_id not in restored_ids:
                        restored_ids.append(prev_id)

            return {
                "review_id": rev_id,
                "episode_id": episode_id,
                "quarantined_facts": [r["fact_id"] for r in q_facts],
                "poisoned_decisions": [r["decision_id"] for r in p_decs],
                "restored_facts": restored_ids,
                "cypher_used": cypher_used,
            }

        return self._worker.tx(_op)
