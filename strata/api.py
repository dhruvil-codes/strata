"""FastAPI REST API and optional static UI host for Strata."""

from __future__ import annotations

from contextlib import asynccontextmanager
import os
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from strata import __version__
from strata.db_worker import StorageLockedError
from strata.store import StrataStore

DEFAULT_CORS_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8765",
    "http://127.0.0.1:8765",
]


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


def _default_ui_dist() -> Path:
    return Path(__file__).resolve().parent.parent / "ui" / "dist"


def create_app(
    db_path: str | Path | None = None,
    store: StrataStore | None = None,
    ui_dist_dir: str | Path | None = None,
) -> FastAPI:
    """Create the FastAPI application bound to a single StrataStore instance."""
    resolved_db = Path(
        db_path if db_path is not None else os.environ.get("STRATA_DB", "./strata.rl")
    ).expanduser().resolve()
    owns_store = store is None

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if owns_store:
            app.state.store = StrataStore(resolved_db)
        else:
            app.state.store = store
        try:
            yield
        finally:
            if owns_store and getattr(app.state, "store", None) is not None:
                app.state.store.close()
                app.state.store = None

    app = FastAPI(
        title="Strata API",
        version=__version__,
        lifespan=lifespan,
    )
    app.state.store = store
    app.state.db_path = resolved_db

    app.add_middleware(
        CORSMiddleware,
        allow_origins=DEFAULT_CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _get_store(request: Request) -> StrataStore:
        active: StrataStore | None = getattr(request.app.state, "store", None)
        if active is None:
            active = StrataStore(resolved_db)
            request.app.state.store = active
        return active

    @app.exception_handler(StorageLockedError)
    async def _handle_storage_locked(_request: Request, exc: StorageLockedError) -> JSONResponse:
        return JSONResponse(status_code=503, content={"detail": str(exc)})

    @app.get("/api/health")
    def health(request: Request) -> dict[str, Any]:
        active = _get_store(request)
        return {
            "status": "ok",
            "db_path": str(active.db_path),
            "version": __version__,
        }

    @app.get("/api/graph")
    def get_graph(
        request: Request,
        at: str | None = Query(default=None),
        mode: Literal["belief", "truth"] = Query(default="belief"),
    ) -> dict[str, Any]:
        active = _get_store(request)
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
        active = _get_store(request)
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

    @app.get("/api/trace/{node_id}")
    def get_trace(request: Request, node_id: str) -> dict[str, Any]:
        active = _get_store(request)
        try:
            return active.trace(node_id)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.post("/api/remember")
    def post_remember(request: Request, payload: RememberRequest) -> dict[str, Any]:
        active = _get_store(request)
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

    @app.post("/api/decision")
    def post_decision(request: Request, payload: DecisionRequest) -> dict[str, Any]:
        active = _get_store(request)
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
        active = _get_store(request)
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
            active = _get_store(request)
            return {
                "service": "strata",
                "status": "ok",
                "db_path": str(active.db_path),
                "ui_built": False,
                "hint": "API is running at /api/health and /api/graph. Build ui/ to serve the web UI.",
            }

    return app
