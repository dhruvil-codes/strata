"""Deterministic zero-dependency local embeddings and safe Lucene query builder for Relate hybrid search."""

from __future__ import annotations

import hashlib
import math
import re
from typing import Iterable

EMBEDDING_DIM = 256
VECTOR_MIN_SCORE = 0.60  # Relate cosine score is (1 + cos) / 2; 0.60 => cos >= 0.20

_STOP_WORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "by", "do", "does", "for", "from",
    "how", "in", "is", "it", "of", "on", "or", "that", "the", "this", "to",
    "use", "used", "using", "was", "we", "what", "when", "where", "which", "with",
})

_LUCENE_RESERVED = frozenset({"and", "or", "not", "to"})

_CONCEPT_GROUPS: dict[str, tuple[str, ...]] = {
    "auth": (
        "auth", "authentication", "authenticate", "authenticates", "authenticated",
        "authorize", "authorizes", "authorization", "oauth", "oauth2", "bearer",
        "jwt", "token", "tokens", "credential", "credentials", "apikey", "key", "keys",
        "secret", "secrets", "login", "signin", "sso", "oidc", "pkce", "mtls",
        "identity", "verify", "verification", "caller", "rbac", "acl",
        "permission", "permissions",
    ),
    "retry": (
        "retry", "retries", "retrying", "backoff", "exponential", "attempt",
        "attempts", "resilience", "resilient", "transient", "5xx", "failure",
        "failures", "timeout", "timeouts", "circuit", "breaker", "fallback",
        "idempotent", "idempotency",
    ),
    "ratelimit": (
        "rate", "limit", "limits", "limiter", "throttle", "throttling",
        "quota", "burst", "rpm", "rps", "429", "concurrency",
    ),
    "http_api": (
        "endpoint", "endpoints", "route", "routes", "url", "uri", "path",
        "rest", "grpc", "graphql", "http", "https", "webhook", "webhooks",
        "request", "response", "payload", "api",
    ),
    "payment": (
        "payment", "payments", "billing", "charge", "charges", "checkout",
        "invoice", "stripe", "card", "currency", "usd", "refund", "subscription",
    ),
    "database": (
        "database", "db", "sql", "postgres", "postgresql", "mysql", "sqlite",
        "relate", "neo4j", "cypher", "graph", "index", "indexes", "schema",
        "migration", "migrations", "table", "query", "storage", "persist",
        "persistence", "transaction", "acid",
    ),
    "cache": (
        "cache", "caching", "redis", "memcached", "ttl", "expire", "expires",
        "expiration", "evict", "eviction", "memoize", "invalidate", "invalidation",
    ),
    "crypto": (
        "tls", "ssl", "encrypt", "encryption", "decrypt", "hash", "hashing",
        "bcrypt", "argon2", "argon2id", "hmac", "sha256", "rsa", "rs256",
        "hs256", "signature", "signing", "cert", "certificate", "cipher",
    ),
    "deploy": (
        "deploy", "deployment", "docker", "container", "kubernetes", "k8s",
        "pipeline", "release", "env", "dotenv", "config", "configuration",
        "staging", "production", "prod", "infra",
    ),
    "async_queue": (
        "queue", "kafka", "worker", "workers", "job", "jobs", "async",
        "background", "event", "events", "stream", "pubsub", "broker",
        "consumer", "producer",
    ),
    "observability": (
        "log", "logs", "logging", "metric", "metrics", "trace", "tracing",
        "telemetry", "observability", "alert", "alerts", "monitor", "monitoring",
        "audit",
    ),
    "search": (
        "search", "fulltext", "vector", "embedding", "embeddings", "semantic",
        "fuzzy", "bm25", "rrf", "ranking", "recall", "retrieve", "retrieval",
        "hybrid",
    ),
}

_TOKEN_TO_CONCEPTS: dict[str, tuple[str, ...]] = {}
for _concept, _words in _CONCEPT_GROUPS.items():
    for _word in _words:
        _TOKEN_TO_CONCEPTS[_word] = _TOKEN_TO_CONCEPTS.get(_word, ()) + (_concept,)


def _split_camel(token: str) -> list[str]:
    """Split CamelCase or snake/kebab identifiers into lowercase word pieces."""
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", token)
    spaced = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", spaced)
    return [p.lower() for p in re.findall(r"[a-zA-Z0-9]+", spaced) if p]


def extract_tokens(text: str) -> list[str]:
    """Extract normalized lowercase tokens (including camelCase splits), dropping stop words."""
    raw_chunks = re.findall(r"[a-zA-Z0-9]+", text or "")
    tokens: list[str] = []
    for chunk in raw_chunks:
        low = chunk.lower()
        if len(low) >= 2:
            tokens.append(low)
        parts = _split_camel(chunk)
        if len(parts) > 1:
            for part in parts:
                if len(part) >= 2 and part != low:
                    tokens.append(part)
    if not tokens:
        tokens = [c.lower() for c in raw_chunks if c]
    filtered = [t for t in tokens if t not in _STOP_WORDS]
    return filtered if filtered else tokens


def _add_feature(vec: list[float], feature: str, weight: float, dim: int) -> None:
    digest = hashlib.blake2b(feature.encode("utf-8"), digest_size=8).digest()
    idx = int.from_bytes(digest[:4], "little") % dim
    sign = 1.0 if (digest[4] & 1) == 0 else -1.0
    vec[idx] += sign * weight


def embed_text(text: str, dim: int = EMBEDDING_DIM) -> list[float]:
    """Compute a deterministic, L2-normalized local embedding using signed feature hashing."""
    vec = [0.0] * dim
    tokens = extract_tokens(text)

    if not tokens:
        cleaned = (text or "").strip().lower()
        if not cleaned:
            vec[0] = 1.0
            return vec
        _add_feature(vec, f"raw:{cleaned}", 1.0, dim)
    else:
        concept_counts: dict[str, int] = {}
        seen_tokens: set[str] = set()
        for tok in tokens:
            # Word unigram
            _add_feature(vec, f"w:{tok}", 2.0, dim)
            # Prefix stem for morphological overlap (e.g. authentication / auth)
            if len(tok) >= 5:
                _add_feature(vec, f"s:{tok[:4]}", 1.0, dim)
            # Character 3-grams and 4-grams (typo + morphology resilience)
            padded = f"<{tok}>"
            if len(padded) >= 3:
                for i in range(len(padded) - 2):
                    _add_feature(vec, f"g3:{padded[i:i + 3]}", 0.65, dim)
            if len(padded) >= 4:
                for i in range(len(padded) - 3):
                    _add_feature(vec, f"g4:{padded[i:i + 4]}", 0.45, dim)
            # Software-engineering concept buckets for paraphrase recall
            if tok not in seen_tokens:
                seen_tokens.add(tok)
                for concept in _TOKEN_TO_CONCEPTS.get(tok, ()):
                    concept_counts[concept] = concept_counts.get(concept, 0) + 1

        for concept, count in concept_counts.items():
            # Multi-dimension projection per concept so paraphrases score strongly above noise.
            weight = 2.4 * (1.0 + 0.35 * math.log1p(count))
            for slot in range(4):
                _add_feature(vec, f"c:{concept}:{slot}", weight, dim)

        # Adjacent token bigrams
        for i in range(len(tokens) - 1):
            if tokens[i] != tokens[i + 1]:
                _add_feature(vec, f"b:{tokens[i]}_{tokens[i + 1]}", 0.9, dim)

    norm = math.sqrt(sum(v * v for v in vec))
    if norm <= 1e-12:
        vec[0] = 1.0
        return vec
    return [round(v / norm, 6) for v in vec]


def embed_fact(
    *,
    slot: str,
    text: str,
    entities: str | Iterable[str] | None = None,
) -> list[float]:
    """Compute a deterministic Fact embedding combining entity names, slot, and text."""
    parts: list[str] = []
    if isinstance(entities, str):
        if entities.strip():
            parts.append(entities.strip())
    elif entities is not None:
        for ent in entities:
            if ent and str(ent).strip():
                parts.append(str(ent).strip())
    if slot:
        parts.append(slot.replace("/", " ").replace("_", " ").replace("-", " "))
    if text:
        parts.append(text)
    return embed_text(" ".join(parts))


def build_fulltext_query(query: str) -> str:
    """Build a safe Relate Lucene full-text query with exact boost, fuzzy (~1), and prefix wildcards."""
    tokens = extract_tokens(query)
    if not tokens:
        return ""

    clauses: list[str] = []
    seen: set[str] = set()
    seen_stems: set[str] = set()
    for tok in tokens[:8]:
        if tok in seen:
            continue
        seen.add(tok)
        if tok in _LUCENE_RESERVED:
            clauses.append(f'"{tok}"')
            continue
        clauses.append(f"{tok}^2.5")
        if len(tok) >= 4:
            clauses.append(f"{tok}~1")
            clauses.append(f"{tok}*")
        if len(tok) >= 7:
            stem = tok[:4]
            if (
                stem not in _STOP_WORDS
                and stem not in _LUCENE_RESERVED
                and stem not in seen
                and stem not in seen_stems
            ):
                seen_stems.add(stem)
                clauses.append(f"{stem}*^0.3")
    return " OR ".join(clauses)
