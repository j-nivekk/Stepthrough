"""Making, importing and deleting accounts: shared by the administrators' web page and ``python -m app.users``.

A list of people can be imported from a CSV file in the same layout as 4CAT's bulk user import: a ``name``
column, and optionally ``expires`` (the date the account is deleted), ``tags`` (separated by commas), ``password``
and ``notes``. Commas, semicolons or tabs may separate the columns. People without a password in the list get a
one-time link with which they set one.

A password an administrator supplies (in a list, or with ``python -m app.users add --password``) is kept as given,
even one that would be refused as a new password: it usually comes from another system, such as 4CAT, where people
already use it. The rules for new passwords apply to the ones people choose themselves.
"""

from __future__ import annotations

import csv
import io
import logging
import re
import shutil
import sqlite3
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Any

from . import external_accounts
from .accounts import MAX_PASSWORD_LENGTH, UserLink, new_user_link, password_problem, set_password
from .database import ADMIN_TAG, LOCAL_USER_ID, SHARED_TAG, VISITOR_TAG, connect
from .repository import (
    create_user,
    delete_expired_sessions_and_links,
    delete_user_links,
    delete_user_sessions,
    find_user_by_name,
    project_has_active_runs,
    projects_owned_only_by,
    set_password_source,
    users_due_for_deletion,
)
from .storage import project_dir
from .utils import utc_now

NAME_RE = re.compile(r"^[^\s\x00-\x1f\x7f]{1,200}$")
# A spreadsheet runs a cell starting with one of these as a formula, and names end up in CSV files of links.
FORMULA_STARTS = ("=", "+", "-", "@")
TAG_RE = re.compile(r"^[\w.-]{1,60}$")
MAX_IMPORT_BYTES = 2 * 1024 * 1024
MAX_IMPORT_ROWS = 5000


class AccountError(ValueError):
    """Input that cannot be used for an account; the message is meant for the person who typed it."""


class AccountBusy(Exception):
    """The user still has analyses running in a project that would be deleted with them."""


def clean_name(raw: str | None) -> str:
    name = (raw or "").strip()
    if not name:
        raise AccountError("Give the name the person will log in with.")
    if not NAME_RE.match(name):
        raise AccountError("A name has no spaces and at most 200 characters.")
    if name.startswith(FORMULA_STARTS):
        raise AccountError("A name cannot start with =, +, - or @, which spreadsheets read as a formula.")
    return name


def clean_display_name(raw: str | None) -> str | None:
    text = " ".join((raw or "").split())
    if len(text) > 200:
        raise AccountError("A display name has at most 200 characters.")
    return text or None


def clean_tags(raw: Iterable[str]) -> list[str]:
    tags = set()
    for item in raw:
        tag = item.strip()
        if not tag:
            continue
        if not TAG_RE.match(tag):
            raise AccountError(f"The tag `{tag}` can only use letters, digits, `-`, `_` and `.`.")
        tags.add(tag)
    return sorted(tags)


def split_tags(text: str | None) -> list[str]:
    """Tags typed as one piece of text, separated by commas or spaces."""
    return clean_tags(re.split(r"[,\s]+", text or ""))


def account_tags(raw: Iterable[str]) -> list[str]:
    tags = clean_tags(raw)
    if ADMIN_TAG in tags and SHARED_TAG in tags:
        raise AccountError("Administrator accounts cannot have the shared tag.")
    if ADMIN_TAG in tags and VISITOR_TAG in tags:
        raise AccountError("Administrator accounts cannot have the visitor tag.")
    if SHARED_TAG in tags and VISITOR_TAG in tags:
        raise AccountError("An account is shared or a visitor, not both: a visitor account is shared already.")
    return tags


# Accounts that sign in with another system's password can be none of these: administrators must get in while that
# system is down, and shared and visitor accounts are used by many people with one password of Stepthrough's own.
LOCAL_ONLY_TAGS = (ADMIN_TAG, SHARED_TAG, VISITOR_TAG)


def external_tags_problem(tags: Iterable[str]) -> str | None:
    """Why an external account cannot have these tags, or ``None``."""
    found = [tag for tag in LOCAL_ONLY_TAGS if tag in tags]
    if not found:
        return None
    service = external_accounts.service()
    where = service.label if service is not None else "another system"
    return (
        f"An account whose password lives in {where} cannot have the {' or '.join(found)} tag: "
        "administrators, shared and visitor accounts keep a Stepthrough password."
    )


def password_source_problem(source: str, tags: Iterable[str]) -> str | None:
    """Why an account with these tags cannot have its password in ``source``, or ``None``."""
    if source != external_accounts.EXTERNAL:
        return None
    if not external_accounts.is_on():
        return "Signing in with another system's accounts is not switched on for this server."
    return external_tags_problem(tags)


def switch_password_source(row: dict[str, Any], source: str) -> bool:
    """Move an account's password to ``source`` (``local`` or ``external``); whether anything changed. Its old
    password, open link and sessions belong to the old way of signing in, so all go: one made local needs a link to
    choose a password. Check ``password_source_problem`` first."""
    if row["id"] == LOCAL_USER_ID:
        raise AccountError("The built-in account cannot be changed.")
    if (row.get("password_source") or external_accounts.LOCAL) == source:
        return False
    set_password_source(row["id"], source)
    delete_user_links(row["id"])
    delete_user_sessions(row["id"])
    return True


def visitor_deletion_date(old_tags: Iterable[str], new_tags: Iterable[str], delete_after: str | None) -> str | None:
    """The deletion date an account ends up with: an account that gets the visitor tag now, without a date, gets the
    one the administrators chose for visitors (app/visitors.py); every other account keeps what it was given, also
    a visitor whose date an administrator took away later."""
    if delete_after or VISITOR_TAG not in new_tags or VISITOR_TAG in old_tags:
        return delete_after
    from .visitors import account_deletion_date  # (visitors imports the accounts this module makes)

    return account_deletion_date()


def clean_date(raw: str | date | None) -> str | None:
    """A deletion date as YYYY-MM-DD, from a date or text such as ``2027-02-01`` (a time after it is ignored)."""
    if raw is None or isinstance(raw, date):
        return raw.isoformat() if raw else None
    text = raw.strip()
    if not text:
        return None
    try:
        return date.fromisoformat(text[:10]).isoformat()
    except ValueError:
        raise AccountError(f"`{text}` is not a date. Write dates as YYYY-MM-DD, for example 2027-02-01.") from None


def create_account(
    name: str,
    *,
    display_name: str | None = None,
    tags: Iterable[str] = (),
    delete_after: str | date | None = None,
    notes: str | None = None,
    password: str | None = None,
    password_source: str = external_accounts.LOCAL,
) -> tuple[dict[str, Any], UserLink | None]:
    """Make an account. Without a password it gets an invitation link, which is returned with it. A password given
    here comes from an administrator and is kept as given (see the module's description). An external account
    (``password_source="external"``) signs in with another system's password, so it gets neither."""
    name = clean_name(name)
    if find_user_by_name(name):
        raise AccountError(f"There is already an account called {name}.")
    if password is not None and len(password) > MAX_PASSWORD_LENGTH:
        raise AccountError(f"Password for {name}: use at most {MAX_PASSWORD_LENGTH} characters.")
    clean = account_tags(tags)
    external = password_source == external_accounts.EXTERNAL
    if external:
        if not external_accounts.is_on():
            raise AccountError("Signing in with another system's accounts is not switched on for this server.")
        if password is not None:
            raise AccountError("An account that signs in with another system's password gets no password here.")
        if problem := external_tags_problem(clean):
            raise AccountError(problem)
    try:
        row = create_user(
            name,
            display_name=clean_display_name(display_name),
            tags=clean,
            delete_after=visitor_deletion_date((), clean, clean_date(delete_after)),
            notes=(notes or "").strip() or None,
            password_source=external_accounts.EXTERNAL if external else external_accounts.LOCAL,
        )
    except sqlite3.IntegrityError:
        # Made by another request between the look above and this one: two administrators adding the same name, or
        # two first sign-ins with another system's password at the same moment.
        raise AccountError(f"There is already an account called {name}.") from None
    if external:
        return row, None
    if password is not None:
        set_password(row["id"], password)
        return row, None
    return row, new_user_link(row["id"])


@dataclass
class ImportResult:
    created: list[tuple[dict[str, Any], UserLink | None]] = field(default_factory=list)
    existing: list[str] = field(default_factory=list)
    # (row number counting the header as 1, name if there was one, what was wrong)
    errors: list[tuple[int, str | None, str]] = field(default_factory=list)
    # People whose password from the list was kept although it would be refused as a new one.
    weak_passwords: list[str] = field(default_factory=list)


def read_user_list(data: bytes) -> list[dict[str, str]]:
    """The rows of a CSV list of people, with lower-case column names."""
    if len(data) > MAX_IMPORT_BYTES:
        raise AccountError(f"The list is larger than {MAX_IMPORT_BYTES // (1024 * 1024)} MB.")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("cp1252", errors="replace")  # Excel on Windows
    if not text.strip():
        raise AccountError("The list is empty.")
    try:
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel  # one column, so nothing to sniff
    reader = csv.DictReader(io.StringIO(text), dialect=dialect)
    reader.fieldnames = [(column or "").strip().lower() for column in reader.fieldnames or []]
    if "name" not in reader.fieldnames:
        raise AccountError("The list needs a `name` column (and may have `expires`, `tags`, `password` and `notes`).")
    rows = [{key: (value or "").strip() for key, value in row.items() if key} for row in reader]
    if len(rows) > MAX_IMPORT_ROWS:
        raise AccountError(f"The list has more than {MAX_IMPORT_ROWS} people; split it up.")
    return rows


def import_accounts(data: bytes, *, tags: Iterable[str] = (), delete_after: str | date | None = None) -> ImportResult:
    """Make an account for every new name in a CSV list. ``tags`` are added to everyone's, and ``delete_after``
    applies to rows without their own ``expires`` date. Names that already have an account are left as they are."""
    extra_tags = clean_tags(tags)
    default_delete_after = clean_date(delete_after)
    result = ImportResult()
    for number, row in enumerate(read_user_list(data), start=2):
        name = row.get("name") or None
        try:
            if name and find_user_by_name(name):
                result.existing.append(name)
                continue
            account = create_account(
                name or "",
                tags=[*extra_tags, *split_tags(row.get("tags"))],
                delete_after=clean_date(row.get("expires")) or default_delete_after,
                notes=row.get("notes"),
                password=row.get("password") or None,
            )
        except AccountError as error:
            result.errors.append((number, name, str(error)))
            continue
        result.created.append(account)
        if row.get("password") and password_problem(row["password"], account[0]["name"]):
            result.weak_passwords.append(account[0]["name"])
    return result


def delete_account(user_id: str) -> list[str]:
    """Hand sole ownership to the earliest eligible editor. Return the names of projects deleted with the user."""
    if user_id == LOCAL_USER_ID:
        raise AccountError("The built-in user cannot be deleted.")
    # Nobody may leave, join or start a run between choosing successors and removing the account.
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        projects = projects_owned_only_by(user_id)
        deleted = [project for project in projects if not project["successor"]]
        busy = [project["name"] for project in deleted if project_has_active_runs(project["id"])]
        if busy:
            raise AccountBusy(", ".join(busy))
        for project in projects:
            if project["successor"]:
                conn.execute(
                    "UPDATE project_members SET role = 'owner' WHERE project_id = ? AND member = ?",
                    (project["id"], project["successor"]),
                )
            else:
                conn.execute("DELETE FROM projects WHERE id = ?", (project["id"],))
        conn.execute("DELETE FROM project_members WHERE member = ?", (user_id,))
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
    for project in projects:
        if project["successor"]:
            logging.getLogger("stepthrough.accounts").info(
                "Handed project %s from %s to %s.", project["id"], user_id, project["successor"]
            )
        else:
            shutil.rmtree(project_dir(project["slug"], project["id"]), ignore_errors=True)
    return [project["name"] for project in deleted]


def delete_expired_accounts(today: date | None = None) -> list[str]:
    """Delete every account whose ``delete_after`` date has come (skipping, until next time, any whose analyses
    are still running), and forget expired sessions and links. Returns the deleted names."""
    delete_expired_sessions_and_links(utc_now())
    deleted = []
    for row in users_due_for_deletion((today or datetime.now(timezone.utc).date()).isoformat()):
        if row["id"] == LOCAL_USER_ID:
            continue
        try:
            delete_account(row["id"])
        except AccountBusy:
            continue
        deleted.append(row["name"])
    return deleted
