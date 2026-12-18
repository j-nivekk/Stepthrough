"""A project's coding schemes: ordered dimensions, ordered tags, and the tags applied to steps.

A project has several coding schemes, in order, and every run of it uses one; a run has a scheme exactly when its
project has one. The first scheme (by position) is the one the functions act on when they are given no ``scheme_id``.
Switching a run to another scheme keeps the tags its steps have in the old one, hidden, until it switches back.
Dimensions are ordered and either allow several tags on a step (``multiple``) or one only. Names are normalised by
collapsing and trimming whitespace, and compared case-insensitively (``casefold``) within their scope. Every check
and write runs in a single ``BEGIN IMMEDIATE`` transaction so concurrent requests cannot race past uniqueness or limit
checks.
"""

from __future__ import annotations

import re
import sqlite3
import unicodedata
from collections.abc import Mapping, Sequence
from contextlib import contextmanager
from typing import Any
from uuid import uuid4

from .database import connect
from .utils import utc_now

DEFAULT_SCHEME_NAME = "Coding scheme"
MAX_SCHEME_NAME_LENGTH = 60
MAX_SCHEMES_PER_PROJECT = 20
MAX_DIMENSION_NAME_LENGTH = 60
MAX_SHORT_NAME_LENGTH = 24
MAX_TAG_NAME_LENGTH = 80
MAX_DESCRIPTION_LENGTH = 500
MAX_DIMENSIONS_PER_SCHEME = 40
MAX_DIMENSIONS_PER_PROJECT = MAX_DIMENSIONS_PER_SCHEME  # the name before 1.5.12
MAX_TAGS_PER_DIMENSION = 300

SCHEME_NOT_IN_PROJECT = "This coding scheme is not in this project."
_SCHEME_ORDER = "ORDER BY position ASC, created_at ASC, id ASC"

_NON_WORD_RE = re.compile(r"\W+")


class CodingError(Exception):
    """Rule, conflict or lookup error in a coding scheme, carrying its HTTP status and plain message."""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


@contextmanager
def _immediate():
    """A transaction that takes SQLite's write lock up front so concurrent browsers cannot both add the same name."""
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
        except BaseException:
            conn.rollback()
            raise


def clean_scheme_name(raw: str) -> str:
    name = " ".join(raw.split())
    if not name:
        raise CodingError(422, "Coding scheme name cannot be empty.")
    if len(name) > MAX_SCHEME_NAME_LENGTH:
        raise CodingError(422, f"Coding scheme name may be at most {MAX_SCHEME_NAME_LENGTH} characters.")
    return name


def clean_dimension_name(raw: str) -> str:
    name = " ".join(raw.split())
    if not name:
        raise CodingError(422, "Dimension name cannot be empty.")
    if len(name) > MAX_DIMENSION_NAME_LENGTH:
        raise CodingError(422, f"Dimension name may be at most {MAX_DIMENSION_NAME_LENGTH} characters.")
    return name


def clean_short_name(raw: str | None) -> str | None:
    if raw is None:
        return None
    name = " ".join(raw.split())
    if not name:
        return None
    if len(name) > MAX_SHORT_NAME_LENGTH:
        raise CodingError(422, f"Shorthand may be at most {MAX_SHORT_NAME_LENGTH} characters.")
    return name


def clean_tag_name(raw: str) -> str:
    name = " ".join(raw.split())
    if not name:
        raise CodingError(422, "Tag name cannot be empty.")
    if len(name) > MAX_TAG_NAME_LENGTH:
        raise CodingError(422, f"Tag name may be at most {MAX_TAG_NAME_LENGTH} characters.")
    if ";" in name:
        raise CodingError(422, "Tag names cannot contain semicolons.")
    return name


def clean_description(raw: str | None) -> str | None:
    if raw is None:
        return None
    text = raw.strip()
    if not text:
        return None
    if len(text) > MAX_DESCRIPTION_LENGTH:
        raise CodingError(422, f"Description may be at most {MAX_DESCRIPTION_LENGTH} characters.")
    return text


def column_names(dimensions: Sequence[Mapping[str, Any] | str]) -> list[str]:
    """The ``steps.csv`` column name of each dimension in order, always avoiding names already given."""
    used: set[str] = set()
    columns: list[str] = []
    for item in dimensions:
        raw = item if isinstance(item, str) else item["name"]
        normalised = unicodedata.normalize("NFC", raw.lower())
        slug = _NON_WORD_RE.sub("_", normalised).strip("_") or "dimension"
        base = f"tags_{slug}"
        column = base
        suffix = 2
        while column in used:
            column = f"{base}_{suffix}"
            suffix += 1
        used.add(column)
        columns.append(column)
    return columns


def first_scheme_id(conn: sqlite3.Connection, project_id: str) -> str | None:
    """The id of the project's first coding scheme, or None when it has none."""
    row = conn.execute(
        f"SELECT id FROM coding_schemes WHERE project_id = ? {_SCHEME_ORDER} LIMIT 1", (project_id,)
    ).fetchone()
    return row[0] if row is not None else None


def _give_runs_scheme(conn: sqlite3.Connection, project_id: str, scheme_id: str) -> None:
    """Give every run of the project without a coding scheme this one."""
    conn.execute(
        """
        UPDATE detection_runs SET coding_scheme_id = ?
        WHERE coding_scheme_id IS NULL AND recording_id IN (SELECT id FROM recordings WHERE project_id = ?)
        """,
        (scheme_id, project_id),
    )


def ensure_scheme(conn: sqlite3.Connection, project_id: str, now: str) -> str:
    """The id of the project's first coding scheme, made (named ``DEFAULT_SCHEME_NAME``) when it has none. Runs of the
    project without a scheme are given it. Call it inside an open transaction."""
    scheme_id = first_scheme_id(conn, project_id)
    if scheme_id is None:
        scheme_id = uuid4().hex
        conn.execute(
            """
            INSERT INTO coding_schemes (id, project_id, name, description, position, created_at)
            VALUES (?, ?, ?, NULL, 0, ?)
            """,
            (scheme_id, project_id, DEFAULT_SCHEME_NAME, now),
        )
    _give_runs_scheme(conn, project_id, scheme_id)
    return scheme_id


def scheme_named(conn: sqlite3.Connection, project_id: str, name: str, description: str | None, now: str) -> str:
    """The id of the project's coding scheme called ``name`` (case ignored), added at the end of its list with
    ``description`` when it has none of that name (``CodingError`` when it has as many as it may). The project's first
    scheme is given to its runs without one. Call it inside an open transaction."""
    existing = conn.execute(
        f"SELECT id, name FROM coding_schemes WHERE project_id = ? {_SCHEME_ORDER}", (project_id,)
    ).fetchall()
    wanted = name.casefold()
    for row in existing:
        if row["name"].casefold() == wanted:
            return row["id"]
    if len(existing) >= MAX_SCHEMES_PER_PROJECT:
        raise CodingError(409, f"A project may have at most {MAX_SCHEMES_PER_PROJECT} coding schemes.")
    (position,) = conn.execute(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM coding_schemes WHERE project_id = ?", (project_id,)
    ).fetchone()
    scheme_id = uuid4().hex
    conn.execute(
        """
        INSERT INTO coding_schemes (id, project_id, name, description, position, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (scheme_id, project_id, name, description, position, now),
    )
    if not existing:
        _give_runs_scheme(conn, project_id, scheme_id)
    return scheme_id


def _scheme_in_project(conn: sqlite3.Connection, project_id: str, scheme_id: str | None) -> str | None:
    """``scheme_id`` once it is known to be in the project (404 otherwise), or with None the project's first scheme
    (None when it has none)."""
    if scheme_id is None:
        return first_scheme_id(conn, project_id)
    row = conn.execute(
        "SELECT id FROM coding_schemes WHERE id = ? AND project_id = ?", (scheme_id, project_id)
    ).fetchone()
    if row is None:
        raise CodingError(404, SCHEME_NOT_IN_PROJECT)
    return scheme_id


def _scheme_to_write(conn: sqlite3.Connection, project_id: str, scheme_id: str | None, now: str) -> str:
    """As ``_scheme_in_project``, but makes the project's first scheme when it has none."""
    if scheme_id is None:
        return ensure_scheme(conn, project_id, now)
    return _scheme_in_project(conn, project_id, scheme_id)


def _touch_scheme(conn: sqlite3.Connection, scheme_id: str, user_id: str | None, now: str) -> None:
    """Note who changed a coding scheme, and when; a change made by no one in particular leaves it as it is."""
    if user_id is not None:
        conn.execute(
            "UPDATE coding_schemes SET modified_at = ?, modified_by = ? WHERE id = ?", (now, user_id, scheme_id)
        )


def _empty_scheme() -> dict[str, Any]:
    return {"id": None, "name": None, "description": None, "dimensions": []}


def _read_scheme(conn: sqlite3.Connection, project_id: str, scheme_id: str | None = None) -> dict[str, Any]:
    """One coding scheme of a project (with None its first), with its dimensions and tags in order."""
    scheme_id = _scheme_in_project(conn, project_id, scheme_id)
    if scheme_id is None:
        return _empty_scheme()
    scheme = conn.execute("SELECT id, name, description FROM coding_schemes WHERE id = ?", (scheme_id,)).fetchone()
    result = {"id": scheme["id"], "name": scheme["name"], "description": scheme["description"], "dimensions": []}
    dim_rows = conn.execute(
        """
        SELECT id, name, short_name, description, multiple
        FROM tag_dimensions
        WHERE scheme_id = ?
        ORDER BY position ASC, created_at ASC, id ASC
        """,
        (scheme_id,),
    ).fetchall()
    if not dim_rows:
        return result
    # Step counts are of every step with the tag, in any run (also where it is hidden, on runs that use another scheme).
    tag_rows = conn.execute(
        """
        SELECT t.id, t.dimension_id, t.name, t.description, COUNT(st.step_id) AS step_count
        FROM tags t
        JOIN tag_dimensions d ON d.id = t.dimension_id
        LEFT JOIN step_tags st ON st.tag_id = t.id
        WHERE d.scheme_id = ?
        GROUP BY t.id
        ORDER BY d.position ASC, d.created_at ASC, t.position ASC, t.created_at ASC, t.id ASC
        """,
        (scheme_id,),
    ).fetchall()
    tags_by_dim: dict[str, list[dict[str, Any]]] = {}
    for row in tag_rows:
        tags_by_dim.setdefault(row["dimension_id"], []).append(
            {
                "id": row["id"],
                "name": row["name"],
                "description": row["description"],
                "step_count": row["step_count"],
            }
        )
    cols = column_names(dim_rows)
    result["dimensions"] = [
        {
            "id": dim["id"],
            "name": dim["name"],
            "short_name": dim["short_name"],
            "description": dim["description"],
            "multiple": bool(dim["multiple"]),
            "column": col,
            "tags": tags_by_dim.get(dim["id"], []),
        }
        for dim, col in zip(dim_rows, cols)
    ]
    return result


def get_scheme(project_id: str, *, scheme_id: str | None = None) -> dict[str, Any]:
    """A coding scheme of a project (with None its first), its dimensions ordered by position, with per-tag step
    counts across the project. A project without a scheme gives one with no id and no dimensions."""
    with connect() as conn:
        return _read_scheme(conn, project_id, scheme_id)


def get_schemes(project_id: str) -> list[dict[str, Any]]:
    """Every coding scheme of a project in list order, each as ``get_scheme`` gives it."""
    with connect() as conn:
        scheme_ids = [
            row[0]
            for row in conn.execute(
                f"SELECT id FROM coding_schemes WHERE project_id = ? {_SCHEME_ORDER}", (project_id,)
            ).fetchall()
        ]
        return [_read_scheme(conn, project_id, scheme_id) for scheme_id in scheme_ids]


def run_scheme_id(run_id: str) -> str | None:
    """The id of the coding scheme a run uses, or None (no scheme, or no such run)."""
    with connect() as conn:
        row = conn.execute("SELECT coding_scheme_id FROM detection_runs WHERE id = ?", (run_id,)).fetchone()
    return row[0] if row is not None else None


def get_scheme_for_run(run_id: str) -> dict[str, Any]:
    """The coding scheme a run uses, as ``get_scheme`` gives it; one with no id and no dimensions when it has none."""
    with connect() as conn:
        row = conn.execute(
            """
            SELECT dr.coding_scheme_id, r.project_id
            FROM detection_runs dr JOIN recordings r ON r.id = dr.recording_id
            WHERE dr.id = ?
            """,
            (run_id,),
        ).fetchone()
        if row is None or row["coding_scheme_id"] is None:
            return _empty_scheme()
        return _read_scheme(conn, row["project_id"], row["coding_scheme_id"])


# ── coding schemes ─────────────────────────────────────────────────────────────────────────────────────────────


_SCHEME_SUMMARY = """
    SELECT s.id, s.name, s.description, s.position,
           (SELECT COUNT(*) FROM tag_dimensions d WHERE d.scheme_id = s.id) AS dimension_count,
           (SELECT COUNT(*) FROM detection_runs r WHERE r.coding_scheme_id = s.id) AS run_count
    FROM coding_schemes s
"""


def _summary(row: sqlite3.Row, shape: dict[str, list[Any]]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "position": row["position"],
        "dimension_count": row["dimension_count"],
        "run_count": row["run_count"],
        "dimension_names": shape["dimension_names"],
        "tag_counts": shape["tag_counts"],
    }


def _shapes(conn: sqlite3.Connection, scheme_ids: Sequence[str]) -> dict[str, dict[str, list[Any]]]:
    """The names of each scheme's dimensions and how many tags each has, the dimensions in order: what a scheme's
    stripe is drawn from (a dimension's colour comes from its name, so schemes that share a dimension share it)."""
    shapes: dict[str, dict[str, list[Any]]] = {
        scheme_id: {"dimension_names": [], "tag_counts": []} for scheme_id in scheme_ids
    }
    if not scheme_ids:
        return shapes
    marks = ", ".join("?" for _ in scheme_ids)
    for row in conn.execute(
        f"""
        SELECT d.scheme_id, d.name, COUNT(t.id) AS tag_count
        FROM tag_dimensions d LEFT JOIN tags t ON t.dimension_id = d.id
        WHERE d.scheme_id IN ({marks})
        GROUP BY d.id
        ORDER BY d.scheme_id, d.position ASC, d.created_at ASC, d.id ASC
        """,
        tuple(scheme_ids),
    ).fetchall():
        shape = shapes[row["scheme_id"]]
        shape["dimension_names"].append(row["name"])
        shape["tag_counts"].append(row["tag_count"])
    return shapes


def _read_summary(conn: sqlite3.Connection, scheme_id: str) -> dict[str, Any]:
    row = conn.execute(f"{_SCHEME_SUMMARY} WHERE s.id = ?", (scheme_id,)).fetchone()
    return _summary(row, _shapes(conn, [scheme_id])[scheme_id])


def list_schemes(project_id: str) -> list[dict[str, Any]]:
    """The coding schemes of a project in order, each with how many dimensions it has, how many runs use it, and the
    names of its dimensions with how many tags each has."""
    with connect() as conn:
        rows = conn.execute(
            f"{_SCHEME_SUMMARY} WHERE s.project_id = ? ORDER BY s.position ASC, s.created_at ASC, s.id ASC",
            (project_id,),
        ).fetchall()
        shapes = _shapes(conn, [row["id"] for row in rows])
    return [_summary(row, shapes[row["id"]]) for row in rows]


def _check_scheme_name(existing: Sequence[sqlite3.Row], name: str, *, other_than: str | None = None) -> None:
    wanted = name.casefold()
    if any(row["id"] != other_than and row["name"].casefold() == wanted for row in existing):
        raise CodingError(409, f"A coding scheme named “{name}” already exists in this project.")


def _copy_dimensions(conn: sqlite3.Connection, project_id: str, source_id: str, target_id: str, now: str) -> None:
    """Copy the dimensions and tags of one coding scheme into another (empty) one, with new ids, in the same order.
    Tags on steps stay with the source."""
    dims = conn.execute(
        "SELECT id, name, short_name, description, multiple FROM tag_dimensions WHERE scheme_id = ? "
        "ORDER BY position ASC, created_at ASC, id ASC",
        (source_id,),
    ).fetchall()
    for dim_position, dim in enumerate(dims):
        dimension_id = uuid4().hex
        conn.execute(
            """
            INSERT INTO tag_dimensions
                (id, project_id, scheme_id, name, short_name, description, multiple, position, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                dimension_id,
                project_id,
                target_id,
                dim["name"],
                dim["short_name"],
                dim["description"],
                dim["multiple"],
                dim_position,
                now,
            ),
        )
        tags = conn.execute(
            "SELECT name, description FROM tags WHERE dimension_id = ? ORDER BY position ASC, created_at ASC, id ASC",
            (dim["id"],),
        ).fetchall()
        conn.executemany(
            """
            INSERT INTO tags (id, dimension_id, name, description, position, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            [
                (uuid4().hex, dimension_id, tag["name"], tag["description"], tag_position, now)
                for tag_position, tag in enumerate(tags)
            ],
        )


def create_scheme(
    project_id: str,
    *,
    name: str,
    description: str | None = None,
    copy_of: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    """Add a coding scheme at the end of the project's list, empty or as a copy of another (its dimensions and tags,
    not the tags on steps). The project's first scheme is given to its runs."""
    cleaned_name = clean_scheme_name(name)
    cleaned_desc = clean_description(description)
    now = utc_now()
    with _immediate() as conn:
        existing = conn.execute(
            f"SELECT id, name FROM coding_schemes WHERE project_id = ? {_SCHEME_ORDER}", (project_id,)
        ).fetchall()
        if copy_of is not None:
            _scheme_in_project(conn, project_id, copy_of)
        if len(existing) >= MAX_SCHEMES_PER_PROJECT:
            raise CodingError(409, f"A project may have at most {MAX_SCHEMES_PER_PROJECT} coding schemes.")
        _check_scheme_name(existing, cleaned_name)
        scheme_id = uuid4().hex
        conn.execute(
            """
            INSERT INTO coding_schemes (id, project_id, name, description, position, created_at, modified_at, modified_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                scheme_id,
                project_id,
                cleaned_name,
                cleaned_desc,
                len(existing),
                now,
                now if user_id is not None else None,
                user_id,
            ),
        )
        if copy_of is not None:
            _copy_dimensions(conn, project_id, copy_of, scheme_id, now)
        if not existing:
            _give_runs_scheme(conn, project_id, scheme_id)
        return _read_summary(conn, scheme_id)


def update_scheme(
    project_id: str,
    scheme_id: str,
    *,
    name: str | None = None,
    description: str | None = None,
    position: int | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    """Rename a coding scheme, change its description (an empty one clears it) or move it in the list; None leaves
    that as it is."""
    updates: dict[str, Any] = {}
    if name is not None:
        updates["name"] = clean_scheme_name(name)
    if description is not None:
        updates["description"] = clean_description(description)
    now = utc_now()
    with _immediate() as conn:
        _scheme_in_project(conn, project_id, scheme_id)
        existing = conn.execute(
            f"SELECT id, name FROM coding_schemes WHERE project_id = ? {_SCHEME_ORDER}", (project_id,)
        ).fetchall()
        if "name" in updates:
            _check_scheme_name(existing, updates["name"], other_than=scheme_id)
        if updates:
            assignments = ", ".join(f"{key} = :{key}" for key in updates)
            conn.execute(f"UPDATE coding_schemes SET {assignments} WHERE id = :id", {**updates, "id": scheme_id})
        if position is not None:
            reordered = _reorder([row["id"] for row in existing], scheme_id, int(position))
            conn.executemany(
                "UPDATE coding_schemes SET position = ? WHERE id = ?",
                [(index, item_id) for index, item_id in enumerate(reordered)],
            )
        if updates or position is not None:
            _touch_scheme(conn, scheme_id, user_id, now)
        return _read_summary(conn, scheme_id)


def delete_scheme(project_id: str, scheme_id: str) -> None:
    """Delete a coding scheme that no run uses, with its dimensions and tags, and every tag of it on a step (also
    those kept, hidden, on runs that switched to another scheme)."""
    with _immediate() as conn:
        _scheme_in_project(conn, project_id, scheme_id)
        runs = conn.execute(
            "SELECT COUNT(*) FROM detection_runs WHERE coding_scheme_id = ?", (scheme_id,)
        ).fetchone()[0]
        if runs:
            noun = "run uses" if runs == 1 else "runs use"
            raise CodingError(409, f"{runs} {noun} this coding scheme, so it was not deleted.")
        # Tags and the tags on steps go with their dimension, by cascade.
        conn.execute("DELETE FROM tag_dimensions WHERE scheme_id = ?", (scheme_id,))
        conn.execute("DELETE FROM coding_schemes WHERE id = ?", (scheme_id,))
        remaining = conn.execute(
            f"SELECT id FROM coding_schemes WHERE project_id = ? {_SCHEME_ORDER}", (project_id,)
        ).fetchall()
        conn.executemany(
            "UPDATE coding_schemes SET position = ? WHERE id = ?",
            [(index, row["id"]) for index, row in enumerate(remaining)],
        )


def _reorder(ordered_ids: list[str], target_id: str, position: int) -> list[str]:
    remaining = [item_id for item_id in ordered_ids if item_id != target_id]
    clamped = max(0, min(position, len(remaining)))
    remaining.insert(clamped, target_id)
    return remaining


def _reorder_from(
    current_ids: list[str],
    target_id: str,
    position: int,
    previous_order: Sequence[str],
) -> list[str]:
    """Place ``target_id`` at ``position`` in the order the browser showed, keeping concurrent additions and
    deletions in place. Refuses with 409 when the ids known to both are already in another relative order."""
    seen = list(dict.fromkeys(previous_order))
    current_set = set(current_ids)
    seen_set = set(seen)
    if [item_id for item_id in current_ids if item_id in seen_set] != [
        item_id for item_id in seen if item_id in current_set
    ]:
        raise CodingError(409, "The order was changed in another browser meanwhile, so it was left as it is.")
    desired = _reorder(seen, target_id, position)
    target_index = desired.index(target_id)
    before = next((item_id for item_id in reversed(desired[:target_index]) if item_id in current_set), None)
    remaining = [item_id for item_id in current_ids if item_id != target_id]
    insert_at = 0 if before is None else remaining.index(before) + 1
    remaining.insert(insert_at, target_id)
    return remaining


def _dimension_rows(conn: sqlite3.Connection, scheme_id: str | None) -> list[sqlite3.Row]:
    """The dimensions of a coding scheme in order (none for no scheme)."""
    if scheme_id is None:
        return []
    return conn.execute(
        "SELECT id, name, short_name, description, multiple FROM tag_dimensions WHERE scheme_id = ? "
        "ORDER BY position ASC, created_at ASC, id ASC",
        (scheme_id,),
    ).fetchall()


def _check_text_not_changed(
    kind: str,
    *,
    current_name: str,
    current_description: str | None,
    updates: Mapping[str, Any],
    previous_name: str | None,
    previous_description: str | None,
    current_short_name: str | None = None,
    previous_short_name: str | None = None,
) -> None:
    """Refuse overwriting text another browser changed meanwhile, unless both made the same edit."""
    if "name" in updates and previous_name is not None:
        seen_name = " ".join(previous_name.split())
        if updates["name"] != current_name and seen_name != current_name:
            raise CodingError(409, f"This {kind} was renamed to “{current_name}” in another browser meanwhile.")
    if "short_name" in updates and previous_short_name is not None:
        seen_short_name = " ".join(previous_short_name.split()) or None
        if updates["short_name"] != current_short_name and seen_short_name != current_short_name:
            raise CodingError(
                409,
                f"The shorthand of this {kind} was changed in another browser meanwhile, so yours was not saved.",
            )
    if "description" in updates and previous_description is not None:
        seen_description = previous_description.strip() or None
        if updates["description"] != current_description and seen_description != current_description:
            raise CodingError(
                409,
                f"The description of this {kind} was changed in another browser meanwhile, so yours was not saved.",
            )


def create_dimension(
    project_id: str,
    *,
    name: str,
    short_name: str | None = None,
    description: str | None = None,
    multiple: bool = True,
    tags: Sequence[str] = (),
    scheme_id: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    """Add a dimension at the end of a coding scheme (with None the project's first, made when there is none)."""
    cleaned_name = clean_dimension_name(name)
    cleaned_short_name = clean_short_name(short_name)
    cleaned_desc = clean_description(description)
    if len(tags) > MAX_TAGS_PER_DIMENSION:
        raise CodingError(422, f"A dimension may have at most {MAX_TAGS_PER_DIMENSION} tags.")
    cleaned_tags: list[str] = []
    seen_tags: set[str] = set()
    for raw_tag in tags:
        tag_name = clean_tag_name(raw_tag)
        key = tag_name.casefold()
        if key in seen_tags:
            raise CodingError(409, f"A tag named “{tag_name}” appears more than once in this dimension.")
        seen_tags.add(key)
        cleaned_tags.append(tag_name)

    now = utc_now()
    with _immediate() as conn:
        scheme_id = _scheme_to_write(conn, project_id, scheme_id, now)
        existing = _dimension_rows(conn, scheme_id)
        if len(existing) >= MAX_DIMENSIONS_PER_SCHEME:
            raise CodingError(422, f"A coding scheme may have at most {MAX_DIMENSIONS_PER_SCHEME} dimensions.")
        if any(row["name"].casefold() == cleaned_name.casefold() for row in existing):
            raise CodingError(409, f"A dimension named “{cleaned_name}” already exists in this coding scheme.")
        dimension_id = uuid4().hex
        conn.execute(
            """
            INSERT INTO tag_dimensions
                (id, project_id, scheme_id, name, short_name, description, multiple, position, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                dimension_id,
                project_id,
                scheme_id,
                cleaned_name,
                cleaned_short_name,
                cleaned_desc,
                int(bool(multiple)),
                len(existing),
                now,
            ),
        )
        if cleaned_tags:
            conn.executemany(
                """
                INSERT INTO tags (id, dimension_id, name, description, position, created_at)
                VALUES (?, ?, ?, NULL, ?, ?)
                """,
                [(uuid4().hex, dimension_id, tag_name, index, now) for index, tag_name in enumerate(cleaned_tags)],
            )
        _touch_scheme(conn, scheme_id, user_id, now)
        return _read_scheme(conn, project_id, scheme_id)


def update_dimension(
    project_id: str,
    dimension_id: str,
    *,
    fields: Mapping[str, Any],
    previous_name: str | None = None,
    previous_short_name: str | None = None,
    previous_description: str | None = None,
    previous_order: Sequence[str] | None = None,
    scheme_id: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    updates: dict[str, Any] = {}
    if "name" in fields:
        if fields["name"] is None:
            raise CodingError(422, "Dimension name cannot be empty.")
        updates["name"] = clean_dimension_name(fields["name"])
    if "short_name" in fields:
        updates["short_name"] = clean_short_name(fields["short_name"])
    if "description" in fields:
        updates["description"] = clean_description(fields["description"])
    if "multiple" in fields:
        if fields["multiple"] is None:
            raise CodingError(422, "Multiple must be true or false.")
        updates["multiple"] = bool(fields["multiple"])
    new_position: int | None = None
    if "position" in fields:
        if fields["position"] is None:
            raise CodingError(422, "Position must be an integer.")
        new_position = int(fields["position"])

    with _immediate() as conn:
        scheme_id = _scheme_in_project(conn, project_id, scheme_id)
        existing = _dimension_rows(conn, scheme_id)
        target = next((row for row in existing if row["id"] == dimension_id), None)
        if target is None:
            raise CodingError(404, "Dimension not found.")
        _check_text_not_changed(
            "dimension",
            current_name=target["name"],
            current_short_name=target["short_name"],
            current_description=target["description"],
            updates=updates,
            previous_name=previous_name,
            previous_short_name=previous_short_name,
            previous_description=previous_description,
        )
        if "name" in updates:
            wanted = updates["name"].casefold()
            if any(row["id"] != dimension_id and row["name"].casefold() == wanted for row in existing):
                raise CodingError(409, f"A dimension named “{updates['name']}” already exists in this coding scheme.")
        if "multiple" in updates and bool(target["multiple"]) and not updates["multiple"]:
            multi_steps = conn.execute(
                """
                SELECT COUNT(*) FROM (
                    SELECT st.step_id
                    FROM step_tags st
                    JOIN tags t ON t.id = st.tag_id
                    WHERE t.dimension_id = ?
                    GROUP BY st.step_id
                    HAVING COUNT(*) > 1
                )
                """,
                (dimension_id,),
            ).fetchone()[0]
            if multi_steps > 0:
                noun = "step carries" if multi_steps == 1 else "steps carry"
                raise CodingError(
                    409,
                    f"Cannot allow only one tag: {multi_steps} {noun} several tags in this dimension.",
                )
        reordered: list[str] | None = None
        if new_position is not None:
            current_ids = [row["id"] for row in existing]
            reordered = (
                _reorder_from(current_ids, dimension_id, new_position, previous_order)
                if previous_order is not None
                else _reorder(current_ids, dimension_id, new_position)
            )
        if updates:
            db_updates = {**updates}
            if "multiple" in db_updates:
                db_updates["multiple"] = int(db_updates["multiple"])
            assignments = ", ".join(f"{key} = :{key}" for key in db_updates)
            conn.execute(
                f"UPDATE tag_dimensions SET {assignments} WHERE id = :id",
                {**db_updates, "id": dimension_id},
            )
        if reordered is not None:
            conn.executemany(
                "UPDATE tag_dimensions SET position = ? WHERE id = ?",
                [(index, item_id) for index, item_id in enumerate(reordered)],
            )
        if updates or reordered is not None:
            _touch_scheme(conn, scheme_id, user_id, utc_now())
        return _read_scheme(conn, project_id, scheme_id)


def delete_dimension(
    project_id: str,
    dimension_id: str,
    *,
    seen_uses: int | None = None,
    seen_tags: int | None = None,
    scheme_id: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    with _immediate() as conn:
        scheme_id = _scheme_in_project(conn, project_id, scheme_id)
        existing = _dimension_rows(conn, scheme_id)
        target = next((row for row in existing if row["id"] == dimension_id), None)
        if target is None:
            raise CodingError(404, "Dimension not found.")
        if seen_tags is not None:
            current_tags = conn.execute("SELECT COUNT(*) FROM tags WHERE dimension_id = ?", (dimension_id,)).fetchone()[0]
            if current_tags > seen_tags:
                raise CodingError(
                    409,
                    f"“{target['name']}” was used or added to in another browser meanwhile, so it was not deleted.",
                )
        if seen_uses is not None:
            current_uses = conn.execute(
                "SELECT COUNT(*) FROM step_tags st JOIN tags t ON t.id = st.tag_id WHERE t.dimension_id = ?",
                (dimension_id,),
            ).fetchone()[0]
            if current_uses > seen_uses:
                raise CodingError(
                    409,
                    f"“{target['name']}” was used or added to in another browser meanwhile, so it was not deleted.",
                )
        conn.execute("DELETE FROM tag_dimensions WHERE id = ? AND scheme_id = ?", (dimension_id, scheme_id))
        remaining = [row["id"] for row in existing if row["id"] != dimension_id]
        if remaining:
            conn.executemany(
                "UPDATE tag_dimensions SET position = ? WHERE id = ?",
                [(index, item_id) for index, item_id in enumerate(remaining)],
            )
        _touch_scheme(conn, scheme_id, user_id, utc_now())
        return _read_scheme(conn, project_id, scheme_id)


def create_tag(
    project_id: str,
    dimension_id: str,
    *,
    name: str,
    description: str | None = None,
    scheme_id: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    cleaned_name = clean_tag_name(name)
    cleaned_desc = clean_description(description)
    now = utc_now()
    with _immediate() as conn:
        scheme_id = _scheme_in_project(conn, project_id, scheme_id)
        dim = conn.execute(
            "SELECT id FROM tag_dimensions WHERE id = ? AND scheme_id = ?",
            (dimension_id, scheme_id),
        ).fetchone()
        if dim is None:
            raise CodingError(404, "Dimension not found.")
        existing = conn.execute(
            "SELECT id, name FROM tags WHERE dimension_id = ? ORDER BY position ASC, created_at ASC, id ASC",
            (dimension_id,),
        ).fetchall()
        if len(existing) >= MAX_TAGS_PER_DIMENSION:
            raise CodingError(422, f"A dimension may have at most {MAX_TAGS_PER_DIMENSION} tags.")
        if any(row["name"].casefold() == cleaned_name.casefold() for row in existing):
            raise CodingError(409, f"A tag named “{cleaned_name}” already exists in this dimension.")
        conn.execute(
            """
            INSERT INTO tags (id, dimension_id, name, description, position, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (uuid4().hex, dimension_id, cleaned_name, cleaned_desc, len(existing), now),
        )
        _touch_scheme(conn, scheme_id, user_id, now)
        return _read_scheme(conn, project_id, scheme_id)


def update_tag(
    project_id: str,
    tag_id: str,
    *,
    fields: Mapping[str, Any],
    previous_name: str | None = None,
    previous_description: str | None = None,
    previous_order: Sequence[str] | None = None,
    scheme_id: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    updates: dict[str, Any] = {}
    if "name" in fields:
        if fields["name"] is None:
            raise CodingError(422, "Tag name cannot be empty.")
        updates["name"] = clean_tag_name(fields["name"])
    if "description" in fields:
        updates["description"] = clean_description(fields["description"])
    new_position: int | None = None
    if "position" in fields:
        if fields["position"] is None:
            raise CodingError(422, "Position must be an integer.")
        new_position = int(fields["position"])

    with _immediate() as conn:
        scheme_id = _scheme_in_project(conn, project_id, scheme_id)
        row = conn.execute(
            """
            SELECT t.id, t.dimension_id, t.name, t.description
            FROM tags t
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE t.id = ? AND d.scheme_id = ?
            """,
            (tag_id, scheme_id),
        ).fetchone()
        if row is None:
            raise CodingError(404, "Tag not found.")
        _check_text_not_changed(
            "tag",
            current_name=row["name"],
            current_description=row["description"],
            updates=updates,
            previous_name=previous_name,
            previous_description=previous_description,
        )
        dimension_id = row["dimension_id"]
        existing = conn.execute(
            "SELECT id, name FROM tags WHERE dimension_id = ? ORDER BY position ASC, created_at ASC, id ASC",
            (dimension_id,),
        ).fetchall()
        if "name" in updates:
            wanted = updates["name"].casefold()
            if any(item["id"] != tag_id and item["name"].casefold() == wanted for item in existing):
                raise CodingError(409, f"A tag named “{updates['name']}” already exists in this dimension.")
        reordered: list[str] | None = None
        if new_position is not None:
            current_ids = [item["id"] for item in existing]
            reordered = (
                _reorder_from(current_ids, tag_id, new_position, previous_order)
                if previous_order is not None
                else _reorder(current_ids, tag_id, new_position)
            )
        if updates:
            assignments = ", ".join(f"{key} = :{key}" for key in updates)
            conn.execute(f"UPDATE tags SET {assignments} WHERE id = :id", {**updates, "id": tag_id})
        if reordered is not None:
            conn.executemany(
                "UPDATE tags SET position = ? WHERE id = ?",
                [(index, item_id) for index, item_id in enumerate(reordered)],
            )
        if updates or reordered is not None:
            _touch_scheme(conn, scheme_id, user_id, utc_now())
        return _read_scheme(conn, project_id, scheme_id)


def delete_tag(
    project_id: str,
    tag_id: str,
    *,
    seen_uses: int | None = None,
    scheme_id: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    with _immediate() as conn:
        scheme_id = _scheme_in_project(conn, project_id, scheme_id)
        row = conn.execute(
            """
            SELECT t.id, t.dimension_id, t.name
            FROM tags t
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE t.id = ? AND d.scheme_id = ?
            """,
            (tag_id, scheme_id),
        ).fetchone()
        if row is None:
            raise CodingError(404, "Tag not found.")
        if seen_uses is not None:
            current_uses = conn.execute("SELECT COUNT(*) FROM step_tags WHERE tag_id = ?", (tag_id,)).fetchone()[0]
            if current_uses > seen_uses:
                noun = "step" if current_uses == 1 else "steps"
                raise CodingError(
                    409,
                    f"“{row['name']}” is on {current_uses} {noun} by now, so it was not deleted.",
                )
        dimension_id = row["dimension_id"]
        existing = [
            item["id"]
            for item in conn.execute(
                "SELECT id FROM tags WHERE dimension_id = ? ORDER BY position ASC, created_at ASC, id ASC",
                (dimension_id,),
            ).fetchall()
        ]
        conn.execute("DELETE FROM tags WHERE id = ?", (tag_id,))
        remaining = [item_id for item_id in existing if item_id != tag_id]
        if remaining:
            conn.executemany(
                "UPDATE tags SET position = ? WHERE id = ?",
                [(index, item_id) for index, item_id in enumerate(remaining)],
            )
        _touch_scheme(conn, scheme_id, user_id, utc_now())
        return _read_scheme(conn, project_id, scheme_id)


def _run_scheme(conn: sqlite3.Connection, project_id: str, run_id: str) -> str | None:
    """The coding scheme a run uses. A run without one in a project with one (made by a path that missed giving it
    one) is given the project's first, so that a run has a scheme exactly when its project has one."""
    row = conn.execute("SELECT coding_scheme_id FROM detection_runs WHERE id = ?", (run_id,)).fetchone()
    if row is None:
        return None
    if row[0] is not None:
        return row[0]
    scheme_id = first_scheme_id(conn, project_id)
    if scheme_id is not None:
        conn.execute("UPDATE detection_runs SET coding_scheme_id = ? WHERE id = ?", (scheme_id, run_id))
    return scheme_id


def apply_step_tags(
    project_id: str,
    run_id: str,
    *,
    candidate_ids: Sequence[str],
    add: Sequence[str],
    remove: Sequence[str],
    user_id: str,
) -> tuple[dict[str, list[str]], bool]:
    """Add and remove tags of the run's coding scheme on one or more steps of a run in one transaction.

    Returns ``(tags_by_step, any_added)`` where ``tags_by_step`` has every asked-about step id mapped to its
    resulting tag ids of the run's scheme in scheme order, and ``any_added`` says whether at least one tag was added.
    Tags the steps have in other schemes (hidden) are left as they are.
    """
    wanted = list(dict.fromkeys(candidate_ids))
    add_ids = list(dict.fromkeys(add))
    remove_ids = list(dict.fromkeys(remove))
    if not wanted:
        raise CodingError(422, "Choose at least one step.")
    if not add_ids and not remove_ids:
        raise CodingError(422, "Choose at least one tag to add or remove.")
    if set(add_ids) & set(remove_ids):
        raise CodingError(422, "A tag cannot be added and removed in the same request.")

    now = utc_now()
    with _immediate() as conn:
        run_step_ids = {
            row["id"] for row in conn.execute("SELECT id FROM candidate_frames WHERE run_id = ?", (run_id,)).fetchall()
        }
        if any(step_id not in run_step_ids for step_id in wanted):
            raise CodingError(422, "Some of these steps are not in this task (any more).")
        scheme_id = _run_scheme(conn, project_id, run_id)
        if scheme_id is None:
            raise CodingError(422, "This run has no coding scheme yet.")

        project_tags = {
            row["id"]: {"dimension_id": row["dimension_id"], "multiple": bool(row["multiple"])}
            for row in conn.execute(
                """
                SELECT t.id, t.dimension_id, d.multiple
                FROM tags t
                JOIN tag_dimensions d ON d.id = t.dimension_id
                WHERE d.scheme_id = ? AND d.project_id = ?
                """,
                (scheme_id, project_id),
            ).fetchall()
        }
        if any(tag_id not in project_tags for tag_id in (*add_ids, *remove_ids)):
            raise CodingError(422, "Some of these tags are not in this project's coding scheme (any more).")

        single_add_by_dim: dict[str, str] = {}
        for tag_id in add_ids:
            info = project_tags[tag_id]
            if not info["multiple"]:
                dim_id = info["dimension_id"]
                if dim_id in single_add_by_dim:
                    raise CodingError(422, "Choose only one tag in a dimension that allows one tag per step.")
                single_add_by_dim[dim_id] = tag_id

        existing_by_step: dict[str, dict[str, str]] = {}
        for row in conn.execute(
            """
            SELECT st.step_id, st.tag_id, t.dimension_id
            FROM step_tags st
            JOIN candidate_frames c ON c.id = st.step_id
            JOIN tags t ON t.id = st.tag_id
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE c.run_id = ? AND d.scheme_id = ?
            """,
            (run_id, scheme_id),
        ).fetchall():
            existing_by_step.setdefault(row["step_id"], {})[row["tag_id"]] = row["dimension_id"]

        remove_set = set(remove_ids)
        deletes: list[tuple[str, str]] = []
        inserts: list[tuple[str, str, str, str]] = []
        changed_steps: list[str] = []

        for step_id in wanted:
            current = existing_by_step.get(step_id, {})
            step_deletes = [
                tag_id
                for tag_id, dim_id in current.items()
                if tag_id in remove_set or (dim_id in single_add_by_dim and single_add_by_dim[dim_id] != tag_id)
            ]
            step_inserts = [tag_id for tag_id in add_ids if tag_id not in current]
            if step_deletes or step_inserts:
                deletes.extend((step_id, tag_id) for tag_id in step_deletes)
                inserts.extend((step_id, tag_id, user_id, now) for tag_id in step_inserts)
                changed_steps.append(step_id)

        if deletes:
            conn.executemany("DELETE FROM step_tags WHERE step_id = ? AND tag_id = ?", deletes)
        if inserts:
            conn.executemany(
                "INSERT INTO step_tags (step_id, tag_id, tagged_by, tagged_at) VALUES (?, ?, ?, ?)",
                inserts,
            )
        if changed_steps:
            conn.executemany(
                "UPDATE candidate_frames SET updated_at = ? WHERE id = ?",
                [(now, step_id) for step_id in changed_steps],
            )

        ordered_by_step: dict[str, list[str]] = {}
        for row in conn.execute(
            """
            SELECT st.step_id, st.tag_id
            FROM step_tags st
            JOIN candidate_frames c ON c.id = st.step_id
            JOIN tags t ON t.id = st.tag_id
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE c.run_id = ? AND d.scheme_id = ?
            ORDER BY d.position ASC, d.created_at ASC, t.position ASC, t.created_at ASC, t.id ASC
            """,
            (run_id, scheme_id),
        ).fetchall():
            ordered_by_step.setdefault(row["step_id"], []).append(row["tag_id"])

        return {step_id: ordered_by_step.get(step_id, []) for step_id in wanted}, bool(inserts)


def carry_over_tags(source_run_id: str, target_run_id: str, pairs: Mapping[str, str]) -> int:
    """Copy tags of the target run's coding scheme from paired steps of ``source_run_id`` into ``target_run_id`` per
    dimension, only where the target step has no tag in that dimension yet. Returns the number of target steps given
    tags."""
    if not pairs:
        return 0
    now = utc_now()
    with _immediate() as conn:
        target = conn.execute("SELECT coding_scheme_id FROM detection_runs WHERE id = ?", (target_run_id,)).fetchone()
        scheme_id = target[0] if target is not None else None
        if scheme_id is None:
            return 0
        source_by_step_dim: dict[str, dict[str, list[tuple[str, str | None, str]]]] = {}
        for row in conn.execute(
            """
            SELECT st.step_id, st.tag_id, t.dimension_id, st.tagged_by, st.tagged_at
            FROM step_tags st
            JOIN candidate_frames c ON c.id = st.step_id
            JOIN tags t ON t.id = st.tag_id
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE c.run_id = ? AND d.scheme_id = ?
            """,
            (source_run_id, scheme_id),
        ).fetchall():
            source_by_step_dim.setdefault(row["step_id"], {}).setdefault(row["dimension_id"], []).append(
                (row["tag_id"], row["tagged_by"], row["tagged_at"])
            )

        target_dims: dict[str, set[str]] = {}
        for row in conn.execute(
            """
            SELECT st.step_id, t.dimension_id
            FROM step_tags st
            JOIN candidate_frames c ON c.id = st.step_id
            JOIN tags t ON t.id = st.tag_id
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE c.run_id = ? AND d.scheme_id = ?
            """,
            (target_run_id, scheme_id),
        ).fetchall():
            target_dims.setdefault(row["step_id"], set()).add(row["dimension_id"])

        inserts: list[tuple[str, str, str | None, str]] = []
        updated_targets: list[str] = []
        for source_id, target_id in pairs.items():
            existing_dims = target_dims.get(target_id, set())
            added_for_step = False
            for dim_id, entries in source_by_step_dim.get(source_id, {}).items():
                if dim_id in existing_dims:
                    continue
                for tag_id, tagged_by, tagged_at in entries:
                    inserts.append((target_id, tag_id, tagged_by, tagged_at))
                added_for_step = True
            if added_for_step:
                updated_targets.append(target_id)

        if inserts:
            conn.executemany(
                "INSERT INTO step_tags (step_id, tag_id, tagged_by, tagged_at) VALUES (?, ?, ?, ?)",
                inserts,
            )
            conn.executemany(
                "UPDATE candidate_frames SET updated_at = ? WHERE id = ?",
                [(now, target_id) for target_id in updated_targets],
            )
        return len(updated_targets)


# ── the coding scheme of a run ─────────────────────────────────────────────────────────────────────────────────


def _run_in_project(conn: sqlite3.Connection, project_id: str, run_id: str) -> sqlite3.Row:
    run = conn.execute(
        """
        SELECT dr.coding_scheme_id
        FROM detection_runs dr JOIN recordings r ON r.id = dr.recording_id
        WHERE dr.id = ? AND r.project_id = ?
        """,
        (run_id, project_id),
    ).fetchone()
    if run is None:
        raise CodingError(404, "Run not found.")
    return run


def switch_run_scheme(
    project_id: str,
    run_id: str,
    scheme_id: str,
    *,
    bring_over: bool = False,
    user_id: str | None = None,
) -> dict[str, Any]:
    """Have a run use another coding scheme of its project. The tags its steps have in the old one stay, hidden, and
    show again when it switches back. With ``bring_over``, each tag a step has in the old scheme whose dimension and
    tag have the same names (any case) in the new one is given there too, unless the step has a tag in that dimension
    already and it takes one tag only. Returns the scheme now used and how many steps were given tags."""
    now = utc_now()
    with _immediate() as conn:
        _scheme_in_project(conn, project_id, scheme_id)
        old_scheme_id = _run_in_project(conn, project_id, run_id)["coding_scheme_id"]
        name = conn.execute("SELECT name FROM coding_schemes WHERE id = ?", (scheme_id,)).fetchone()["name"]
        result = {"coding_scheme_id": scheme_id, "coding_scheme_name": name, "brought_over": 0}
        if old_scheme_id == scheme_id:
            return result
        if user_id is not None:
            conn.execute(
                "UPDATE detection_runs SET coding_scheme_id = ?, modified_at = ?, modified_by = ? WHERE id = ?",
                (scheme_id, now, user_id, run_id),
            )
        else:
            conn.execute("UPDATE detection_runs SET coding_scheme_id = ? WHERE id = ?", (scheme_id, run_id))
        if bring_over and old_scheme_id is not None:
            result["brought_over"] = _bring_over(conn, run_id, old_scheme_id, scheme_id, now)
        return result


def preview_run_scheme(project_id: str, run_id: str, scheme_id: str) -> dict[str, Any]:
    """What ``switch_run_scheme(..., bring_over=True)`` would give, without writing anything: how many steps would be
    given tags, how many tags over those steps, and whether every dimension and tag of the run's current scheme that
    its steps use has a namesake (any case) in the new one. The scheme the run uses already gives zeros."""
    with connect() as conn:
        _scheme_in_project(conn, project_id, scheme_id)
        old_scheme_id = _run_in_project(conn, project_id, run_id)["coding_scheme_id"]
        if old_scheme_id is None or old_scheme_id == scheme_id:
            return {"steps": 0, "tags": 0, "same_names": True}
        inserts, given, same_names = _bring_over_plan(conn, run_id, old_scheme_id, scheme_id)
    return {"steps": len(given), "tags": len(inserts), "same_names": same_names}


def _bring_over_plan(
    conn: sqlite3.Connection, run_id: str, old_scheme_id: str, new_scheme_id: str
) -> tuple[list[tuple[str, str, str | None, str]], list[str], bool]:
    """The tags of the new scheme to give the steps of a run, named as tags they have in the old one (step, tag, who
    gave it, when); the steps given them, in order; and whether every dimension and tag the steps use in the old
    scheme has a namesake in the new one."""
    new_dims: dict[str, dict[str, Any]] = {}
    for row in conn.execute(
        """
        SELECT d.id AS dimension_id, d.name AS dimension_name, d.multiple, t.id AS tag_id, t.name AS tag_name
        FROM tag_dimensions d LEFT JOIN tags t ON t.dimension_id = d.id
        WHERE d.scheme_id = ?
        """,
        (new_scheme_id,),
    ).fetchall():
        dim = new_dims.setdefault(
            row["dimension_name"].casefold(),
            {"id": row["dimension_id"], "multiple": bool(row["multiple"]), "tags": {}},
        )
        if row["tag_id"] is not None:
            dim["tags"][row["tag_name"].casefold()] = row["tag_id"]

    # What the steps have in the new scheme already (from an earlier time the run used it): dimension -> tags.
    has: dict[str, dict[str, set[str]]] = {}
    if new_dims:
        for row in conn.execute(
            """
            SELECT st.step_id, st.tag_id, t.dimension_id
            FROM step_tags st
            JOIN candidate_frames c ON c.id = st.step_id
            JOIN tags t ON t.id = st.tag_id
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE c.run_id = ? AND d.scheme_id = ?
            """,
            (run_id, new_scheme_id),
        ).fetchall():
            has.setdefault(row["step_id"], {}).setdefault(row["dimension_id"], set()).add(row["tag_id"])

    inserts: list[tuple[str, str, str | None, str]] = []
    given: list[str] = []
    same_names = True
    for row in conn.execute(
        """
        SELECT st.step_id, st.tagged_by, st.tagged_at, d.name AS dimension_name, t.name AS tag_name
        FROM step_tags st
        JOIN candidate_frames c ON c.id = st.step_id
        JOIN tags t ON t.id = st.tag_id
        JOIN tag_dimensions d ON d.id = t.dimension_id
        WHERE c.run_id = ? AND d.scheme_id = ?
        ORDER BY c.timestamp_ms ASC, c.id ASC, d.position ASC, d.created_at ASC, t.position ASC, t.created_at ASC
        """,
        (run_id, old_scheme_id),
    ).fetchall():
        dim = new_dims.get(row["dimension_name"].casefold())
        tag_id = dim["tags"].get(row["tag_name"].casefold()) if dim is not None else None
        if dim is None or tag_id is None:
            same_names = False
            continue
        step_dims = has.setdefault(row["step_id"], {})
        in_dim = step_dims.setdefault(dim["id"], set())
        if tag_id in in_dim or (in_dim and not dim["multiple"]):
            continue
        in_dim.add(tag_id)
        inserts.append((row["step_id"], tag_id, row["tagged_by"], row["tagged_at"]))
        if not given or given[-1] != row["step_id"]:
            given.append(row["step_id"])
    return inserts, given, same_names


def _bring_over(conn: sqlite3.Connection, run_id: str, old_scheme_id: str, new_scheme_id: str, now: str) -> int:
    """Give the steps of a run the tags of the new scheme named as tags they have in the old one; returns how many
    steps were given tags. Who gave a tag, and when, go with it."""
    inserts, given, _same_names = _bring_over_plan(conn, run_id, old_scheme_id, new_scheme_id)
    if inserts:
        conn.executemany(
            "INSERT INTO step_tags (step_id, tag_id, tagged_by, tagged_at) VALUES (?, ?, ?, ?)", inserts
        )
        conn.executemany("UPDATE candidate_frames SET updated_at = ? WHERE id = ?", [(now, step) for step in given])
    return len(given)


def hidden_tags(run_id: str) -> list[dict[str, Any]]:
    """For each coding scheme other than the run's own with tags on its steps: how many steps have them."""
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT s.id AS scheme_id, s.name AS scheme_name, COUNT(DISTINCT st.step_id) AS step_count
            FROM step_tags st
            JOIN candidate_frames c ON c.id = st.step_id
            JOIN detection_runs dr ON dr.id = c.run_id
            JOIN tags t ON t.id = st.tag_id
            JOIN tag_dimensions d ON d.id = t.dimension_id
            JOIN coding_schemes s ON s.id = d.scheme_id
            WHERE c.run_id = ? AND (dr.coding_scheme_id IS NULL OR s.id != dr.coding_scheme_id)
            GROUP BY s.id
            ORDER BY s.position ASC, s.created_at ASC, s.id ASC
            """,
            (run_id,),
        ).fetchall()
    return [
        {"scheme_id": row["scheme_id"], "scheme_name": row["scheme_name"], "step_count": row["step_count"]}
        for row in rows
    ]


def clear_hidden_tags(run_id: str, *, scheme_id: str | None = None) -> int:
    """Take the tags of coding schemes other than the run's own (or of that one scheme only) off its steps; returns
    how many were taken off. The run's own scheme is never touched."""
    with _immediate() as conn:
        run = conn.execute("SELECT coding_scheme_id FROM detection_runs WHERE id = ?", (run_id,)).fetchone()
        if run is None:
            return 0
        own = run[0]
        if scheme_id is not None and scheme_id == own:
            return 0
        where = "d.scheme_id IS NOT ?" + (" AND d.scheme_id = ?" if scheme_id is not None else "")
        params: tuple[Any, ...] = (own,) if scheme_id is None else (own, scheme_id)
        cursor = conn.execute(
            f"""
            DELETE FROM step_tags
            WHERE step_id IN (SELECT id FROM candidate_frames WHERE run_id = ?)
              AND tag_id IN (SELECT t.id FROM tags t JOIN tag_dimensions d ON d.id = t.dimension_id WHERE {where})
            """,
            (run_id, *params),
        )
        return cursor.rowcount
