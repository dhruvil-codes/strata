"""Single-thread worker owning a thread-bound relate-db Connection."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import threading
from typing import Any, Callable, TypeVar

import relate

from strata.schema import ensure_schema

T = TypeVar("T")


class StorageLockedError(RuntimeError):
    """Raised when another OS process already holds the lock on a .rl file."""

    def __init__(self, db_path: Path, detail: str = "") -> None:
        self.db_path = db_path
        msg = (
            f"Relate storage locked: {db_path}. "
            "Relate allows only one OS process per .rl file. "
            "If `strata serve` is already running, proxy via STRATA_URL "
            "(default http://127.0.0.1:8765) or stop the other process."
        )
        if detail:
            msg = f"{msg} ({detail})"
        super().__init__(msg)


class RelateWorker:
    """Dedicated single-thread executor that owns and serializes a relate.Connection."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path).expanduser().resolve()
        self._executor = ThreadPoolExecutor(
            max_workers=1,
            thread_name_prefix="relate-db",
        )
        self._conn: relate.Connection | None = None
        self._closed = False
        self._state_lock = threading.Lock()

    def _ensure_conn_on_worker(self) -> relate.Connection:
        if self._conn is not None and not self._conn.closed:
            return self._conn

        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        try:
            conn = relate.connect(str(self.db_path))
        except relate.OperationalError as exc:
            if "storage locked" in str(exc).lower():
                raise StorageLockedError(self.db_path, str(exc)) from exc
            raise

        try:
            conn.autocommit = False
            ensure_schema(conn)
        except Exception:
            try:
                conn.close()
            except Exception:
                pass
            raise

        self._conn = conn
        return conn

    def run(self, fn: Callable[[relate.Connection], T]) -> T:
        """Run a callable receiving the thread-bound relate.Connection."""
        with self._state_lock:
            if self._closed:
                raise RuntimeError("RelateWorker is closed")

        def _task() -> T:
            conn = self._ensure_conn_on_worker()
            try:
                return fn(conn)
            except Exception:
                try:
                    conn.rollback()
                except Exception:
                    pass
                raise

        return self._executor.submit(_task).result()

    def tx(self, fn: Callable[[relate.Connection], T]) -> T:
        """Run a callable inside an explicit transaction with commit/rollback."""
        with self._state_lock:
            if self._closed:
                raise RuntimeError("RelateWorker is closed")

        def _task() -> T:
            conn = self._ensure_conn_on_worker()
            conn.autocommit = False
            try:
                result = fn(conn)
                conn.commit()
                return result
            except Exception:
                try:
                    conn.rollback()
                except Exception:
                    pass
                raise

        return self._executor.submit(_task).result()

    def close(self) -> None:
        """Close the relate.Connection on the worker thread and stop the executor."""
        with self._state_lock:
            if self._closed:
                return
            self._closed = True

        def _close_conn() -> None:
            if self._conn is not None:
                try:
                    if not self._conn.closed:
                        self._conn.close()
                finally:
                    self._conn = None

        try:
            self._executor.submit(_close_conn).result()
        finally:
            self._executor.shutdown(wait=True)

    def __enter__(self) -> RelateWorker:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()
