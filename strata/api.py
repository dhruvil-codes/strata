"""FastAPI REST API and optional static UI host for Strata."""

from __future__ import annotations

from contextlib import asynccontextmanager
from urllib.parse import urlsplit
import os
from pathlib import Path
import threading
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from strata import __version__
from strata.db_worker import StorageLockedError
from strata.demo_data import seed_demo_store
from strata.store import StrataStore

DEFAULT_CORS_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8765",
    "http://127.0.0.1:8765",
]

LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost", "testclient"}


class RememberRequest(BaseModel):
    entity: str = Field(..., min_length=1)
    slot: str = Field(..., min_length=1)
    text: str = Field(..., min_length=1)
    tool: str = "agent"
    source: str = "session"
    kind: str = "tool_call"
    session: str = "default"
    valid_from: str | None = None
    recorded_at: str | None = None
    entity_kind: str = "component"
    episode_id: str | None = None
    episode_text: str | None = None


class DecisionRequest(BaseModel):
    summary: str = Field(..., min_length=1)
    fact_ids: list[str] = Field(default_factory=list)
    at: str | None = None


class QuarantineRequest(BaseModel):
    target_id: str = Field(..., min_length=1)
    reason: str = Field(..., min_length=1)
    by: str = "human"


class BatchFactItem(BaseModel):
    entity: str = Field(..., min_length=1)
    slot: str = Field(..., min_length=1)
    text: str = Field(..., min_length=1)
    ref: str | None = None
    tool: str | None = None
    source: str | None = None
    kind: str | None = None
    session: str | None = None
    valid_from: str | None = None
    recorded_at: str | None = None
    entity_kind: str = "component"
    episode_id: str | None = None
    episode_text: str | None = None


class BatchDecisionItem(BaseModel):
    summary: str = Field(..., min_length=1)
    entity: str | None = None
    fact_ids: list[str] = Field(default_factory=list)
    fact_refs: list[str] = Field(default_factory=list)
    fact_slots: list[str] = Field(default_factory=list)
    at: str | None = None


class BatchRequest(BaseModel):
    facts: list[BatchFactItem] = Field(default_factory=list)
    decisions: list[BatchDecisionItem] = Field(default_factory=list)
    session: str = "default"
    tool: str = "agent"
    source: str = "session"
    kind: str = "tool_call"
    recorded_at: str | None = None


class OpenStoreRequest(BaseModel):
    db_path: str = ""


def _default_ui_dist() -> Path:
    dev_dist = Path(__file__).resolve().parent.parent / "ui" / "dist"
    if (dev_dist / "index.html").is_file():
        return dev_dist
    return Path(__file__).resolve().parent / "ui_dist"


def _is_loopback_client(request: Request) -> bool:
    """Return True if the request comes from a loopback host or remote open is allowed."""
    if os.getenv("STRATA_ALLOW_REMOTE_OPEN") == "1":
        return True
    host = request.client.host if request.client and request.client.host else ""
    normalized = host.strip().lower()
    if normalized in LOOPBACK_HOSTS:
        return True
    if normalized.startswith("::ffff:127."):
        return True
    return False


def _discover_available_stores(
    active_db_path: Path,
    discovery_dir: Path | None = None,
) -> list[str]:
    """Auto-discover existing `.rl` files in cwd and `demo/`, plus the active store."""
    base_dir = discovery_dir if discovery_dir is not None else Path.cwd()
    found: set[str] = set()

    if active_db_path.exists() and active_db_path.is_file():
        found.add(str(active_db_path.resolve()))
    else:
        found.add(str(active_db_path))

    for folder in (base_dir, base_dir / "demo"):
        if not folder.is_dir():
            continue
        try:
            for entry in folder.iterdir():
                if entry.is_file() and entry.suffix.lower() == ".rl":
                    found.add(str(entry.resolve()))
        except OSError:
            continue

    return sorted(found)


def create_app(
    db_path: str | Path | None = None,
    store: StrataStore | None = None,
    ui_dist_dir: str | Path | None = None,
    discovery_dir: str | Path | None = None,
) -> FastAPI:
    """Create the FastAPI application bound to a single StrataStore instance."""
    resolved_db = Path(
        db_path if db_path is not None else os.environ.get("STRATA_DB", "./strata.rl")
    ).expanduser().resolve()
    resolved_discovery_dir = (
        Path(discovery_dir).expanduser().resolve() if discovery_dir is not None else None
    )
    initial_owns_store = store is None
    store_lock = threading.RLock()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        with store_lock:
            if app.state.owns_store:
                app.state.store = StrataStore(app.state.db_path)
            else:
                app.state.store = store
        try:
            yield
        finally:
            with store_lock:
                if app.state.owns_store and getattr(app.state, "store", None) is not None:
                    app.state.store.close()
                    app.state.store = None

    app = FastAPI(
        title="Strata API",
        version=__version__,
        lifespan=lifespan,
    )
    app.state.store = store
    app.state.db_path = resolved_db
    app.state.owns_store = initial_owns_store
    app.state.store_lock = store_lock

    allowed_hosts = {"127.0.0.1", "localhost", "::1", "testserver"}

    @app.middleware("http")
    async def _loopback_host_guard(request: Request, call_next: Any) -> Any:
        if os.getenv("STRATA_ALLOW_REMOTE_OPEN") != "1":
            raw_host = request.headers.get("host", "")
            hostname = urlsplit(f"//{raw_host}").hostname if raw_host else ""
            if hostname and hostname.lower() not in allowed_hosts:
                return JSONResponse(status_code=400, content={"detail": "Invalid Host header"})
        return await call_next(request)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=DEFAULT_CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _get_store_locked(request: Request) -> StrataStore:
        active: StrataStore | None = getattr(request.app.state, "store", None)
        if active is None:
            active = StrataStore(request.app.state.db_path)
            request.app.state.store = active
            request.app.state.owns_store = True
        return active

    @app.exception_handler(StorageLockedError)
    async def _handle_storage_locked(_request: Request, exc: StorageLockedError) -> JSONResponse:
        return JSONResponse(status_code=503, content={"detail": str(exc)})

    @app.get("/api/health")
    def health(request: Request) -> dict[str, Any]:
        with store_lock:
            active = _get_store_locked(request)
            active_path = active.db_path
        return {
            "status": "ok",
            "db_path": str(active_path),
            "version": __version__,
            "available_stores": _discover_available_stores(
                active_path,
                discovery_dir=resolved_discovery_dir,
            ),
        }

    @app.post("/api/open")
    def post_open_store(request: Request, payload: OpenStoreRequest) -> dict[str, Any]:
        if not _is_loopback_client(request):
            raise HTTPException(
                status_code=403,
                detail=(
                    "Switching stores is restricted to loopback clients. "
                    "Set STRATA_ALLOW_REMOTE_OPEN=1 to allow remote requests."
                ),
            )

        raw_path = payload.db_path.strip()
        if not raw_path or "\x00" in raw_path:
            raise HTTPException(
                status_code=400,
                detail="db_path must be a non-empty path to an existing .rl file.",
            )

        try:
            target = Path(raw_path).expanduser().resolve()
        except (OSError, ValueError) as exc:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid store path {raw_path!r}: {exc}",
            ) from exc

        if not target.exists():
            raise HTTPException(
                status_code=400,
                detail=f"Relate store file not found: {target}",
            )
        if not target.is_file():
            raise HTTPException(
                status_code=400,
                detail=f"Path is not a file: {target}",
            )
        if target.suffix.lower() != ".rl":
            raise HTTPException(
                status_code=400,
                detail=f"Store file must end with .rl, got: {target.name}",
            )

        with store_lock:
            active = _get_store_locked(request)
            previous_path = active.db_path

            if target == previous_path:
                return {
                    "status": "ok",
                    "db_path": str(previous_path),
                    "previous_db_path": str(previous_path),
                    "switched": False,
                    "available_stores": _discover_available_stores(
                        previous_path,
                        discovery_dir=resolved_discovery_dir,
                    ),
                }

            candidate: StrataStore | None = None
            try:
                candidate = StrataStore(target)
                if not candidate.ping():
                    raise RuntimeError("Relate health probe failed.")
            except StorageLockedError as exc:
                if candidate is not None:
                    candidate.close()
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            except Exception as exc:
                if candidate is not None:
                    candidate.close()
                raise HTTPException(
                    status_code=400,
                    detail=f"Unable to open Relate store {target}: {exc}",
                ) from exc

            old_store = active
            request.app.state.store = candidate
            request.app.state.db_path = target
            request.app.state.owns_store = True
            try:
                old_store.close()
            except Exception:
                pass

            return {
                "status": "ok",
                "db_path": str(target),
                "previous_db_path": str(previous_path),
                "switched": True,
                "available_stores": _discover_available_stores(
                    target,
                    discovery_dir=resolved_discovery_dir,
                ),
            }

    @app.get("/api/graph")
    def get_graph(
        request: Request,
        at: str | None = Query(default=None),
        mode: Literal["belief", "truth"] = Query(default="belief"),
    ) -> dict[str, Any]:
        with store_lock:
            active = _get_store_locked(request)
            try:
                return active.graph_as_of(at=at, mode=mode)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/api/recall")
    def get_recall(
        request: Request,
        q: str = Query(default=""),
        entity: str | None = Query(default=None),
        as_of: str | None = Query(default=None),
        limit: int = Query(default=20, ge=1, le=500),
    ) -> dict[str, Any]:
        with store_lock:
            active = _get_store_locked(request)
            try:
                facts, cypher_used, norm_as_of = active.recall_with_meta(
                    query=q,
                    entity=entity,
                    as_of=as_of,
                    limit=limit,
                )
                return {
                    "facts": facts,
                    "as_of": norm_as_of,
                    "count": len(facts),
                    "cypher_used": cypher_used,
                }
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/api/context")
    def get_context(
        request: Request,
        q: str = "",
        entity: str | None = None,
        limit: int = Query(default=30, ge=1, le=100),
    ) -> dict[str, Any]:
        with store_lock:
            active = _get_store_locked(request)
            try:
                return active.context_briefing(query=q, entity=entity, limit=limit)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/api/conflicts")
    def get_conflicts(
        request: Request,
        entity: str | None = Query(default=None),
        limit: int = Query(default=20, ge=1, le=200),
    ) -> dict[str, Any]:
        with store_lock:
            active = _get_store_locked(request)
            try:
                return active.list_conflicts(entity=entity, limit=limit)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/api/trace/{node_id}")
    def get_trace(request: Request, node_id: str) -> dict[str, Any]:
        with store_lock:
            active = _get_store_locked(request)
            try:
                return active.trace(node_id)
            except LookupError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.post("/api/remember")
    def post_remember(request: Request, payload: RememberRequest) -> dict[str, Any]:
        with store_lock:
            active = _get_store_locked(request)
            try:
                return active.remember(
                    entity=payload.entity,
                    slot=payload.slot,
                    text=payload.text,
                    tool=payload.tool,
                    source=payload.source,
                    kind=payload.kind,
                    session=payload.session,
                    valid_from=payload.valid_from,
                    recorded_at=payload.recorded_at,
                    entity_kind=payload.entity_kind,
                    episode_id=payload.episode_id,
                    episode_text=payload.episode_text,
                )
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.post("/api/batch")
    def post_batch(request: Request, payload: BatchRequest) -> dict[str, Any]:
        with store_lock:
            active = _get_store_locked(request)
            try:
                return active.remember_batch(
                    facts=[item.model_dump() for item in payload.facts],
                    decisions=[item.model_dump() for item in payload.decisions],
                    session=payload.session,
                    tool=payload.tool,
                    source=payload.source,
                    kind=payload.kind,
                    recorded_at=payload.recorded_at,
                )
            except LookupError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.post("/api/decision")
    def post_decision(request: Request, payload: DecisionRequest) -> dict[str, Any]:
        with store_lock:
            active = _get_store_locked(request)
            try:
                return active.record_decision(
                    summary=payload.summary,
                    fact_ids=payload.fact_ids,
                    at=payload.at,
                )
            except LookupError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.post("/api/quarantine")
    def post_quarantine(request: Request, payload: QuarantineRequest) -> dict[str, Any]:
        with store_lock:
            active = _get_store_locked(request)
            try:
                return active.quarantine(
                    target_id=payload.target_id,
                    reason=payload.reason,
                    by=payload.by,
                )
            except LookupError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.post("/api/demo/seed")
    def post_seed_demo(request: Request, force: bool = False) -> dict[str, Any]:
        if not _is_loopback_client(request):
            raise HTTPException(
                status_code=403,
                detail="Seeding demo data is restricted to loopback clients.",
            )
        with store_lock:
            active = _get_store_locked(request)
            if not force and active.graph_as_of()["nodes"]:
                raise HTTPException(
                    status_code=409,
                    detail="Active store already contains memories. Pass force=true or switch to an empty .rl file.",
                )
            return seed_demo_store(active)

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
    def api_not_found(rest: str) -> JSONResponse:
        return JSONResponse(status_code=404, content={"detail": f"Unknown API endpoint: /api/{rest}"})

    dist_root = Path(ui_dist_dir).resolve() if ui_dist_dir is not None else _default_ui_dist().resolve()
    index_html = dist_root / "index.html"

    if dist_root.is_dir() and index_html.is_file():
        assets_dir = dist_root / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/", include_in_schema=False)
        def serve_index() -> FileResponse:
            return FileResponse(str(index_html))

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_spa(full_path: str) -> FileResponse:
            candidate = (dist_root / full_path).resolve()
            if dist_root in candidate.parents and candidate.is_file():
                return FileResponse(str(candidate))
            return FileResponse(str(index_html))
    else:

        @app.get("/", include_in_schema=False)
        def root_status(request: Request) -> dict[str, Any]:
            with store_lock:
                active = _get_store_locked(request)
                active_path = active.db_path
            return {
                "service": "strata",
                "status": "ok",
                "db_path": str(active_path),
                "ui_built": False,
                "hint": "API is running at /api/health and /api/graph. Build ui/ to serve the web UI.",
            }

    return app
