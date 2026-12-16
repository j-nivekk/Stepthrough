"""A project's coding scheme: ordered dimensions, ordered tags, and the tags applied to steps.

Each project has one coding scheme. Dimensions are ordered and either allow several tags on a step
(``multiple``) or one only. Names are normalised by collapsing and trimming whitespace, and compared
case-insensitively (``casefold``) within their scope. Every check and write runs in a single
``BEGIN IMMEDIATE`` transaction so concurrent requests cannot race past uniqueness or limit checks.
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

MAX_DIMENSION_NAME_LENGTH = 60
MAX_SHORT_NAME_LENGTH = 24
MAX_TAG_NAME_LENGTH = 80
MAX_DESCRIPTION_LENGTH = 500
MAX_DIMENSIONS_PER_PROJECT = 40
MAX_TAGS_PER_DIMENSION = 300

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
        raise CodingError(422, f"Short name may be at most {MAX_SHORT_NAME_LENGTH} characters.")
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


def _read_scheme(conn: sqlite3.Connection, project_id: str) -> dict[str, Any]:
    dim_rows = conn.execute(
        """
        SELECT id, name, short_name, description, multiple
        FROM tag_dimensions
        WHERE project_id = ?
        ORDER BY position ASC, created_at ASC, id ASC
        """,
        (project_id,),
    ).fetchall()
    if not dim_rows:
        return {"dimensions": []}
    tag_rows = conn.execute(
        """
        SELECT t.id, t.dimension_id, t.name, t.description, COUNT(st.step_id) AS step_count
        FROM tags t
        JOIN tag_dimensions d ON d.id = t.dimension_id
        LEFT JOIN step_tags st ON st.tag_id = t.id
        WHERE d.project_id = ?
        GROUP BY t.id
        ORDER BY d.position ASC, d.created_at ASC, t.position ASC, t.created_at ASC, t.id ASC
        """,
        (project_id,),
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
    return {
        "dimensions": [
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
    }


def get_scheme(project_id: str) -> dict[str, Any]:
    """The whole coding scheme of a project, ordered by position, with per-tag step counts across the project."""
    with connect() as conn:
        return _read_scheme(conn, project_id)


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
                f"The short name of this {kind} was changed in another browser meanwhile, so yours was not saved.",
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
) -> dict[str, Any]:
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
        existing = conn.execute(
            "SELECT id, name FROM tag_dimensions WHERE project_id = ? ORDER BY position ASC, created_at ASC, id ASC",
            (project_id,),
        ).fetchall()
        if len(existing) >= MAX_DIMENSIONS_PER_PROJECT:
            raise CodingError(422, f"A project may have at most {MAX_DIMENSIONS_PER_PROJECT} dimensions.")
        if any(row["name"].casefold() == cleaned_name.casefold() for row in existing):
            raise CodingError(409, f"A dimension named “{cleaned_name}” already exists in this project.")
        dimension_id = uuid4().hex
        conn.execute(
            """
            INSERT INTO tag_dimensions (id, project_id, name, short_name, description, multiple, position, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                dimension_id,
                project_id,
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
        return _read_scheme(conn, project_id)


def update_dimension(
    project_id: str,
    dimension_id: str,
    *,
    fields: Mapping[str, Any],
    previous_name: str | None = None,
    previous_short_name: str | None = None,
    previous_description: str | None = None,
    previous_order: Sequence[str] | None = None,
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
        existing = conn.execute(
            "SELECT id, name, short_name, description, multiple FROM tag_dimensions WHERE project_id = ? "
            "ORDER BY position ASC, created_at ASC, id ASC",
            (project_id,),
        ).fetchall()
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
                raise CodingError(409, f"A dimension named “{updates['name']}” already exists in this project.")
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
        return _read_scheme(conn, project_id)


def delete_dimension(
    project_id: str,
    dimension_id: str,
    *,
    seen_uses: int | None = None,
    seen_tags: int | None = None,
) -> dict[str, Any]:
    with _immediate() as conn:
        existing = conn.execute(
            "SELECT id, name FROM tag_dimensions WHERE project_id = ? ORDER BY position ASC, created_at ASC, id ASC",
            (project_id,),
        ).fetchall()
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
        conn.execute("DELETE FROM tag_dimensions WHERE id = ? AND project_id = ?", (dimension_id, project_id))
        remaining = [row["id"] for row in existing if row["id"] != dimension_id]
        if remaining:
            conn.executemany(
                "UPDATE tag_dimensions SET position = ? WHERE id = ?",
                [(index, item_id) for index, item_id in enumerate(remaining)],
            )
        return _read_scheme(conn, project_id)


def create_tag(
    project_id: str,
    dimension_id: str,
    *,
    name: str,
    description: str | None = None,
) -> dict[str, Any]:
    cleaned_name = clean_tag_name(name)
    cleaned_desc = clean_description(description)
    now = utc_now()
    with _immediate() as conn:
        dim = conn.execute(
            "SELECT id FROM tag_dimensions WHERE id = ? AND project_id = ?",
            (dimension_id, project_id),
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
        return _read_scheme(conn, project_id)


def update_tag(
    project_id: str,
    tag_id: str,
    *,
    fields: Mapping[str, Any],
    previous_name: str | None = None,
    previous_description: str | None = None,
    previous_order: Sequence[str] | None = None,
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
        row = conn.execute(
            """
            SELECT t.id, t.dimension_id, t.name, t.description
            FROM tags t
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE t.id = ? AND d.project_id = ?
            """,
            (tag_id, project_id),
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
        return _read_scheme(conn, project_id)


def delete_tag(project_id: str, tag_id: str, *, seen_uses: int | None = None) -> dict[str, Any]:
    with _immediate() as conn:
        row = conn.execute(
            """
            SELECT t.id, t.dimension_id, t.name
            FROM tags t
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE t.id = ? AND d.project_id = ?
            """,
            (tag_id, project_id),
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
        return _read_scheme(conn, project_id)


def apply_step_tags(
    project_id: str,
    run_id: str,
    *,
    candidate_ids: Sequence[str],
    add: Sequence[str],
    remove: Sequence[str],
    user_id: str,
) -> tuple[dict[str, list[str]], bool]:
    """Add and remove tags on one or more steps of a run in one transaction.

    Returns ``(tags_by_step, any_added)`` where ``tags_by_step`` has every asked-about step id mapped to its
    resulting tag ids in scheme order, and ``any_added`` says whether at least one tag was added.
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

        project_tags = {
            row["id"]: {"dimension_id": row["dimension_id"], "multiple": bool(row["multiple"])}
            for row in conn.execute(
                """
                SELECT t.id, t.dimension_id, d.multiple
                FROM tags t
                JOIN tag_dimensions d ON d.id = t.dimension_id
                WHERE d.project_id = ?
                """,
                (project_id,),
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
            WHERE c.run_id = ?
            """,
            (run_id,),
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
            WHERE c.run_id = ?
            ORDER BY d.position ASC, d.created_at ASC, t.position ASC, t.created_at ASC, t.id ASC
            """,
            (run_id,),
        ).fetchall():
            ordered_by_step.setdefault(row["step_id"], []).append(row["tag_id"])

        return {step_id: ordered_by_step.get(step_id, []) for step_id in wanted}, bool(inserts)


def carry_over_tags(source_run_id: str, target_run_id: str, pairs: Mapping[str, str]) -> int:
    """Copy tags from paired steps of ``source_run_id`` into ``target_run_id`` per dimension, only where the target
    step has no tag in that dimension yet. Returns the number of target steps given tags."""
    if not pairs:
        return 0
    now = utc_now()
    with _immediate() as conn:
        source_by_step_dim: dict[str, dict[str, list[tuple[str, str | None, str]]]] = {}
        for row in conn.execute(
            """
            SELECT st.step_id, st.tag_id, t.dimension_id, st.tagged_by, st.tagged_at
            FROM step_tags st
            JOIN candidate_frames c ON c.id = st.step_id
            JOIN tags t ON t.id = st.tag_id
            WHERE c.run_id = ?
            """,
            (source_run_id,),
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
            WHERE c.run_id = ?
            """,
            (target_run_id,),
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
