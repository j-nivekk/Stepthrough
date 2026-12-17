"""Endpoints for logging in and out, setting a password from a link, and the administrators' user management.

Where another system's accounts may sign in (``app/external_accounts.py``), a sign-in first tries the account's own
password, as always, and only then the other system's: so every wrong password costs the same checks, whatever the
name, and Stepthrough's own accounts sign in without it, also while it is down.
"""

from __future__ import annotations

import json
import logging
from dataclasses import replace
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, Request, Response, UploadFile

from . import external_accounts, server_settings, traffic, usage, visitors
from .accounts import (
    SESSION_COOKIE,
    CurrentUser,
    LoginLimiter,
    MaybeUser,
    User,
    UserLink,
    auth_mode,
    clear_session_cookie,
    client_address,
    current_user,
    end_session,
    find_link,
    new_user_link,
    password_matches,
    password_problem,
    require_admin,
    set_password,
    set_session_cookie,
    start_session,
    token_hash,
)
from .database import LOCAL_USER_ID
from .external_accounts import EXTERNAL, LOCAL, Check, ExternalAccounts, ExternalAccountsUnavailable
from .models import (
    AdminUserCreate,
    AdminUserCreated,
    AdminUserResponse,
    AdminUserUpdate,
    ExternalAccountsInfo,
    ExternalAccountsStatus,
    LinkDetailsResponse,
    LinkPasswordRequest,
    LinkRequest,
    LoginRequest,
    OwnNameUpdate,
    PasswordChangeRequest,
    ProjectTransferRequest,
    ProjectTransferResponse,
    SessionResponse,
    UserDeletedResponse,
    UserImportCreated,
    UserImportProblem,
    UserImportResponse,
    UserLinkResponse,
    UserResponse,
)
from .repository import (
    any_password_set,
    delete_session,
    external_sessions,
    find_user_by_name,
    get_password_hash,
    get_user,
    list_users,
    transfer_projects,
    update_user,
)
from .user_admin import (
    AccountBusy,
    AccountError,
    clean_date,
    clean_display_name,
    account_tags,
    create_account,
    delete_account,
    external_tags_problem,
    import_accounts,
    password_source_problem,
    split_tags,
    switch_password_source,
    visitor_deletion_date,
)

router = APIRouter()
login_limiter = LoginLimiter()
# Failed and refused attempts go to the server log, so administrators can see guessing as it happens.
logger = logging.getLogger("stepthrough.accounts")

WRONG_LOGIN = "That name and password do not match."
TOO_MANY = "Too many attempts. Wait a few minutes and try again."
REFUSAL_REASONS = {
    "pair": "too many wrong passwords for this name from this address",
    "name": "too many wrong passwords for this name",
    "address": "too many wrong passwords from this address",
}
EXPIRED_LINK = "This link has expired or was already used. Ask for a new one."


def user_response(user: User) -> UserResponse:
    return UserResponse(
        id=user.id,
        name=user.name,
        display_name=user.display_name,
        tags=list(user.tags),
        is_admin=user.is_admin,
        delete_after=user.delete_after,
        visitor=visitors.limits(user) or None,
        upload_limit_bytes=visitors.upload_limit(user),
        project_file_limit_bytes=visitors.project_file_limit(),
        # Left out where no account can be external, so such a server answers as before.
        password_source=user.password_source if external_accounts.is_on() or user.is_external else None,
    )


def _external_info() -> ExternalAccountsInfo | None:
    service = external_accounts.service()
    if service is None:
        return None
    return ExternalAccountsInfo(
        label=service.label,
        website=service.config.website,
        paused=bool(server_settings.external_setting("external_accounts_paused")),
    )


def _session_response(request: Request, user: User | None) -> SessionResponse:
    mode = auth_mode(request)
    setup_needed = mode == "password" and user is None and not any_password_set()
    return SessionResponse(
        mode=mode,
        user=user_response(user) if user else None,
        setup_needed=setup_needed,
        external_accounts=_external_info() if mode == "password" else None,
    )


def _label() -> str:
    service = external_accounts.service()
    return service.label if service else "the other system"


def _change_it_there() -> str:
    """Where someone with an external account changes their password."""
    service = external_accounts.service()
    website = service.config.website if service else None
    return f"change it in {_label()}" + (f" ({website})" if website else "")


def _signing_in_service() -> ExternalAccounts | None:
    """The other system, if people may sign in through it now: it is on, and administrators have not paused it."""
    service = external_accounts.service()
    if service is None or server_settings.external_setting("external_accounts_paused"):
        return None
    return service


def _require_passwords(request: Request) -> None:
    if auth_mode(request) != "password":
        raise HTTPException(status_code=400, detail="This server has no logins: everyone uses the built-in account.")


def _account_error(error: AccountError) -> HTTPException:
    return HTTPException(status_code=422, detail=str(error))


# ── logging in ───────────────────────────────────────────────────────────────────────────────────────────────


@router.get("/auth/session", response_model=SessionResponse)
def auth_session(request: Request, user: MaybeUser) -> SessionResponse:
    return _session_response(request, user)


@router.post("/auth/login", response_model=SessionResponse)
def auth_login(payload: LoginRequest, request: Request, response: Response) -> SessionResponse:
    _require_passwords(request)
    name = payload.name.strip()
    address = client_address(request)
    if refusal := login_limiter.refusal(name, address):
        logger.warning("Refused a login as %r from %s: %s.", name, address, REFUSAL_REASONS[refusal])
        raise HTTPException(status_code=429, detail=TOO_MANY)
    row = find_user_by_name(name) if name else None
    # An external account has no password here: it gets the made-up check, as a name without an account does.
    local = row is not None and row["id"] != LOCAL_USER_ID and row.get("password_source") != EXTERNAL
    stored = get_password_hash(row["id"]) if local else None
    if password_matches(payload.password, stored):
        assert row is not None
        if row["is_disabled"]:
            logger.warning("Login as %r from %s refused: the account is switched off.", name, address)
            raise HTTPException(status_code=403, detail="This account is switched off. Ask an administrator.")
        login_limiter.succeeded(name, address)
        logger.info("%r logged in from %s.", row["name"], address)
        return _begin_session(row, request, response)
    # Not a Stepthrough password: perhaps the other system's. Asked for every name, so every wrong password costs
    # the same checks and the time taken does not tell which names have an account where.
    service = _signing_in_service()
    check = service.check(name, payload.password) if service is not None and name else None
    if check is not None and check.matched:
        return _external_sign_in(name, address, row, check, request, response)
    # Counted towards the limits even when the other system could not answer: a wrong guess at a Stepthrough
    # account is answered the same way then, and must not go uncounted.
    login_limiter.failed(name, address)
    if check is not None and check.outcome in ("unavailable", "busy"):
        logger.warning("Could not check %r from %s against %s: %s.", name, address, _label(), check.outcome)
        if check.outcome == "busy":
            raise HTTPException(status_code=503, detail="Many people are signing in at once. Try again in a moment.")
        raise HTTPException(
            status_code=503,
            detail=(
                f"Signing in with {_label()} accounts does not work right now. Stepthrough's own accounts can still "
                "sign in: if you have one, check its name and password."
            ),
        )
    # Only here a failed sign-in in the usage report: an outage or a queue is nobody's mistake.
    usage.record_login_failure()
    logger.warning("Wrong password for %r from %s%s.", name, address, "" if row else " (no such account)")
    raise HTTPException(status_code=401, detail=WRONG_LOGIN)


def _begin_session(
    row: dict[str, Any], request: Request, response: Response, external_fingerprint: str | None = None
) -> SessionResponse:
    end_session(request.cookies.get(SESSION_COOKIE))
    token = start_session(row["id"], external_fingerprint)
    set_session_cookie(response, request, token)
    traffic.remember(token, row["id"])
    user = User.from_row(row)
    usage.record("login", replace(user, browser=usage.browser_key(token_hash(token))))
    return _session_response(request, user)


def _external_sign_in(
    name: str, address: str, row: dict[str, Any] | None, check: Check, request: Request, response: Response
) -> SessionResponse:
    """The other system's password matched: open the external account of that name, or make it."""
    assert check.name is not None
    label = _label()
    # The account of the name as the other system has it, which may differ from what was typed beyond case.
    account = row or find_user_by_name(check.name)
    if account is not None and (account["id"] == LOCAL_USER_ID or account.get("password_source") != EXTERNAL):
        logger.warning(
            "Refused a sign-in as %r from %s with a %s password: a Stepthrough account of that name has a password "
            "of its own. An administrator can switch it to %s if it is the same person.",
            name,
            address,
            label,
            label,
        )
        raise HTTPException(
            status_code=403,
            detail=(
                f"This name has a Stepthrough account with a password of its own, so your {label} password does not "
                "open it. Sign in with its Stepthrough password, or ask an administrator."
            ),
        )
    if account is None:
        account = _first_external_sign_in(check.name, address)
    if account["is_disabled"]:
        logger.warning("Login as %r from %s refused: the account is switched off.", name, address)
        raise HTTPException(status_code=403, detail="This account is switched off. Ask an administrator.")
    login_limiter.succeeded(name, address)
    logger.info("%r logged in with a %s password from %s.", account["name"], label, address)
    return _begin_session(account, request, response, check.fingerprint)


def _first_external_sign_in(name: str, address: str) -> dict[str, Any]:
    """Make the account of someone the other system knows, if administrators chose that, with their tags and date."""
    label = _label()
    no_account = f"Your {label} account has no Stepthrough account yet. Ask an administrator to make one."
    if not server_settings.external_setting("external_accounts_create"):
        logger.warning(
            "%r from %s has a %s account but no Stepthrough account, and none is made at a first sign-in.", name, address, label
        )
        raise HTTPException(status_code=403, detail=no_account)
    delete_after = server_settings.external_setting("external_accounts_delete_after")
    if delete_after and delete_after <= datetime.now(timezone.utc).date().isoformat():
        logger.warning(
            "Made no account for %r at a first %s sign-in: the deletion date for new accounts, %s, has come.",
            name,
            label,
            delete_after,
        )
        raise HTTPException(status_code=403, detail=no_account)
    try:
        row, _link = create_account(
            name,
            tags=server_settings.external_setting("external_accounts_tags"),
            delete_after=delete_after,
            notes=f"Made at a first sign-in with a {label} account.",
            password_source=EXTERNAL,
        )
    except AccountError as error:
        # Two first sign-ins at the same moment: the other one made it.
        existing = find_user_by_name(name)
        if existing is not None and existing.get("password_source") == EXTERNAL:
            return existing
        logger.warning("Could not make an account for %r at a first %s sign-in: %s", name, label, error)
        raise HTTPException(status_code=403, detail=no_account) from None
    logger.info("Made the account %r at a first sign-in with a %s password from %s.", row["name"], label, address)
    return row


def recheck_external_sessions() -> int:
    """End the sessions of external accounts whose name is gone from the other system's view, or whose password
    changed since they began; about every ten minutes (app/main.py). While the database cannot be reached, or sign-ins
    through it are paused, every session continues. Returns how many ended."""
    service = _signing_in_service()
    if service is None:
        return 0
    sessions = external_sessions()
    if not sessions:
        return 0
    try:
        now = service.fingerprints(session["name"] for session in sessions)
    except ExternalAccountsUnavailable:
        return 0  # the service logged it
    ended: dict[str, int] = {}
    for session in sessions:
        if session["external_fingerprint"] is None or now.get(session["name"]) != session["external_fingerprint"]:
            delete_session(session["token_hash"])
            ended[session["name"]] = ended.get(session["name"], 0) + 1
    for name, count in ended.items():
        reason = f"the name is gone from {_label()}" if now.get(name) is None else f"the {_label()} password changed"
        logger.info("Logged %r out of %d %s: %s.", name, count, "browser" if count == 1 else "browsers", reason)
    return sum(ended.values())


@router.post("/auth/logout", status_code=204)
def auth_logout(request: Request) -> Response:
    usage.record("logout", current_user(request))
    end_session(request.cookies.get(SESSION_COOKIE))
    response = Response(status_code=204)
    clear_session_cookie(response, request)
    return response


@router.post("/auth/link", response_model=LinkDetailsResponse)
def auth_link_details(payload: LinkRequest, request: Request) -> LinkDetailsResponse:
    """Who a link is for, so the page can say whose password is being set. The token travels in the body, not
    the address, so it stays out of logs."""
    _require_passwords(request)
    link = find_link(payload.token)
    if link is None:
        raise HTTPException(status_code=404, detail=EXPIRED_LINK)
    return LinkDetailsResponse(name=link["name"], display_name=link["display_name"], purpose=link["purpose"])


@router.post("/auth/link/password", response_model=SessionResponse)
def auth_link_password(payload: LinkPasswordRequest, request: Request, response: Response) -> SessionResponse:
    """Set a password with a one-time link, and log in. Other browsers logged in to the account are logged out."""
    _require_passwords(request)
    link = find_link(payload.token)
    if link is None:
        raise HTTPException(status_code=404, detail=EXPIRED_LINK)
    if problem := password_problem(payload.password, link["name"]):
        raise HTTPException(status_code=422, detail=problem)
    set_password(link["user_id"], payload.password)
    logger.info("%r set a password with a %s link from %s.", link["name"], link["purpose"], client_address(request))
    end_session(request.cookies.get(SESSION_COOKIE))
    set_session_cookie(response, request, start_session(link["user_id"]))
    return _session_response(request, User.from_row(link))


@router.patch("/me")
def me_rename(payload: OwnNameUpdate, request: Request, user: CurrentUser) -> UserResponse:
    """Choose the name others see, in shared projects for one. What the account signs in with stays as it is.
    Not for a shared account, where it would change for everyone in the group."""
    _require_passwords(request)
    if user.is_shared:
        raise HTTPException(status_code=403, detail="This account is shared, so only an administrator can change its name.")
    row = update_user(user.id, display_name=clean_display_name(payload.display_name))
    logger.info("%r changed their display name.", user.name)
    return user_response(User.from_row(row))


@router.post("/me/password", status_code=204)
def me_change_password(payload: PasswordChangeRequest, request: Request, user: CurrentUser) -> Response:
    """Change your own password. Other browsers logged in to the account are logged out; this one stays in.
    Not for a shared account, where that would log out everyone else in the group: an administrator gives it a new
    link instead."""
    _require_passwords(request)
    if user.is_external:
        raise HTTPException(status_code=403, detail=f"You sign in with your {_label()} password, so {_change_it_there()}.")
    if user.is_shared:
        raise HTTPException(
            status_code=403,
            detail="This account is shared, so only an administrator can give it a new password: changing it here would log everyone else out.",
        )
    # Someone holding a stolen session must not be able to guess the password at leisure.
    address = client_address(request)
    if refusal := login_limiter.refusal(user.name, address):
        logger.warning("Refused a password change for %r from %s: %s.", user.name, address, REFUSAL_REASONS[refusal])
        raise HTTPException(status_code=429, detail=TOO_MANY)
    if not password_matches(payload.current_password, get_password_hash(user.id)):
        login_limiter.failed(user.name, address)
        logger.warning("Wrong current password in a password change for %r from %s.", user.name, address)
        raise HTTPException(status_code=403, detail="That is not your current password.")
    if problem := password_problem(payload.new_password, user.name):
        raise HTTPException(status_code=422, detail=problem)
    set_password(user.id, payload.new_password, keep_session_token=request.cookies.get(SESSION_COOKIE))
    return Response(status_code=204)


# ── user management (administrators) ─────────────────────────────────────────────────────────────────────────


def _admin_user_response(row: dict[str, Any]) -> AdminUserResponse:
    user = User.from_row(row)
    return AdminUserResponse(
        **user_response(user).model_dump(),
        is_builtin=user.is_builtin,
        is_disabled=bool(row["is_disabled"]),
        has_password=bool(row["has_password"]),
        open_link=row.get("open_link"),
        notes=row.get("notes"),
        project_count=row.get("project_count") or 0,
        created_at=row["created_at"],
        last_seen_at=row.get("last_seen_at"),
    )


def _link_response(link: UserLink) -> UserLinkResponse:
    return UserLinkResponse(token=link.token, purpose=link.purpose, expires_at=link.expires_at)


def _listed_user(user_id: str) -> AdminUserResponse:
    row = next((row for row in list_users() if row["id"] == user_id), None)
    if row is None:
        raise HTTPException(status_code=404, detail="User not found")
    return _admin_user_response(row)


def _changeable_user(user_id: str) -> dict[str, Any]:
    if user_id == LOCAL_USER_ID:
        raise HTTPException(status_code=400, detail="The built-in account cannot be changed.")
    row = get_user(user_id)
    if row is None:
        raise HTTPException(status_code=404, detail="User not found")
    return row


@router.get("/admin/users", response_model=list[AdminUserResponse])
def admin_users(user: CurrentUser) -> list[AdminUserResponse]:
    require_admin(user)
    return [_admin_user_response(row) for row in list_users()]


@router.post("/admin/users", response_model=AdminUserCreated)
def admin_users_create(payload: AdminUserCreate, request: Request, user: CurrentUser) -> AdminUserCreated:
    require_admin(user)
    _require_passwords(request)
    try:
        row, link = create_account(
            payload.name,
            display_name=payload.display_name,
            tags=payload.tags,
            delete_after=payload.delete_after,
            notes=payload.notes,
            password_source=payload.password_source,
        )
    except AccountError as error:
        raise _account_error(error) from None
    # No password given, so a local account gets an invitation; an external one signs in with the other system's.
    return AdminUserCreated(user=_listed_user(row["id"]), link=_link_response(link) if link else None)


@router.post("/admin/users/import", response_model=UserImportResponse)
def admin_users_import(
    user: CurrentUser,
    request: Request,
    file: UploadFile = File(...),
    tags: str = Form(default=""),
    delete_after: str = Form(default=""),
) -> UserImportResponse:
    require_admin(user)
    _require_passwords(request)
    try:
        result = import_accounts(file.file.read(), tags=split_tags(tags), delete_after=delete_after)
    except AccountError as error:
        raise _account_error(error) from None
    return UserImportResponse(
        created=[
            UserImportCreated(name=row["name"], link=_link_response(link) if link else None)
            for row, link in result.created
        ],
        existing=result.existing,
        errors=[UserImportProblem(row=row, name=name, message=message) for row, name, message in result.errors],
        weak_passwords=result.weak_passwords,
    )


@router.patch("/admin/users/{user_id}", response_model=AdminUserResponse)
def admin_users_update(user_id: str, payload: AdminUserUpdate, user: CurrentUser) -> AdminUserResponse:
    require_admin(user)
    row = _changeable_user(user_id)
    sent = payload.model_fields_set
    changes: dict[str, Any] = {}
    try:
        if "display_name" in sent:
            changes["display_name"] = clean_display_name(payload.display_name)
        if "tags" in sent:
            changes["tags"] = account_tags(payload.tags or [])
        if "delete_after" in sent:
            changes["delete_after"] = clean_date(payload.delete_after)
        if "tags" in changes:
            # an account that becomes a visitor without a date gets the visitors' one
            dated = visitor_deletion_date(
                json.loads(row.get("tags") or "[]"), changes["tags"], changes.get("delete_after", row.get("delete_after"))
            )
            if dated != changes.get("delete_after", row.get("delete_after")):
                changes["delete_after"] = dated
        if "notes" in sent:
            changes["notes"] = (payload.notes or "").strip() or None
    except AccountError as error:
        raise _account_error(error) from None
    if "is_disabled" in sent and payload.is_disabled is not None:
        changes["is_disabled"] = payload.is_disabled
    source = payload.password_source or row.get("password_source") or LOCAL
    if source != (row.get("password_source") or LOCAL):
        if problem := password_source_problem(source, changes.get("tags", json.loads(row.get("tags") or "[]"))):
            raise HTTPException(status_code=422, detail=problem)
    elif source == EXTERNAL and (problem := external_tags_problem(changes.get("tags", json.loads(row.get("tags") or "[]")))):
        raise HTTPException(status_code=422, detail=problem)
    if user_id == user.id:
        # Administrators cannot lock themselves out; another administrator has to.
        if changes.get("is_disabled") or ("tags" in changes and "admin" not in changes["tags"]):
            raise HTTPException(status_code=400, detail="You cannot switch off your own account or remove your own admin tag.")
    update_user(row["id"], **changes)
    if switch_password_source(row, source):
        logger.info(
            "%s switched %r to %s.", user.name, row["name"], f"its {_label()} password" if source == EXTERNAL else "a Stepthrough password"
        )
    return _listed_user(row["id"])


@router.post("/admin/users/{user_id}/link", response_model=UserLinkResponse)
def admin_users_link(user_id: str, request: Request, user: CurrentUser) -> UserLinkResponse:
    """A new link to set a password (an invitation, or a reset if they have one). Earlier links stop working."""
    require_admin(user)
    _require_passwords(request)
    row = _changeable_user(user_id)
    if row.get("password_source") == EXTERNAL:
        raise HTTPException(
            status_code=409,
            detail=(
                f"{row['name']} signs in with their {_label()} password, so there is no Stepthrough password to set. "
                "To give them one, switch the account to a Stepthrough password first."
            ),
        )
    return _link_response(new_user_link(row["id"]))


@router.delete("/admin/users/{user_id}", response_model=UserDeletedResponse)
def admin_users_delete(user_id: str, user: CurrentUser) -> UserDeletedResponse:
    """Delete an account and the projects only it owns."""
    require_admin(user)
    row = _changeable_user(user_id)
    if row["id"] == user.id:
        raise HTTPException(status_code=400, detail="You cannot delete your own account.")
    try:
        return UserDeletedResponse(deleted_projects=delete_account(row["id"]))
    except AccountBusy as busy:
        raise HTTPException(
            status_code=409, detail=f"Analyses are still running in {busy}. End them first, then delete the account."
        ) from None


@router.post("/admin/users/{user_id}/transfer-projects", response_model=ProjectTransferResponse)
def admin_users_transfer_projects(
    user_id: str, payload: ProjectTransferRequest, user: CurrentUser
) -> ProjectTransferResponse:
    """Hand someone's projects to someone else, for example the built-in account's projects (made before there
    were logins) to an administrator, or those of someone who leaves to a colleague."""
    require_admin(user)
    if get_user(user_id) is None:
        raise HTTPException(status_code=404, detail="User not found")
    target = get_user(payload.to_user_id)
    if target is None or target["id"] == LOCAL_USER_ID or target["id"] == user_id:
        raise HTTPException(status_code=422, detail="Choose another account to hand the projects to.")
    return ProjectTransferResponse(moved=transfer_projects(user_id, target["id"]))


# ── signing in with another system's accounts (administrators) ──────────────────────────────────────────────


def _external_status(service: ExternalAccounts, names: int | None = None) -> ExternalAccountsStatus:
    state = service.status()
    checked = state["checked_at"]
    return ExternalAccountsStatus(
        label=service.label,
        website=service.config.website,
        view=service.config.view,
        paused=bool(server_settings.external_setting("external_accounts_paused")),
        reachable=state["reachable"],
        problem=state["problem"],
        checked_at=datetime.fromtimestamp(checked, timezone.utc).isoformat() if checked else None,
        names=names,
    )


def _require_external() -> ExternalAccounts:
    service = external_accounts.service()
    if service is None:
        raise HTTPException(status_code=404, detail="Signing in with another system's accounts is not switched on here.")
    return service


@router.get("/admin/external-accounts", response_model=ExternalAccountsStatus)
def admin_external_accounts(user: CurrentUser) -> ExternalAccountsStatus:
    """The other system and how its database last answered; asks nothing of it."""
    require_admin(user)
    return _external_status(_require_external())


@router.post("/admin/external-accounts/check", response_model=ExternalAccountsStatus)
def admin_external_accounts_check(user: CurrentUser) -> ExternalAccountsStatus:
    """Ask the database now how many names the view has: whether the connection, the role and the view work."""
    require_admin(user)
    service = _require_external()
    try:
        names = service.count()
    except ExternalAccountsUnavailable:
        names = None
    return _external_status(service, names)
