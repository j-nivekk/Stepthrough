"""Project members and the reusable codes by which people join a project."""

from __future__ import annotations

import json
import logging
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from . import visitors
from .account_routes import TOO_MANY, _require_passwords
from .accounts import ROLE_RANK, TAG_PREFIX, CurrentUser, LoginLimiter, ProjectRole, User, client_address
from .database import LOCAL_USER_ID, SHARED_TAG, VISITOR_TAG, connect
from .models import (
    InviteCodeRequest,
    InviteDetails,
    JoinProjectRequest,
    ProjectInvite,
    ProjectInviteRequest,
    ProjectMember,
    ProjectMemberUpdate,
    ProjectResponse,
    ProjectSharing,
)
from .repository import get_project
from .user_admin import clean_display_name
from .utils import utc_now

router = APIRouter()
logger = logging.getLogger("stepthrough.accounts")
# Guessing is stopped for each person. The count for an address is generous: a class shares one address, and an
# expired code that everyone tries a few times must not keep the whole room out of the next one.
INVITE_LIMITS = {"per_name": 10, "per_address": 1000}
invite_limiter = LoginLimiter(**INVITE_LIMITS)
ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
BAD_CODE = "This code does not work. It may have expired: ask for a new one."


def _sharing_user(request: Request, user: CurrentUser) -> User:
    _require_passwords(request)
    if user.is_shared:
        raise HTTPException(403, "Shared and visitor accounts cannot share or join projects.")
    return user


SharingUser = Annotated[User, Depends(_sharing_user)]


def _shared_members(conn: sqlite3.Connection) -> set[str]:
    """A shared account can belong to a project through any of its tags, even while switched off."""
    rows = conn.execute(
        """
        SELECT id, name, tags FROM users
        WHERE EXISTS (SELECT 1 FROM json_each(users.tags) WHERE value IN (?, ?))
        """,
        (SHARED_TAG, VISITOR_TAG),
    )
    members = set()
    for row in rows:
        account = User.from_row(dict(row))
        if account.is_shared:
            members.update(account.memberships)
    return members


def _members(conn: sqlite3.Connection, ids: list[str]) -> dict[str, list[sqlite3.Row]]:
    # Fetch the memberships for the whole projects page in one go.
    result = {project_id: [] for project_id in ids}
    for row in conn.execute(
        """
        SELECT m.*, COALESCE(u.display_name, u.name) AS name
        FROM project_members m LEFT JOIN users u ON u.id = m.member
        WHERE m.project_id IN (SELECT value FROM json_each(?))
        ORDER BY m.created_at, m.member
        """,
        (json.dumps(ids),),
    ):
        result[row["project_id"]].append(row)
    return result


def _role(members: list[sqlite3.Row], user: User) -> ProjectRole:
    if members and user.is_admin:
        return "owner"
    memberships = user.memberships
    roles = [m["role"] for m in members if m["member"] in memberships]
    if not roles:
        raise HTTPException(404, "Project not found")
    return max(roles, key=ROLE_RANK.get)


def project_responses(rows: list[dict], user: User, logins: bool) -> list[ProjectResponse]:
    """The projects as the page shows them, without any that this person was taken out of since they were looked up."""
    deadlines = visitors.deadlines()
    with connect() as conn:
        memberships = _members(conn, [row["id"] for row in rows])
        shared = _shared_members(conn) if logins else set()
    projects = []
    for row in rows:
        members = memberships[row["id"]]
        try:
            role = _role(members, user)
        except HTTPException:
            continue
        can_share = logins and not user.is_shared and role == "owner" and shared.isdisjoint(m["member"] for m in members)
        projects.append(ProjectResponse.model_validate(
            {
                **row,
                "modified_at": row.get("modified_at") or row["last_activity_at"],
                "modified_by_name": None if row.get("modified_by") == LOCAL_USER_ID else row.get("modified_by_name"),
                "deletes_at": deadlines.get(row["id"]),
                "role": role,
                "can_share": can_share,
            }
        ))
    return projects


def _project_members(conn: sqlite3.Connection, project_id: str, user: User, *, owner: bool = False) -> list[sqlite3.Row]:
    members = _members(conn, [project_id])[project_id]
    role = _role(members, user)
    if owner and role != "owner":
        raise HTTPException(403, "Only owners can manage who belongs to this project.")
    return members


def _invite_expiry(
    conn: sqlite3.Connection, members: list[sqlite3.Row], created_by: str | None, expires_at: str
) -> str | None:
    row = conn.execute(
        "SELECT id, name, tags, delete_after FROM users WHERE id = ? AND is_disabled = 0", (created_by,)
    ).fetchone()
    if not row:
        return None
    maker = User.from_row(dict(row))
    try:
        if maker.is_shared or _role(members, maker) != "owner":
            return None
    except HTTPException:
        return None
    expires = datetime.fromisoformat(expires_at)
    if maker.delete_after:
        expires = min(expires, datetime.fromisoformat(maker.delete_after).replace(tzinfo=timezone.utc))
    return expires.isoformat() if expires > datetime.fromisoformat(utc_now()) else None


def _sharing(conn: sqlite3.Connection, project_id: str, user: User) -> ProjectSharing:
    members = _members(conn, [project_id])[project_id]
    role = _role(members, user)
    invite = None
    if role == "owner":
        row = conn.execute(
            "SELECT code, created_by, expires_at FROM project_invites WHERE project_id = ?", (project_id,)
        ).fetchone()
        if row and (expires := _invite_expiry(conn, members, row["created_by"], row["expires_at"])):
            code = row["code"]
            invite = ProjectInvite(code=f"{code[:4]}-{code[4:]}", expires_at=expires)
    return ProjectSharing(
        role=role,
        members=[
            ProjectMember(
                id=m["member"],
                kind="tag" if m["member"].startswith(TAG_PREFIX) else "account",
                name=m["name"] or m["member"].removeprefix(TAG_PREFIX),
                role=m["role"],
                is_you=m["member"] == user.id,
                joined_at=m["created_at"],
            )
            for m in sorted(members, key=lambda m: -ROLE_RANK[m["role"]])
        ],
        invite=invite,
    )


@router.get("/projects/{project_id}/sharing")
def project_sharing(project_id: str, user: SharingUser) -> ProjectSharing:
    with connect() as conn:
        conn.execute("BEGIN")
        return _sharing(conn, project_id, user)


@router.put("/projects/{project_id}/sharing/invite")
def make_invite(project_id: str, payload: ProjectInviteRequest, user: SharingUser) -> ProjectSharing:
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        members = _project_members(conn, project_id, user, owner=True)
        if not _shared_members(conn).isdisjoint(m["member"] for m in members):
            raise HTTPException(409, "This project belongs to a shared or visitor account and cannot be shared.")
        if payload.expires_in_hours not in (1, 24, 168, 720):
            raise HTTPException(422, "Choose 1 hour, 1 day, 7 days or 30 days.")
        now = utc_now()
        expires = datetime.fromisoformat(now) + timedelta(hours=payload.expires_in_hours)
        expires_at = _invite_expiry(conn, members, user.id, expires.isoformat())
        if not expires_at:
            raise HTTPException(409, "Your account has reached its end date, so a code would not work.")
        # Check before replacing the old invite so even a chance repeat gives a different code.
        while True:
            code = "".join(secrets.choice(ALPHABET) for _ in range(8))
            if not conn.execute("SELECT 1 FROM project_invites WHERE code = ?", (code,)).fetchone():
                break
        conn.execute(
            """INSERT OR REPLACE INTO project_invites (project_id, code, created_by, created_at, expires_at)
               VALUES (?, ?, ?, ?, ?)""",
            (project_id, code, user.id, now, expires_at),
        )
        result = _sharing(conn, project_id, user)
    logger.info("%s made an invite for project %s.", user.id, project_id)
    return result


@router.delete("/projects/{project_id}/sharing/invite")
def end_invite(project_id: str, user: SharingUser) -> ProjectSharing:
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        _project_members(conn, project_id, user, owner=True)
        ended = conn.execute("DELETE FROM project_invites WHERE project_id = ?", (project_id,)).rowcount
        result = _sharing(conn, project_id, user)
    if ended:
        logger.info("%s ended the invite for project %s.", user.id, project_id)
    return result


def _check_change(members: list[sqlite3.Row], member: str, role: ProjectRole | None) -> None:
    if member.startswith(TAG_PREFIX):
        raise HTTPException(422, "Membership through a tag cannot be changed here.")
    if not any(m["member"] == member for m in members):
        raise HTTPException(404, "Project member not found")
    if role != "owner" and not any(m["member"] != member and m["role"] == "owner" for m in members):
        raise HTTPException(409, "Make someone else an owner first.")


@router.patch("/projects/{project_id}/sharing/members/{member}")
def change_role(project_id: str, member: str, payload: ProjectMemberUpdate, user: SharingUser) -> ProjectSharing:
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        members = _project_members(conn, project_id, user, owner=True)
        _check_change(members, member, payload.role)
        conn.execute(
            "UPDATE project_members SET role = ? WHERE project_id = ? AND member = ?",
            (payload.role, project_id, member),
        )
        result = _sharing(conn, project_id, user)
    logger.info("%s gave %s the role of %s in project %s.", user.id, member, payload.role, project_id)
    return result


@router.delete("/projects/{project_id}/sharing/members/{member}", status_code=204)
def remove_member(project_id: str, member: str, user: SharingUser) -> Response:
    with connect() as conn:
        # Take the write lock before counting owners, in case two of them leave together.
        conn.execute("BEGIN IMMEDIATE")
        members = _project_members(conn, project_id, user, owner=member != user.id)
        _check_change(members, member, None)
        conn.execute("DELETE FROM project_members WHERE project_id = ? AND member = ?", (project_id, member))
        if member != user.id:
            # Someone taken out knows the code, so it must not let them straight back in.
            conn.execute("DELETE FROM project_invites WHERE project_id = ?", (project_id,))
    if member == user.id:
        logger.info("%s left project %s.", user.id, project_id)
    else:
        logger.info("%s removed %s from project %s.", user.id, member, project_id)
    return Response(status_code=204)


def _invite(
    conn: sqlite3.Connection, request: Request, user: User, code: str
) -> tuple[sqlite3.Row, list[sqlite3.Row]]:
    address = client_address(request)
    if not invite_limiter.allowed(user.id, address):
        raise HTTPException(429, TOO_MANY)
    code = "".join(code.split()).replace("-", "").upper()
    invite = conn.execute(
        "SELECT project_id, created_by, expires_at FROM project_invites WHERE code = ?", (code,)
    ).fetchone()
    row = None
    if invite:
        project_id = invite["project_id"]
        members = _members(conn, [project_id])[project_id]
        if expires := _invite_expiry(conn, members, invite["created_by"], invite["expires_at"]):
            row = conn.execute(
                """
                SELECT p.id AS project_id, ? AS expires_at, p.name, COALESCE(u.display_name, u.name) AS invited_by
                FROM projects p JOIN users u ON u.id = ? WHERE p.id = ?
                """,
                (expires, invite["created_by"], project_id),
            ).fetchone()
    # An account may have become shared since the invite was made.
    if row:
        if _shared_members(conn).isdisjoint(m["member"] for m in members):
            return row, members
    invite_limiter.failed(user.id, address)
    raise HTTPException(404, BAD_CODE)


@router.post("/invites/look")
def look(payload: InviteCodeRequest, request: Request, user: SharingUser) -> InviteDetails:
    with connect() as conn:
        conn.execute("BEGIN")
        row, members = _invite(conn, request, user, payload.code)
        return InviteDetails(
            project_name=row["name"],
            invited_by=row["invited_by"],
            expires_at=row["expires_at"],
            already_member=any(m["member"] in user.memberships for m in members),
            needs_display_name=not user.display_name,
            your_name=user.name,
        )


@router.post("/invites/join")
def join(payload: JoinProjectRequest, request: Request, user: SharingUser) -> ProjectResponse:
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row, _ = _invite(conn, request, user, payload.code)
        project_id = row["project_id"]
        joined = conn.execute(
            """
            INSERT INTO project_members (project_id, member, role, created_at) VALUES (?, ?, 'editor', ?)
            ON CONFLICT (project_id, member) DO UPDATE SET role = 'editor' WHERE project_members.role = 'viewer'
            """,
            (project_id, user.id, utc_now()),
        ).rowcount
        if not user.display_name and (name := clean_display_name(payload.display_name)):
            conn.execute("UPDATE users SET display_name = ? WHERE id = ? AND display_name IS NULL", (name, user.id))
    if joined:
        logger.info("%s joined project %s.", user.id, project_id)
    return project_responses([get_project(project_id)], user, logins=True)[0]
