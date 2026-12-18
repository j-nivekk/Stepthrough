from __future__ import annotations

import json
import re
from collections.abc import Iterable, Sequence
from typing import Any
from uuid import uuid4

from .database import ADMIN_TAG, LOCAL_USER_ID, SHARED_TAG, VISITOR_TAG, acts_as_shared, connect
from .models import RunSettings
from .utils import slugify, utc_now

ACTIVE_RUN_STATUSES = {"queued", "running"}

PROJECT_SUMMARY_SELECT = """
SELECT
    p.id,
    p.name,
    p.slug,
    p.created_at,
    p.modified_at,
    p.modified_by,
    (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) AS member_count,
    (SELECT COALESCE(u.display_name, u.name) FROM users u WHERE u.id = p.modified_by) AS modified_by_name,
    (
        SELECT COUNT(*)
        FROM recordings r
        WHERE r.project_id = p.id
    ) AS recording_count,
    (
        SELECT COUNT(*)
        FROM detection_runs dr
        JOIN recordings r ON r.id = dr.recording_id
        WHERE r.project_id = p.id
    ) AS run_count,
    COALESCE(
        (
            SELECT MAX(activity_at)
            FROM (
                SELECT p.created_at AS activity_at
                UNION ALL
                SELECT r.created_at
                FROM recordings r
                WHERE r.project_id = p.id
                UNION ALL
                SELECT dr.updated_at
                FROM detection_runs dr
                JOIN recordings r ON r.id = dr.recording_id
                WHERE r.project_id = p.id
                UNION ALL
                SELECT c.updated_at
                FROM candidate_frames c
                JOIN detection_runs dr ON dr.id = c.run_id
                JOIN recordings r ON r.id = dr.recording_id
                WHERE r.project_id = p.id
                UNION ALL
                SELECT eb.created_at
                FROM export_bundles eb
                JOIN detection_runs dr ON dr.id = eb.run_id
                JOIN recordings r ON r.id = dr.recording_id
                WHERE r.project_id = p.id
            )
        ),
        p.created_at
    ) AS last_activity_at
FROM projects p
"""


def _row_to_dict(row: Any) -> dict[str, Any]:
    return dict(row) if row is not None else None


def _placeholders(values: Sequence[Any]) -> str:
    return ", ".join("?" for _ in values)


def create_project(name: str, owner_id: str = LOCAL_USER_ID) -> dict[str, Any]:
    project_id = uuid4().hex
    payload = {
        "id": project_id,
        "name": name.strip(),
        "slug": slugify(name),
        "created_at": utc_now(),
        "owner": owner_id,
    }
    with connect() as conn:
        conn.execute(
            "INSERT INTO projects (id, name, slug, created_at) VALUES (:id, :name, :slug, :created_at)",
            payload,
        )
        conn.execute(
            "INSERT INTO project_members (project_id, member, role, created_at) VALUES (:id, :owner, 'owner', :created_at)",
            payload,
        )
    return get_project(project_id)


def list_projects(members: Sequence[str] | None = None) -> list[dict[str, Any]]:
    """Projects any of ``members`` (user ids and ``tag:`` entries) belongs to; every project when ``None``."""
    where, params = "", ()
    if members is not None:
        if not members:
            return []
        where = f"WHERE p.id IN (SELECT project_id FROM project_members WHERE member IN ({_placeholders(members)}))"
        params = tuple(members)
    with connect() as conn:
        rows = conn.execute(
            f"""
            {PROJECT_SUMMARY_SELECT}
            {where}
            ORDER BY last_activity_at DESC, p.created_at DESC
            """,
            params,
        ).fetchall()
    return [dict(row) for row in rows]


def find_projects_by_folder(slug: str, id_prefix: str) -> list[dict[str, Any]]:
    """Projects whose folder under ``projects/`` is ``{slug}-{id_prefix}`` (see ``storage.project_dir``)."""
    with connect() as conn:
        rows = conn.execute(
            "SELECT id, name, slug FROM projects WHERE slug = ? AND substr(id, 1, ?) = ?",
            (slug, len(id_prefix), id_prefix),
        ).fetchall()
    return [dict(row) for row in rows]


def project_member_roles(project_id: str, members: Sequence[str]) -> set[str]:
    if not members:
        return set()
    with connect() as conn:
        rows = conn.execute(
            f"SELECT role FROM project_members WHERE project_id = ? AND member IN ({_placeholders(members)})",
            (project_id, *members),
        ).fetchall()
    return {row["role"] for row in rows}


def set_project_member(project_id: str, member: str, role: str = "owner") -> None:
    """Give ``member`` (a user id or ``tag:<name>``) a role on a project, replacing any role it had."""
    with connect() as conn:
        conn.execute(
            """
            INSERT INTO project_members (project_id, member, role, created_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (project_id, member) DO UPDATE SET role = excluded.role
            """,
            (project_id, member, role, utc_now()),
        )


def shared_accounts_for_project(project_id: str) -> list[str]:
    """The shared accounts that can open a project, as a member themselves or through a tag they carry: whose
    browsers to tell about a change in it."""
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT u.id, u.tags FROM users u
            WHERE u.is_disabled = 0 AND EXISTS (
                SELECT 1 FROM project_members m
                WHERE m.project_id = ? AND (m.member = u.id OR m.member IN (SELECT 'tag:' || value FROM json_each(u.tags)))
            )
            """,
            (project_id,),
        ).fetchall()
    accounts = []
    for row in rows:
        tags = json.loads(row["tags"] or "[]")
        if acts_as_shared(tags):
            accounts.append(row["id"])
    return accounts


def list_project_members(project_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT member, role, created_at FROM project_members WHERE project_id = ? ORDER BY created_at, member",
            (project_id,),
        ).fetchall()
    return [dict(row) for row in rows]


# Users. The password hash is only ever read by `get_password_hash`; every other query leaves it out.
USER_COLUMNS = (
    "u.id, u.name, u.display_name, u.tags, u.is_disabled, u.delete_after, u.notes, u.created_at, u.last_seen_at, "
    "u.password_hash IS NOT NULL AS has_password, u.password_source"
)


def create_user(
    name: str,
    *,
    display_name: str | None = None,
    tags: Iterable[str] = (),
    user_id: str | None = None,
    delete_after: str | None = None,
    notes: str | None = None,
    password_source: str = "local",
) -> dict[str, Any]:
    payload = {
        "id": user_id or uuid4().hex,
        "name": name.strip(),
        "display_name": display_name,
        "tags": json.dumps(sorted(set(tags))),
        "delete_after": delete_after,
        "notes": notes,
        "created_at": utc_now(),
        "password_source": password_source,
    }
    with connect() as conn:
        conn.execute(
            """
            INSERT INTO users (id, name, display_name, tags, delete_after, notes, created_at, password_source)
            VALUES (:id, :name, :display_name, :tags, :delete_after, :notes, :created_at, :password_source)
            """,
            payload,
        )
    return get_user(payload["id"])


def get_user(user_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(f"SELECT {USER_COLUMNS} FROM users u WHERE u.id = ?", (user_id,)).fetchone()
    return _row_to_dict(row)


def find_user_by_name(name: str) -> dict[str, Any] | None:
    """The user who logs in as ``name``, in any case."""
    with connect() as conn:
        row = conn.execute(
            f"SELECT {USER_COLUMNS} FROM users u WHERE u.name = ? COLLATE NOCASE", (name.strip(),)
        ).fetchone()
    return _row_to_dict(row)


def list_users() -> list[dict[str, Any]]:
    """Every user, with how many projects they own themselves and whether an unused link is waiting for them."""
    with connect() as conn:
        rows = conn.execute(
            f"""
            SELECT {USER_COLUMNS},
                (SELECT COUNT(*) FROM project_members m WHERE m.member = u.id AND m.role = 'owner') AS project_count,
                (SELECT l.purpose FROM user_links l WHERE l.user_id = u.id) AS open_link
            FROM users u
            ORDER BY u.name COLLATE NOCASE
            """
        ).fetchall()
    return [dict(row) for row in rows]


def update_user(user_id: str, **fields: Any) -> dict[str, Any] | None:
    """Change any of ``display_name``, ``tags`` (a list), ``is_disabled``, ``delete_after`` and ``notes``."""
    allowed = {"display_name", "tags", "is_disabled", "delete_after", "notes"}
    unknown = set(fields) - allowed
    if unknown:
        raise ValueError(f"Cannot update user fields: {', '.join(sorted(unknown))}")
    if "tags" in fields:
        fields["tags"] = json.dumps(sorted(set(fields["tags"])))
    if "is_disabled" in fields:
        fields["is_disabled"] = int(bool(fields["is_disabled"]))
    if fields:
        assignments = ", ".join(f"{key} = :{key}" for key in fields)
        with connect() as conn:
            conn.execute(f"UPDATE users SET {assignments} WHERE id = :id", {**fields, "id": user_id})
    return get_user(user_id)


def delete_user_record(user_id: str) -> None:
    """Remove a user, their sessions and link, and their project memberships (not the projects themselves)."""
    with connect() as conn:
        conn.execute("DELETE FROM project_members WHERE member = ?", (user_id,))
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))


def get_password_hash(user_id: str) -> str | None:
    with connect() as conn:
        row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user_id,)).fetchone()
    return row["password_hash"] if row else None


def any_password_set() -> bool:
    """Whether anyone can log in at all: some account has a password."""
    with connect() as conn:
        return conn.execute("SELECT 1 FROM users WHERE password_hash IS NOT NULL LIMIT 1").fetchone() is not None


def set_password_hash(user_id: str, password_hash: str) -> None:
    with connect() as conn:
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (password_hash, user_id))


def set_password_source(user_id: str, source: str) -> None:
    """Where the account's password lives from now on. Either way it has no password here afterwards: an external
    one never keeps one, and one made local again gets a link to choose its own."""
    with connect() as conn:
        conn.execute("UPDATE users SET password_source = ?, password_hash = NULL WHERE id = ?", (source, user_id))


def projects_owned_only_by(user_id: str) -> list[dict[str, Any]]:
    """Projects without another owner and the first eligible editor of each, if there is one."""
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT p.id, p.name, p.slug, (
                SELECT m.member FROM project_members m JOIN users u ON u.id = m.member
                WHERE m.project_id = p.id AND m.role = 'editor' AND u.is_disabled = 0
                    AND NOT EXISTS (SELECT 1 FROM json_each(u.tags) WHERE value IN (?, ?))
                ORDER BY m.created_at, m.member LIMIT 1
            ) AS successor
            FROM projects p
            JOIN project_members mine ON mine.project_id = p.id AND mine.member = ? AND mine.role = 'owner'
            WHERE NOT EXISTS (
                SELECT 1 FROM project_members other
                WHERE other.project_id = p.id AND other.role = 'owner' AND other.member != ?
            )
            ORDER BY p.created_at
            """,
            (SHARED_TAG, VISITOR_TAG, user_id, user_id),
        ).fetchall()
    return [dict(row) for row in rows]


def visitor_projects() -> list[dict[str, Any]]:
    """Projects only visitor accounts own (app/visitors.py): at least one owner, and every owner a visitor account
    (not an administrator, and not a tag). ``owners`` are their names, separated by commas."""
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT p.id, p.name, p.slug, p.created_at, p.keep_until,
                (SELECT group_concat(u.name, ', ') FROM project_members m JOIN users u ON u.id = m.member
                 WHERE m.project_id = p.id AND m.role = 'owner') AS owners
            FROM projects p
            WHERE EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.role = 'owner')
              AND NOT EXISTS (
                SELECT 1 FROM project_members m
                WHERE m.project_id = p.id AND m.role = 'owner' AND NOT EXISTS (
                    SELECT 1 FROM users u
                    WHERE u.id = m.member
                      AND ? IN (SELECT value FROM json_each(u.tags))
                      AND ? NOT IN (SELECT value FROM json_each(u.tags))
                )
              )
            ORDER BY p.created_at
            """,
            (VISITOR_TAG, ADMIN_TAG),
        ).fetchall()
    return [dict(row) for row in rows]


def set_project_keep_until(project_id: str, keep_until: str) -> None:
    with connect() as conn:
        conn.execute("UPDATE projects SET keep_until = ? WHERE id = ?", (keep_until, project_id))


def projects_owned_by(user_id: str) -> list[dict[str, Any]]:
    """Projects this user is an owner of, with others or not."""
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT p.id, p.name, p.slug FROM projects p
            JOIN project_members m ON m.project_id = p.id AND m.member = ? AND m.role = 'owner'
            """,
            (user_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def transfer_projects(from_member: str, to_member: str) -> int:
    """Hand every project ``from_member`` belongs to over to ``to_member``, keeping the higher role if both
    belong to it; ``from_member`` leaves them. Returns how many projects were handed over."""
    now = utc_now()
    with connect() as conn:
        moved = conn.execute("SELECT COUNT(*) FROM project_members WHERE member = ?", (from_member,)).fetchone()[0]
        conn.execute(
            """
            INSERT INTO project_members (project_id, member, role, created_at)
            SELECT project_id, ?, role, ? FROM project_members WHERE member = ?
            ON CONFLICT (project_id, member) DO UPDATE
            SET role = CASE
                WHEN 'owner' IN (excluded.role, project_members.role) THEN 'owner'
                WHEN 'editor' IN (excluded.role, project_members.role) THEN 'editor'
                ELSE 'viewer' END
            """,
            (to_member, now, from_member),
        )
        conn.execute("DELETE FROM project_members WHERE member = ?", (from_member,))
    return moved


def list_saved_run_settings(user_id: str) -> list[dict[str, Any]]:
    """The settings this user saved: their own defaults (``project_id`` None) first, then those for projects."""
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT project_id, settings, saved_at FROM saved_run_settings
            WHERE user_id = ?
            ORDER BY project_id IS NOT NULL, saved_at
            """,
            (user_id,),
        ).fetchall()
    return [{**dict(row), "settings": json.loads(row["settings"])} for row in rows]


def save_run_settings(user_id: str, project_id: str | None, settings: RunSettings) -> dict[str, Any]:
    """Keep ``settings`` as this user's defaults (``project_id`` None) or as theirs for one project, in place of
    what was saved there before."""
    saved = {"project_id": project_id, "settings": settings.model_dump(mode="json"), "saved_at": utc_now()}
    with connect() as conn:
        conn.execute(
            "DELETE FROM saved_run_settings WHERE user_id = ? AND IFNULL(project_id, '') = IFNULL(?, '')",
            (user_id, project_id),
        )
        conn.execute(
            "INSERT INTO saved_run_settings (user_id, project_id, settings, saved_at) VALUES (?, ?, ?, ?)",
            (user_id, project_id, json.dumps(saved["settings"]), saved["saved_at"]),
        )
    return saved


def forget_run_settings(user_id: str, project_id: str | None) -> bool:
    """Forget what this user saved as their defaults (``project_id`` None) or for one project. True when there
    was something to forget."""
    with connect() as conn:
        cursor = conn.execute(
            "DELETE FROM saved_run_settings WHERE user_id = ? AND IFNULL(project_id, '') = IFNULL(?, '')",
            (user_id, project_id),
        )
    return cursor.rowcount > 0


def users_due_for_deletion(today: str) -> list[dict[str, Any]]:
    """Users whose ``delete_after`` date (YYYY-MM-DD) is ``today`` or earlier."""
    with connect() as conn:
        rows = conn.execute(
            f"SELECT {USER_COLUMNS} FROM users u WHERE u.delete_after IS NOT NULL AND u.delete_after <= ?",
            (today,),
        ).fetchall()
    return [dict(row) for row in rows]


# Sessions and one-time links store only the SHA-256 of their token (see accounts.token_hash).


def create_session(token_hash: str, user_id: str, expires_at: str, external_fingerprint: str | None = None) -> None:
    now = utc_now()
    with connect() as conn:
        conn.execute(
            """
            INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at, external_fingerprint)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (token_hash, user_id, now, now, expires_at, external_fingerprint),
        )
        conn.execute("UPDATE users SET last_seen_at = ? WHERE id = ?", (now, user_id))


def get_session(token_hash: str) -> dict[str, Any] | None:
    """The session and its user's columns (``user_id``, ``name``, ``tags``, ``is_disabled``, ...)."""
    with connect() as conn:
        row = conn.execute(
            f"""
            SELECT s.token_hash, s.user_id, s.last_seen_at AS session_seen_at, s.expires_at, {USER_COLUMNS}
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ?
            """,
            (token_hash,),
        ).fetchone()
    return _row_to_dict(row)


def touch_session(token_hash: str, user_id: str, now: str) -> None:
    with connect() as conn:
        conn.execute("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?", (now, token_hash))
        conn.execute("UPDATE users SET last_seen_at = ? WHERE id = ?", (now, user_id))


def external_sessions() -> list[dict[str, Any]]:
    """The sessions of external accounts, with the account's name and the fingerprint each began with."""
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT s.token_hash, s.external_fingerprint, u.id AS user_id, u.name
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE u.password_source = 'external'
            """
        ).fetchall()
    return [dict(row) for row in rows]


def delete_session(token_hash: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))


def delete_user_sessions(user_id: str, keep_token_hash: str | None = None) -> None:
    """Log a user out everywhere, except (optionally) in the browser with ``keep_token_hash``."""
    with connect() as conn:
        conn.execute(
            "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?", (user_id, keep_token_hash or "")
        )


def replace_user_link(token_hash: str, user_id: str, purpose: str, expires_at: str) -> None:
    """Make this the user's only link; an earlier one stops working."""
    with connect() as conn:
        conn.execute("DELETE FROM user_links WHERE user_id = ?", (user_id,))
        conn.execute(
            "INSERT INTO user_links (token_hash, user_id, purpose, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
            (token_hash, user_id, purpose, utc_now(), expires_at),
        )


def get_user_link(token_hash: str) -> dict[str, Any] | None:
    """The link and its user's columns (``user_id``, ``purpose``, ``expires_at``, ``name``, ...)."""
    with connect() as conn:
        row = conn.execute(
            f"""
            SELECT l.token_hash, l.user_id, l.purpose, l.expires_at, {USER_COLUMNS}
            FROM user_links l JOIN users u ON u.id = l.user_id
            WHERE l.token_hash = ?
            """,
            (token_hash,),
        ).fetchone()
    return _row_to_dict(row)


def delete_user_links(user_id: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM user_links WHERE user_id = ?", (user_id,))


def delete_expired_sessions_and_links(now: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
        conn.execute("DELETE FROM user_links WHERE expires_at <= ?", (now,))
        conn.execute("DELETE FROM project_invites WHERE expires_at <= ?", (now,))


def get_project(project_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(
            f"""
            {PROJECT_SUMMARY_SELECT}
            WHERE p.id = ?
            """,
            (project_id,),
        ).fetchone()
    return _row_to_dict(row)


def _rename(table: str, column: str, row_id: str, name: str | None, previous: str | None) -> bool:
    """Save a name; with ``previous`` only if that is still the name, checked and saved in one go, so that of two
    people who rename something at the same moment one is told. Whether it was saved."""
    with connect() as conn:
        return conn.execute(
            f"UPDATE {table} SET {column} = :name WHERE id = :id AND (:previous IS NULL OR COALESCE({column}, '') = :previous)",
            {"id": row_id, "name": name, "previous": previous},
        ).rowcount > 0


def update_project_name(project_id: str, name: str, previous: str | None = None) -> bool:
    return _rename("projects", "name", project_id, name.strip(), previous)


def delete_project_record(project_id: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))


def project_has_active_runs(project_id: str) -> bool:
    with connect() as conn:
        row = conn.execute(
            """
            SELECT COUNT(1)
            FROM detection_runs dr
            JOIN recordings r ON r.id = dr.recording_id
            WHERE r.project_id = ? AND dr.status IN ('queued', 'running')
            """,
            (project_id,),
        ).fetchone()
    return bool(row[0])


def create_recording(
    *,
    recording_id: str | None = None,
    project_id: str,
    filename: str,
    slug: str,
    source_path: str,
    duration_ms: int,
    width: int,
    height: int,
    fps: float,
) -> dict[str, Any]:
    recording_id = recording_id or uuid4().hex
    payload = {
        "id": recording_id,
        "project_id": project_id,
        "filename": filename,
        "slug": slug,
        "source_path": source_path,
        "duration_ms": duration_ms,
        "width": width,
        "height": height,
        "fps": fps,
        "created_at": utc_now(),
    }
    with connect() as conn:
        conn.execute(
            """
            INSERT INTO recordings (
                id, project_id, filename, slug, source_path, duration_ms, width, height, fps, created_at
            ) VALUES (
                :id, :project_id, :filename, :slug, :source_path, :duration_ms, :width, :height, :fps, :created_at
            )
            """,
            payload,
        )
    return get_recording(recording_id)


def get_recording(recording_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(
            "SELECT * FROM recordings WHERE id = ?",
            (recording_id,),
        ).fetchone()
    return _row_to_dict(row)


def list_recordings(project_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM recordings WHERE project_id = ? ORDER BY created_at DESC",
            (project_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def update_recording_filename(recording_id: str, filename: str, previous: str | None = None) -> bool:
    return _rename("recordings", "filename", recording_id, filename.strip(), previous)


def update_recording_media(
    recording_id: str,
    *,
    working_path: str,
    duration_ms: int,
    width: int,
    height: int,
    fps: float,
) -> dict[str, Any] | None:
    payload = {
        "id": recording_id,
        "working_path": working_path,
        "duration_ms": duration_ms,
        "width": width,
        "height": height,
        "fps": fps,
    }
    with connect() as conn:
        conn.execute(
            """
            UPDATE recordings
            SET working_path = :working_path, duration_ms = :duration_ms, width = :width, height = :height, fps = :fps
            WHERE id = :id
            """,
            payload,
        )
    return get_recording(recording_id)


def delete_recording_record(recording_id: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM recordings WHERE id = ?", (recording_id,))


def recording_has_active_runs(recording_id: str) -> bool:
    with connect() as conn:
        row = conn.execute(
            "SELECT COUNT(1) FROM detection_runs WHERE recording_id = ? AND status IN ('queued', 'running')",
            (recording_id,),
        ).fetchone()
    return bool(row[0])


# A run with how many steps are accepted or rejected, how far the reading of their text is (text_earlier: read by a
# version before 1.5.0), and who last changed it. Runs from before changes were recorded give the last change to one of
# their steps instead, or when they were made, and no one.
RUN_SUMMARY_SELECT = """
SELECT
    dr.*,
    COALESCE(SUM(CASE WHEN c.status = 'accepted' THEN 1 ELSE 0 END), 0) AS accepted_count,
    COALESCE(SUM(CASE WHEN c.status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected_count,
    COALESCE(SUM(CASE WHEN c.text_state = 'waiting' THEN 1 ELSE 0 END), 0) AS text_waiting,
    COALESCE(SUM(CASE WHEN c.text_state = 'read' THEN 1 ELSE 0 END), 0) AS text_read,
    COALESCE(SUM(CASE WHEN c.text_state = 'failed' THEN 1 ELSE 0 END), 0) AS text_failed,
    COALESCE(SUM(CASE WHEN c.text_state IS NULL AND c.ocr_text IS NOT NULL THEN 1 ELSE 0 END), 0) AS text_earlier,
    COALESCE(dr.modified_at, MAX(c.updated_at), dr.created_at) AS last_modified_at,
    COALESCE(u.display_name, u.name) AS modified_by_name,
    cs.name AS coding_scheme_name
FROM detection_runs dr
LEFT JOIN candidate_frames c ON c.run_id = dr.id
LEFT JOIN users u ON u.id = dr.modified_by
LEFT JOIN coding_schemes cs ON cs.id = dr.coding_scheme_id
"""

# The coding scheme a new run of :recording_id gets: :coding_scheme_id when it is one of the project's, otherwise the
# project's first scheme, and none when the project has none. (With :coding_scheme_id NULL, ``cs.id = NULL`` is NULL
# on every row, so the order is the schemes' own.)
_NEW_RUN_SCHEME_SQL = """
(
    SELECT cs.id
    FROM coding_schemes cs
    JOIN recordings r ON r.project_id = cs.project_id
    WHERE r.id = :recording_id
    ORDER BY cs.id = :coding_scheme_id DESC, cs.position ASC, cs.created_at ASC, cs.id ASC
    LIMIT 1
)
"""


def create_run(recording_id: str, settings: RunSettings, *, coding_scheme_id: str | None = None) -> dict[str, Any]:
    """A queued run of the recording. It uses ``coding_scheme_id``, or with ``None`` the project's first coding
    scheme (none when the project has none)."""
    run_id = uuid4().hex
    now = utc_now()
    payload = {
        "id": run_id,
        "recording_id": recording_id,
        "coding_scheme_id": coding_scheme_id,
        "status": "queued",
        "phase": "queued",
        "analysis_engine": settings.analysis_engine,
        "analysis_preset": settings.analysis_preset,
        "analysis_advanced": settings.advanced.model_dump_json() if settings.advanced is not None else None,
        "analysis_stable": settings.stable.model_dump_json() if settings.stable is not None else None,
        "analysis_config": None,
        "detector_mode": settings.detector_mode,
        "tolerance": settings.tolerance,
        "min_scene_gap_ms": settings.min_scene_gap_ms,
        "sample_fps": settings.sample_fps,
        "allow_high_fps_sampling": settings.allow_high_fps_sampling,
        "extract_offset_ms": settings.extract_offset_ms,
        "progress": 0.0,
        "message": "Queued",
        "candidate_count": 0,
        "created_at": now,
        "updated_at": now,
    }
    with connect() as conn:
        conn.execute(
            f"""
            INSERT INTO detection_runs (
                id, recording_id, status, phase, analysis_engine, analysis_preset, analysis_advanced, analysis_stable,
                analysis_config,
                detector_mode, tolerance, min_scene_gap_ms, sample_fps, allow_high_fps_sampling,
                extract_offset_ms, progress, message, candidate_count, created_at, updated_at, run_number,
                coding_scheme_id
            ) VALUES (
                :id, :recording_id, :status, :phase, :analysis_engine, :analysis_preset, :analysis_advanced, :analysis_stable,
                :analysis_config,
                :detector_mode, :tolerance, :min_scene_gap_ms, :sample_fps, :allow_high_fps_sampling,
                :extract_offset_ms, :progress, :message, :candidate_count, :created_at, :updated_at,
                -- the next number for this recording, never one a deleted run had
                (SELECT COALESCE(MAX(run_number), 0) + 1 FROM detection_runs WHERE recording_id = :recording_id),
                {_NEW_RUN_SCHEME_SQL}
            )
            """,
            payload,
        )
    return get_run(run_id)


def list_runs(recording_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            f"""
            {RUN_SUMMARY_SELECT}
            WHERE dr.recording_id = ?
            GROUP BY dr.id
            ORDER BY dr.created_at DESC
            """,
            (recording_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def get_run(run_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(
            f"""
            {RUN_SUMMARY_SELECT}
            WHERE dr.id = ?
            GROUP BY dr.id
            """,
            (run_id,),
        ).fetchone()
    return _row_to_dict(row)


def mark_figure_downloaded(run_id: str) -> None:
    """The first time a pathway figure of the run is downloaded (app/progress.py); the run itself is unchanged."""
    with connect() as conn:
        conn.execute(
            "UPDATE detection_runs SET figure_downloaded_at = ? WHERE id = ? AND figure_downloaded_at IS NULL",
            (utc_now(), run_id),
        )


def update_run(run_id: str, **fields: Any) -> dict[str, Any] | None:
    if not fields:
        return get_run(run_id)
    fields["updated_at"] = utc_now()
    assignments = ", ".join(f"{key} = :{key}" for key in fields)
    fields["id"] = run_id
    with connect() as conn:
        conn.execute(f"UPDATE detection_runs SET {assignments} WHERE id = :id", fields)
    return get_run(run_id)


def list_run_phases(run_id: str) -> list[tuple[int, str]]:
    """Where the phases of a run start, in order (see services/pathway.py)."""
    with connect() as conn:
        rows = conn.execute("SELECT start_ms, name FROM run_phases WHERE run_id = ? ORDER BY start_ms", (run_id,)).fetchall()
    return [(row["start_ms"], row["name"]) for row in rows]


def replace_run_phases(run_id: str, boundaries: Sequence[tuple[int, str]]) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM run_phases WHERE run_id = ?", (run_id,))
        conn.executemany(
            "INSERT INTO run_phases (run_id, start_ms, name) VALUES (?, ?, ?)",
            [(run_id, start, name) for start, name in boundaries],
        )


MAX_RUN_NAME_LENGTH = 120
_COPY_SUFFIX_RE = re.compile(r"\s+copy(?:\s+\d+)?$", re.IGNORECASE)


def duplicate_run_name(
    source_name: str | None,
    source_run_number: int | None,
    existing_names: Iterable[str | None],
) -> str:
    """Default name for a copy of a run: ``<title> copy``, then ``<title> copy 2``, ``3``, ...

    Applies to both named runs (``baseline`` -> ``baseline copy``) and unnamed runs (``run #2`` -> ``run #2 copy``).
    A trailing ``copy`` / ``copy N`` suffix on the source name is stripped so duplicating a copy yields
    ``baseline copy 2`` instead of ``baseline copy copy``.
    """
    raw = (source_name or "").strip()
    title = raw or f"run #{source_run_number or 1}"
    stripped = _COPY_SUFFIX_RE.sub("", title).strip()
    base = stripped or title
    taken = {name.strip().casefold() for name in existing_names if name and name.strip()}
    suffix = " copy"
    number = 2
    while True:
        trimmed = base[: MAX_RUN_NAME_LENGTH - len(suffix)].rstrip() or base[: MAX_RUN_NAME_LENGTH - len(suffix)]
        candidate = f"{trimmed}{suffix}"
        if candidate.casefold() not in taken:
            return candidate
        suffix = f" copy {number}"
        number += 1


def duplicate_run_record(
    *,
    source_run: dict[str, Any],
    new_run_id: str,
    candidates: list[dict[str, Any]],
    phases: Sequence[tuple[int, str]],
    message: str,
    step_id_map: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Insert a duplicated completed run with its copied steps, tags and phases in one transaction. The copy is
    made now, but keeps when its analysis started and finished, so it says how long that took. Every column of a
    step is copied, also one added later. The copy uses the source's coding scheme, and its steps keep every tag,
    also those of other schemes, which stay hidden as they were."""
    recording_id = source_run["recording_id"]
    now = utc_now()
    with connect() as conn:
        existing_names = [
            row["name"]
            for row in conn.execute(
                "SELECT name FROM detection_runs WHERE recording_id = ?",
                (recording_id,),
            ).fetchall()
        ]
        new_name = duplicate_run_name(source_run.get("name"), source_run.get("run_number"), existing_names)
        payload = {
            "id": new_run_id,
            "recording_id": recording_id,
            "status": "completed",
            "phase": "completed",
            "analysis_engine": source_run["analysis_engine"],
            "analysis_preset": source_run["analysis_preset"],
            "analysis_advanced": source_run.get("analysis_advanced"),
            "analysis_stable": source_run.get("analysis_stable"),
            "analysis_config": source_run.get("analysis_config"),
            "detector_mode": source_run["detector_mode"],
            "tolerance": source_run["tolerance"],
            "min_scene_gap_ms": source_run["min_scene_gap_ms"],
            "sample_fps": source_run.get("sample_fps"),
            "allow_high_fps_sampling": source_run.get("allow_high_fps_sampling", 0),
            "extract_offset_ms": source_run["extract_offset_ms"],
            "progress": 1.0,
            "message": message,
            "candidate_count": len(candidates),
            "created_at": now,
            "started_at": source_run.get("started_at") or now,
            "completed_at": source_run.get("completed_at") or now,
            "updated_at": now,
            "name": new_name,
            "coding_scheme_id": source_run.get("coding_scheme_id"),
        }
        conn.execute(
            f"""
            INSERT INTO detection_runs (
                id, recording_id, status, phase, analysis_engine, analysis_preset, analysis_advanced, analysis_stable,
                analysis_config,
                detector_mode, tolerance, min_scene_gap_ms, sample_fps, allow_high_fps_sampling,
                extract_offset_ms, progress, message, candidate_count, created_at, started_at, completed_at,
                updated_at, run_number, name, coding_scheme_id
            ) VALUES (
                :id, :recording_id, :status, :phase, :analysis_engine, :analysis_preset, :analysis_advanced, :analysis_stable,
                :analysis_config,
                :detector_mode, :tolerance, :min_scene_gap_ms, :sample_fps, :allow_high_fps_sampling,
                :extract_offset_ms, :progress, :message, :candidate_count, :created_at, :started_at, :completed_at,
                :updated_at,
                (SELECT COALESCE(MAX(run_number), 0) + 1 FROM detection_runs WHERE recording_id = :recording_id),
                :name,
                {_NEW_RUN_SCHEME_SQL}
            )
            """,
            payload,
        )
        if candidates:
            rows = [
                {
                    **candidate,
                    "run_id": new_run_id,
                    "recording_id": recording_id,
                    "candidate_origin": candidate.get("candidate_origin", "detected"),
                    "screen_link": candidate.get("screen_link"),
                    "screen_kind": candidate.get("screen_kind"),
                    "pathway_row": candidate.get("pathway_row"),
                    "returns_to": candidate.get("returns_to"),
                    "same_screen_as": candidate.get("same_screen_as"),
                    "same_screen_reason": candidate.get("same_screen_reason"),
                    "score_breakdown": (
                        candidate.get("score_breakdown")
                        if isinstance(candidate.get("score_breakdown"), str)
                        else json.dumps(candidate.get("score_breakdown"))
                        if candidate.get("score_breakdown") is not None
                        else None
                    ),
                    "created_at": now,
                    "updated_at": now,
                }
                for candidate in candidates
            ]
            # the table's own columns, so a column added to it later is copied too
            columns = {row[1] for row in conn.execute("PRAGMA table_info(candidate_frames)").fetchall()}
            keys = [key for key in rows[0] if key in columns]
            conn.executemany(
                f"INSERT INTO candidate_frames ({', '.join(keys)}) VALUES ({', '.join(f':{key}' for key in keys)})",
                rows,
            )
            if step_id_map:
                source_tags = conn.execute(
                    """
                    SELECT st.step_id, st.tag_id, st.tagged_by, st.tagged_at
                    FROM step_tags st
                    JOIN candidate_frames c ON c.id = st.step_id
                    WHERE c.run_id = ?
                    """,
                    (source_run["id"],),
                ).fetchall()
                copied_tags = [
                    (step_id_map[row["step_id"]], row["tag_id"], row["tagged_by"], row["tagged_at"])
                    for row in source_tags
                    if row["step_id"] in step_id_map
                ]
                if copied_tags:
                    conn.executemany(
                        "INSERT INTO step_tags (step_id, tag_id, tagged_by, tagged_at) VALUES (?, ?, ?, ?)",
                        copied_tags,
                    )
        if phases:
            conn.executemany(
                "INSERT INTO run_phases (run_id, start_ms, name) VALUES (?, ?, ?)",
                [(new_run_id, start, name) for start, name in phases],
            )
    return get_run(new_run_id)


def set_run_coding_scheme(run_id: str, scheme_id: str | None) -> None:
    """Put a run on another coding scheme as it is; its step tags stay (see coding.switch_run_scheme)."""
    with connect() as conn:
        conn.execute(
            "UPDATE detection_runs SET coding_scheme_id = ?, updated_at = ? WHERE id = ?",
            (scheme_id, utc_now(), run_id),
        )


def rename_run(run_id: str, name: str | None, previous: str | None = None) -> bool:
    """Give a run a name, or with ``None`` take it away; its number stays as it is. An unnamed run's ``previous``
    is an empty text."""
    return _rename("detection_runs", "name", run_id, name, previous)


def record_change(user_id: str, project_id: str | None = None, run_id: str | None = None) -> None:
    """Who last changed a project or a run of it, and when: a change someone made, not the analysis at work."""
    now = utc_now()
    with connect() as conn:
        if run_id:
            conn.execute("UPDATE detection_runs SET modified_at = ?, modified_by = ? WHERE id = ?", (now, user_id, run_id))
        if project_id:
            conn.execute("UPDATE projects SET modified_at = ?, modified_by = ? WHERE id = ?", (now, user_id, project_id))


def delete_run_record(run_id: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM detection_runs WHERE id = ?", (run_id,))


def replace_candidates(run_id: str, recording_id: str, candidates: list[dict[str, Any]]) -> None:
    """Replace the steps and update the run's summary together, retaining shared download snapshots.

    Deleting the run's steps cascades to ``step_tags``, so tags of steps that remain (for instance when a
    manual step is added and the run is resequenced) are read before the delete and put back in the same
    transaction with their original ``tagged_by`` and ``tagged_at``.
    """
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        preserved_tags = conn.execute(
            """
            SELECT st.step_id, st.tag_id, st.tagged_by, st.tagged_at
            FROM step_tags st
            JOIN candidate_frames c ON c.id = st.step_id
            WHERE c.run_id = ?
            """,
            (run_id,),
        ).fetchall()
        conn.execute("DELETE FROM candidate_frames WHERE run_id = ?", (run_id,))
        if candidates:
            conn.executemany(
                """
                INSERT INTO candidate_frames (
                    id, run_id, recording_id, detector_index, candidate_origin, timestamp_ms, timestamp_tc, image_path,
                    scene_score, status, title, notes, image_hash, perceptual_hash, histogram_signature, ocr_text,
                    revisit_group_id, similar_to_candidate_id, similarity_distance, score_breakdown, screen_link, screen_kind,
                    pathway_row, returns_to, same_screen_as, same_screen_reason, created_at, updated_at, text_state, text_reading
                ) VALUES (
                    :id, :run_id, :recording_id, :detector_index, :candidate_origin, :timestamp_ms, :timestamp_tc, :image_path,
                    :scene_score, :status, :title, :notes, :image_hash, :perceptual_hash, :histogram_signature, :ocr_text,
                    :revisit_group_id, :similar_to_candidate_id, :similarity_distance, :score_breakdown, :screen_link, :screen_kind,
                    :pathway_row, :returns_to, :same_screen_as, :same_screen_reason, :created_at, :updated_at, :text_state,
                    :text_reading
                )
                """,
                [
                    {
                        **candidate,
                        "run_id": run_id,
                        "recording_id": recording_id,
                        "candidate_origin": candidate.get("candidate_origin", "detected"),
                        "screen_link": candidate.get("screen_link"),
                        "screen_kind": candidate.get("screen_kind"),
                        "pathway_row": candidate.get("pathway_row"),
                        "returns_to": candidate.get("returns_to"),
                        "same_screen_as": candidate.get("same_screen_as"),
                        "same_screen_reason": candidate.get("same_screen_reason"),
                        "text_state": candidate.get("text_state"),
                        "text_reading": candidate.get("text_reading"),
                        "score_breakdown": (
                            candidate.get("score_breakdown")
                            if isinstance(candidate.get("score_breakdown"), str)
                            else json.dumps(candidate.get("score_breakdown"))
                            if candidate.get("score_breakdown") is not None
                            else None
                        ),
                    }
                    for candidate in candidates
                ],
            )
            kept_ids = {candidate["id"] for candidate in candidates}
            restored_tags = [
                (row["step_id"], row["tag_id"], row["tagged_by"], row["tagged_at"])
                for row in preserved_tags
                if row["step_id"] in kept_ids
            ]
            if restored_tags:
                conn.executemany(
                    "INSERT INTO step_tags (step_id, tag_id, tagged_by, tagged_at) VALUES (?, ?, ?, ?)",
                    restored_tags,
                )
        conn.execute("DELETE FROM export_bundles WHERE run_id = ? AND retained = 0", (run_id,))
        conn.execute(
            "UPDATE detection_runs SET candidate_count = ?, export_bundle_id = NULL, updated_at = ? WHERE id = ?",
            (len(candidates), utc_now(), run_id),
        )


def list_candidates(run_id: str) -> list[dict[str, Any]]:
    """The run's steps in order, each with its tags of the run's coding scheme (tags of other schemes stay hidden)."""
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM candidate_frames WHERE run_id = ? ORDER BY detector_index ASC",
            (run_id,),
        ).fetchall()
        if not rows:
            return []
        tag_rows = conn.execute(
            """
            SELECT st.step_id, st.tag_id
            FROM step_tags st
            JOIN candidate_frames c ON c.id = st.step_id
            JOIN detection_runs dr ON dr.id = c.run_id
            JOIN tags t ON t.id = st.tag_id
            JOIN tag_dimensions d ON d.id = t.dimension_id AND d.scheme_id = dr.coding_scheme_id
            WHERE c.run_id = ?
            ORDER BY d.position ASC, d.created_at ASC, t.position ASC, t.created_at ASC, t.id ASC
            """,
            (run_id,),
        ).fetchall()
    tags_by_step: dict[str, list[str]] = {}
    for tag_row in tag_rows:
        tags_by_step.setdefault(tag_row["step_id"], []).append(tag_row["tag_id"])
    return [{**dict(row), "tags": tags_by_step.get(row["id"], [])} for row in rows]


def get_candidate(candidate_id: str) -> dict[str, Any] | None:
    """One step with its tags of its run's coding scheme."""
    with connect() as conn:
        row = conn.execute(
            "SELECT * FROM candidate_frames WHERE id = ?",
            (candidate_id,),
        ).fetchone()
        if row is None:
            return None
        tag_rows = conn.execute(
            """
            SELECT st.tag_id
            FROM step_tags st
            JOIN candidate_frames c ON c.id = st.step_id
            JOIN detection_runs dr ON dr.id = c.run_id
            JOIN tags t ON t.id = st.tag_id
            JOIN tag_dimensions d ON d.id = t.dimension_id AND d.scheme_id = dr.coding_scheme_id
            WHERE st.step_id = ?
            ORDER BY d.position ASC, d.created_at ASC, t.position ASC, t.created_at ASC, t.id ASC
            """,
            (candidate_id,),
        ).fetchall()
    return {**dict(row), "tags": [tag_row["tag_id"] for tag_row in tag_rows]}


def update_candidate(candidate_id: str, **fields: Any) -> dict[str, Any] | None:
    if not fields:
        return get_candidate(candidate_id)
    fields["updated_at"] = utc_now()
    fields["id"] = candidate_id
    assignments = ", ".join(f"{key} = :{key}" for key in fields if key != "id")
    with connect() as conn:
        conn.execute(f"UPDATE candidate_frames SET {assignments} WHERE id = :id", fields)
    return get_candidate(candidate_id)


def set_candidate_statuses(run_id: str, candidate_ids: Sequence[str], status: str) -> None:
    """Several steps of one run to one status, together."""
    now = utc_now()
    with connect() as conn:
        conn.executemany(
            "UPDATE candidate_frames SET status = ?, updated_at = ? WHERE run_id = ? AND id = ?",
            [(status, now, run_id, candidate_id) for candidate_id in candidate_ids],
        )


def set_candidate_screen_links(run_id: str, candidate_ids: Sequence[str], target_id: str) -> None:
    """Move an entire pathway box together; a failed write must not leave a partial merge."""
    with connect() as conn:
        conn.executemany(
            "UPDATE candidate_frames SET screen_link = ?, updated_at = ? WHERE run_id = ? AND id = ?",
            [(target_id, utc_now(), run_id, candidate_id) for candidate_id in candidate_ids],
        )


# What reading the text of screenshots stores (app/text_reading.py). None of it counts as a change someone made, so
# ``updated_at`` stays.


def mark_text_waiting(run_id: str, candidate_ids: Sequence[str]) -> None:
    with connect() as conn:
        conn.executemany(
            "UPDATE candidate_frames SET text_state = 'waiting' WHERE run_id = ? AND id = ?",
            [(run_id, candidate_id) for candidate_id in candidate_ids],
        )


def list_text_waiting(run_id: str | None = None) -> list[dict[str, Any]]:
    """Steps whose text is still to be read, of one run or all: the runs as they were made, each in the order of time."""
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT c.id, c.run_id, c.image_path, r.width * r.height AS pixels
            FROM candidate_frames c JOIN detection_runs dr ON dr.id = c.run_id JOIN recordings r ON r.id = dr.recording_id
            WHERE c.text_state = 'waiting' AND (:run_id IS NULL OR c.run_id = :run_id)
            ORDER BY dr.created_at, c.run_id, c.detector_index
            """,
            {"run_id": run_id},
        ).fetchall()
    return [dict(row) for row in rows]


def set_text_reading(candidate_id: str, text: str | None, reading: str | None) -> bool:
    """What was read on a step's screenshot (``reading`` None: it could not be read), while it is waited for. False when
    it is not any more."""
    with connect() as conn:
        cursor = conn.execute(
            "UPDATE candidate_frames SET ocr_text = ?, text_reading = ?, text_state = ? WHERE id = ? AND text_state = 'waiting'",
            (text, reading, "failed" if reading is None else "read", candidate_id),
        )
    return cursor.rowcount > 0


def forget_text_waiting(run_id: str | None = None) -> int:
    """Nothing is waited for any more, in one run or all: steps read before keep what was read."""
    with connect() as conn:
        cursor = conn.execute(
            """
            UPDATE candidate_frames SET text_state = CASE WHEN text_reading IS NULL THEN NULL ELSE 'read' END
            WHERE text_state = 'waiting' AND (:run_id IS NULL OR run_id = :run_id)
            """,
            {"run_id": run_id},
        )
    return cursor.rowcount


def set_score_breakdowns(changes: Sequence[tuple[str, str]]) -> None:
    """(candidate_id, score breakdown as JSON)."""
    with connect() as conn:
        conn.executemany("UPDATE candidate_frames SET score_breakdown = ? WHERE id = ?", [(value, key) for key, value in changes])


def create_export_bundle(
    run_id: str, output_dir: str, zip_path: str, item_count: int, *, bundle_id: str, retain: bool
) -> dict[str, Any]:
    payload = {
        "id": bundle_id,
        "run_id": run_id,
        "output_dir": output_dir,
        "zip_path": zip_path,
        "item_count": item_count,
        "retained": retain,
        "created_at": utc_now(),
    }
    with connect() as conn:
        conn.execute("DELETE FROM export_bundles WHERE run_id = ? AND retained = 0", (run_id,))
        conn.execute(
            """
            INSERT INTO export_bundles (id, run_id, output_dir, zip_path, item_count, created_at, retained)
            VALUES (:id, :run_id, :output_dir, :zip_path, :item_count, :created_at, :retained)
            """,
            payload,
        )
        conn.execute("UPDATE detection_runs SET export_bundle_id = ? WHERE id = ?", (bundle_id, run_id))
    return payload


def get_export_bundle(bundle_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(
            "SELECT * FROM export_bundles WHERE id = ?",
            (bundle_id,),
        ).fetchone()
    return _row_to_dict(row)


def insert_usage_events(rows: list[tuple[str, str | None, str | None, str, str | None]]) -> None:
    """(at, account_id, browser, kind, detail as JSON or None), as app/usage.py collects them."""
    with connect() as conn:
        conn.executemany("INSERT INTO usage_events (at, account_id, browser, kind, detail) VALUES (?, ?, ?, ?, ?)", rows)


def list_usage_events(since: str, until: str | None = None) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT at, account_id, browser, kind, detail FROM usage_events WHERE at >= ? AND at < ? ORDER BY at",
            (since, until or "9999"),
        ).fetchall()
    return [dict(row) for row in rows]


def first_usage_event() -> str | None:
    with connect() as conn:
        return conn.execute("SELECT MIN(at) FROM usage_events").fetchone()[0]


def delete_usage_before(before: str) -> int:
    with connect() as conn:
        return conn.execute("DELETE FROM usage_events WHERE at < ?", (before,)).rowcount


def add_traffic(rows: list[tuple[str, str, str, int, int, int]]) -> None:
    """(hour, account_id or '', category, requests, bytes_in, bytes_out), added to what the hour has already."""
    with connect() as conn:
        conn.executemany(
            """
            INSERT INTO traffic (hour, account_id, category, requests, bytes_in, bytes_out) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(hour, account_id, category) DO UPDATE SET
                requests = requests + excluded.requests,
                bytes_in = bytes_in + excluded.bytes_in,
                bytes_out = bytes_out + excluded.bytes_out
            """,
            rows,
        )


def list_traffic(since: str, until: str | None = None) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT hour, account_id, category, requests, bytes_in, bytes_out FROM traffic"
            " WHERE hour >= ? AND hour < ? ORDER BY hour",
            (since, until or "9999"),
        ).fetchall()
    return [dict(row) for row in rows]


def first_traffic_hour() -> str | None:
    with connect() as conn:
        return conn.execute("SELECT MIN(hour) FROM traffic").fetchone()[0]


def delete_traffic_before(before: str) -> int:
    with connect() as conn:
        return conn.execute("DELETE FROM traffic WHERE hour < ?", (before,)).rowcount


def list_usage_accounts() -> dict[str, dict[str, Any]]:
    """Every account's name and tags, and whether it is shared or an administrator, for the usage and traffic reports."""
    with connect() as conn:
        rows = conn.execute("SELECT id, name, tags FROM users").fetchall()
    accounts = {}
    for row in rows:
        tags = json.loads(row["tags"] or "[]")
        accounts[row["id"]] = {
            "name": row["name"],
            "shared": acts_as_shared(tags) and VISITOR_TAG not in tags,
            "visitor": VISITOR_TAG in tags and ADMIN_TAG not in tags,
            "admin": ADMIN_TAG in tags,
            "tags": tags,
        }
    return accounts


def get_server_settings() -> dict[str, str]:
    """What administrators changed (app/server_settings.py), each value as JSON."""
    with connect() as conn:
        return {row["key"]: row["value"] for row in conn.execute("SELECT key, value FROM server_settings")}


def set_server_settings(changes: dict[str, str | None]) -> None:
    """Store values (as JSON), or with None go back to the server's configuration for that setting."""
    now = utc_now()
    with connect() as conn:
        for key, value in changes.items():
            if value is None:
                conn.execute("DELETE FROM server_settings WHERE key = ?", (key,))
            else:
                conn.execute(
                    "INSERT INTO server_settings (key, value, updated_at) VALUES (?, ?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    (key, value, now),
                )


def forget_replaced_export_bundles(created_before: str, run_id: str | None = None) -> int:
    """Forget the exports that are no longer their task's latest, if made before ``created_before`` (all tasks', or
    one task's). The latest of each task is kept, for when it was made and for downloading it again."""
    with connect() as conn:
        cursor = conn.execute(
            """
            DELETE FROM export_bundles
            WHERE created_at < :before AND (:run_id IS NULL OR run_id = :run_id)
              AND id NOT IN (SELECT export_bundle_id FROM detection_runs WHERE export_bundle_id IS NOT NULL)
            """,
            {"before": created_before, "run_id": run_id},
        )
        return cursor.rowcount


def export_bundle_ids(run_id: str | None = None) -> set[str]:
    """The exports the database still knows: all, or one task's."""
    with connect() as conn:
        rows = conn.execute(
            "SELECT id FROM export_bundles WHERE (:run_id IS NULL OR run_id = :run_id)", {"run_id": run_id}
        ).fetchall()
    return {row["id"] for row in rows}


def get_export_bundle_for_run(run_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(
            "SELECT eb.* FROM detection_runs dr JOIN export_bundles eb ON dr.export_bundle_id = eb.id WHERE dr.id = ?",
            (run_id,),
        ).fetchone()
    return _row_to_dict(row)


def create_run_event(
    run_id: str, phase: str, level: str, message: str, progress: float | None,
    *, run_updates: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Store an event, optionally with its run state in the same transaction. A terminal state must not
    allow another request to delete the run before the worker has saved its last event."""
    event_id = uuid4().hex
    payload = {
        "id": event_id,
        "run_id": run_id,
        "phase": phase,
        "level": level,
        "message": message,
        "progress": progress,
        "created_at": utc_now(),
    }
    with connect() as conn:
        if run_updates is not None:
            fields = {**run_updates, "updated_at": payload["created_at"]}
            assignments = ", ".join(f"{key} = :{key}" for key in fields)
            conn.execute(f"UPDATE detection_runs SET {assignments} WHERE id = :id", {**fields, "id": run_id})
        conn.execute(
            """
            INSERT INTO run_events (id, run_id, phase, level, message, progress, created_at)
            VALUES (:id, :run_id, :phase, :level, :message, :progress, :created_at)
            """,
            payload,
        )
    return payload


def fail_interrupted_runs(message: str) -> list[str]:
    """Runs left queued or running by a previous process can never finish: mark them failed."""
    now = utc_now()
    with connect() as conn:
        run_ids = [
            row["id"]
            for row in conn.execute("SELECT id FROM detection_runs WHERE status IN ('queued', 'running')").fetchall()
        ]
        conn.executemany(
            """
            UPDATE detection_runs
            SET status = 'failed', phase = 'failed', message = ?, completed_at = ?, updated_at = ?
            WHERE id = ?
            """,
            [(message, now, now, run_id) for run_id in run_ids],
        )
    for run_id in run_ids:
        create_run_event(run_id, phase="failed", level="error", message=message, progress=None)
    return run_ids


def list_run_events(run_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM run_events WHERE run_id = ? ORDER BY created_at ASC, rowid ASC",
            (run_id,),
        ).fetchall()
    return [dict(row) for row in rows]
