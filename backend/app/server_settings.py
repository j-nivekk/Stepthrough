"""Settings an administrator changes while the server runs, in the admin panel under **settings**.

Each starts as the server's configuration has it (``app/config.py``, from environment variables) and is stored in the
database once an administrator changes it, so it outlasts restarts. Changes take effect at once:

- ``analyses_at_a_time``: how many analyses run together (0: no limit); the rest wait their turn. Analyses share
  the server's one process, so more than two or three mostly slows everything else down.
- ``text_readers``: how many processes read the text of screenshots (``app/text_reading.py``); 0 turns text recognition
  off. ``text_threads``: how many threads, and so about how many processor cores, each of them uses.
- ``compression``: send JSON, pages, scripts and styles compressed (``app/compression.py``).
- ``live_spread_seconds``: in shared accounts, browsers showing a task reload it after a change at a random moment
  within this many seconds (after a short pause), so that they do not all ask at once.
- ``usage_keep_days``: how many days usage and traffic are kept (``app/usage.py``, ``app/traffic.py``); 0 records
  nothing, null keeps them for ever.
- ``visitor_keep_hours``: how long the projects of visitor accounts are kept, counted from when each was made
  (``app/visitors.py``).
- ``visitor_upload_mb``: the largest video a visitor account may upload; null: the server's own limit.
- ``visitor_storage_mb``: how much a visitor account may keep at once, videos and screenshots together; null: no
  limit.
- ``visitor_account_days``: the deletion date an account gets, so many days on, when it is given the visitor tag
  without one; null: none.

Only while signing in with another system's accounts is on (``app/external_accounts.py``), and absent otherwise:

- ``external_accounts_paused``: sign-ins through the other system are refused and its database is not contacted;
  open sessions continue, as during an outage.
- ``external_accounts_create``: someone the other system knows, without an account here, gets one at their first
  sign-in; otherwise an administrator makes it.
- ``external_accounts_tags``: the tags such an account gets (never admin, shared or visitor).
- ``external_accounts_delete_after``: the deletion date (YYYY-MM-DD) such an account gets; null: none.
"""

from __future__ import annotations

import json
import os
from typing import Any

from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from . import external_accounts, traffic, usage
from .report_window import MAX_DAYS
from .accounts import CurrentUser, require_admin
from .repository import get_server_settings, set_server_settings

DEFAULT_TEXT_READERS = 1
MOST_TEXT_THREADS = 4  # by default, where there are cores enough
DEFAULT_LIVE_SPREAD_SECONDS = 1.5
DEFAULT_USAGE_KEEP_DAYS = 14
DEFAULT_VISITOR_KEEP_HOURS = 72
DEFAULT_VISITOR_UPLOAD_MB = 500
DEFAULT_VISITOR_STORAGE_MB = 2000
DEFAULT_VISITOR_ACCOUNT_DAYS = 14
# Settings that may be null on purpose (sent as null, unlike one left out, which stays as it is).
NULLABLE = {
    "usage_keep_days",
    "visitor_upload_mb",
    "visitor_storage_mb",
    "visitor_account_days",
    "external_accounts_delete_after",
}
EXTERNAL_DEFAULTS: dict[str, Any] = {
    "external_accounts_paused": False,
    "external_accounts_create": False,
    "external_accounts_tags": [],
    "external_accounts_delete_after": None,
}

_changed: dict[str, Any] = {}
_configured_analyses: int | None = None


def _default_text_threads() -> int:
    """Half the processor's cores, so that analyses and the app keep the others, but no more than help."""
    try:
        cores = len(os.sched_getaffinity(0))
    except AttributeError:  # not on macOS and Windows
        cores = os.cpu_count() or 1
    return max(1, min(MOST_TEXT_THREADS, cores // 2))


def defaults() -> dict[str, Any]:
    known = {
        "analyses_at_a_time": _configured_analyses or 0,
        "text_readers": DEFAULT_TEXT_READERS,
        "text_threads": _default_text_threads(),
        "compression": True,
        "live_spread_seconds": DEFAULT_LIVE_SPREAD_SECONDS,
        "usage_keep_days": DEFAULT_USAGE_KEEP_DAYS,
        "visitor_keep_hours": DEFAULT_VISITOR_KEEP_HOURS,
        "visitor_upload_mb": DEFAULT_VISITOR_UPLOAD_MB,
        "visitor_storage_mb": DEFAULT_VISITOR_STORAGE_MB,
        "visitor_account_days": DEFAULT_VISITOR_ACCOUNT_DAYS,
    }
    if external_accounts.is_on():
        known |= {key: list(value) if isinstance(value, list) else value for key, value in EXTERNAL_DEFAULTS.items()}
    return known


def load(configured_analyses: int | None) -> None:
    """Read what administrators changed; at startup, and after a factory reset. ``configured_analyses`` is the
    configuration's limit (``STEPTHROUGH_MAX_CONCURRENT_RUNS``)."""
    global _configured_analyses
    _configured_analyses = configured_analyses
    _changed.clear()
    known = defaults()
    for key, raw in get_server_settings().items():
        if key in known:
            _changed[key] = json.loads(raw)


def value(key: str) -> Any:
    return _changed.get(key, defaults()[key])


def analyses_limit() -> int | None:
    """The limit for the job manager: None for no limit."""
    return value("analyses_at_a_time") or None


def external_setting(key: str) -> Any:
    """A setting for external accounts, whether or not they are on (off, each has its default)."""
    return _changed.get(key, EXTERNAL_DEFAULTS[key])


def compression_enabled() -> bool:
    return bool(value("compression"))


def keep_days() -> int | None:
    """How many days usage and traffic are kept: 0 records nothing, None keeps them for ever."""
    return value("usage_keep_days")


class ServerSettingsUpdate(BaseModel):
    analyses_at_a_time: int | None = Field(default=None, ge=0, le=64)
    text_readers: int | None = Field(default=None, ge=0, le=8)
    text_threads: int | None = Field(default=None, ge=1, le=32)
    compression: bool | None = None
    live_spread_seconds: float | None = Field(default=None, ge=0, le=10)
    usage_keep_days: int | None = Field(default=None, ge=0, le=MAX_DAYS)  # null: for ever
    visitor_keep_hours: int | None = Field(default=None, ge=1, le=24 * 365)
    visitor_upload_mb: int | None = Field(default=None, ge=1, le=1_000_000)  # null: the server's limit
    visitor_storage_mb: int | None = Field(default=None, ge=1, le=10_000_000)  # null: no limit
    visitor_account_days: int | None = Field(default=None, ge=1, le=3650)  # null: no date
    external_accounts_paused: bool | None = None
    external_accounts_create: bool | None = None
    external_accounts_tags: list[str] | None = Field(default=None, max_length=20)
    external_accounts_delete_after: str | None = Field(default=None, max_length=40)  # null: no date


def _describe() -> dict[str, dict[str, Any]]:
    return {key: {"value": value(key), "default": default} for key, default in defaults().items()}


def _check_external(changes: dict[str, Any]) -> None:
    """The tags and deletion date for accounts made at a first sign-in: tags an external account may have, and a
    date still to come (an account made with a date gone by would be deleted within the hour)."""
    from .user_admin import AccountError, clean_date, clean_tags, external_tags_problem

    try:
        if "external_accounts_tags" in changes:
            tags = clean_tags(changes["external_accounts_tags"] or [])
            if problem := external_tags_problem(tags):
                raise AccountError(problem)
            changes["external_accounts_tags"] = tags
        if changes.get("external_accounts_delete_after") is not None:
            day = clean_date(changes["external_accounts_delete_after"])
            # in UTC, as the first sign-in that reads it (account_routes.py)
            if day is not None and day <= datetime.now(timezone.utc).date().isoformat():
                raise AccountError("Choose a deletion date after today.")
            changes["external_accounts_delete_after"] = day
    except AccountError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None


router = APIRouter()


@router.get("/admin/server-settings")
def read_server_settings(user: CurrentUser) -> dict[str, dict[str, Any]]:
    require_admin(user)
    return _describe()


@router.patch("/admin/server-settings")
def change_server_settings(payload: ServerSettingsUpdate, request: Request, user: CurrentUser) -> dict[str, dict[str, Any]]:
    require_admin(user)
    known = defaults()
    sent = payload.model_dump(exclude_unset=True)
    changes = {key: new for key, new in sent.items() if new is not None or key in NULLABLE}
    if any(key not in known for key in changes):
        raise HTTPException(status_code=422, detail="Signing in with another system's accounts is not switched on here.")
    _check_external(changes)
    # A value equal to the configuration's is not stored, so a later change of the configuration applies again.
    set_server_settings({key: None if new == known[key] else json.dumps(new) for key, new in changes.items()})
    load(_configured_analyses)
    if "analyses_at_a_time" in changes:
        request.app.state.job_manager.set_max_concurrent_runs(analyses_limit())
    if "text_readers" in changes or "text_threads" in changes:
        request.app.state.text_reading.apply_limits()
    if "usage_keep_days" in changes:
        usage.purge(keep_days())  # a shorter time applies to what is kept already
        traffic.purge(keep_days())
    return _describe()
