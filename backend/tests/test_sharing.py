"""Different accounts working on one project, each in its own browser."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
import errno
import logging
import re
import shutil
import sqlite3
from threading import Barrier

import pytest
from fastapi.testclient import TestClient

from app import account_routes, accounts, database, main, repository, sharing, storage
from app.models import RunSettings
from app.user_admin import create_account, delete_expired_accounts
from app.utils import utc_now

PASSWORD = "a password for the tests"
INVALID = "This code does not work. It may have expired: ask for a new one."


def ok(response):
    assert response.status_code in (200, 204), response.text
    return response.json() if response.status_code == 200 else None


@pytest.fixture()
def login(client, monkeypatch):
    monkeypatch.setattr(main.app.state, "auth_mode", "password")
    monkeypatch.setattr(accounts, "PASSWORD_ITERATIONS", 1000)
    monkeypatch.setattr(account_routes, "login_limiter", accounts.LoginLimiter())
    monkeypatch.setattr(sharing, "invite_limiter", accounts.LoginLimiter(**sharing.INVITE_LIMITS))
    tabs = []

    def open_account(name, **options):
        row, _ = create_account(name, password=PASSWORD, **options)
        tab = TestClient(main.app)
        tabs.append(tab)
        ok(tab.post("/auth/login", json={"name": name, "password": PASSWORD}))
        return tab, row["id"]

    try:
        yield open_account
    finally:
        for tab in tabs:
            tab.close()


def project(tab, name="Walkthrough"):
    return ok(tab.post("/projects", json={"name": name}))["id"]


def invite(tab, pid, **options):
    return ok(tab.put(f"/projects/{pid}/sharing/invite", json=options))["invite"]["code"]


def join(tab, code, **options):
    return ok(tab.post("/invites/join", json={"code": code, **options}))


def test_invite_join_and_work_together(login, caplog):
    caplog.set_level(logging.INFO, logger="stepthrough.accounts")
    owner, a = login("anne", display_name="Anne A.")
    editor, b = login("bob")
    other, c = login("chris", display_name="Chris")
    created = ok(owner.post("/projects", json={"name": "Field notes"}))
    assert (created["role"], created["member_count"], created["can_share"]) == ("owner", 1, True)
    pid = created["id"]
    path = f"/projects/{pid}"
    people = path + "/sharing"
    code = invite(owner, pid)
    assert re.fullmatch(r"[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}", code)
    typed = " " + code[:2].lower() + " - " + code[2:].lower() + " "
    details = ok(editor.post("/invites/look", json={"code": typed}))
    assert details == {
        "project_name": "Field notes", "invited_by": "Anne A.", "already_member": False,
        "needs_display_name": True, "your_name": "bob", "expires_at": ok(owner.get(people))["invite"]["expires_at"],
    }
    joined = join(editor, typed, display_name="  Bob   B. ")
    assert (joined["role"], joined["member_count"], joined["can_share"]) == ("editor", 2, False)
    assert ok(editor.get("/projects")) == [joined]
    assert ok(editor.get(path))["project"] == joined
    assert join(editor, code, display_name="Ignored") == joined
    assert join(owner, code)["role"] == "owner"
    assert join(other, code.replace("-", ""), display_name="Ignored")["member_count"] == 3
    assert ok(editor.post("/invites/look", json={"code": code}))["already_member"]
    members = ok(editor.get(people))
    assert members["invite"] is None
    assert [(m["id"], m["name"], m["role"], m["is_you"]) for m in members["members"]] == [
        (a, "Anne A.", "owner", False), (b, "Bob B.", "editor", True), (c, "Chris", "editor", False),
    ]
    assert ok(editor.patch(path, json={"name": "Our project"}))["role"] == "editor"
    assert ok(owner.get(path))["project"]["name"] == "Our project"
    assert editor.delete(path).status_code == 403
    promoted = ok(owner.patch(f"{people}/members/{c}", json={"role": "owner"}))
    assert [m["id"] for m in promoted["members"]] == [a, c, b]
    demoted = ok(other.patch(f"{people}/members/{c}", json={"role": "editor"}))
    assert demoted["role"] == "editor" and demoted["invite"] is None
    ok(other.delete(f"{people}/members/{c}"))
    ok(owner.delete(f"{people}/members/{b}"))
    assert editor.get(path).status_code == other.get(path).status_code == 404
    # Taking bob out ended the code as well, so there is nothing left to end.
    ok(owner.delete(people + "/invite"))
    events = [r.getMessage() for r in caplog.records if r.name == "stepthrough.accounts" and pid in r.getMessage()]
    assert len(events) == 7
    assert code not in caplog.text and code.replace("-", "") not in caplog.text


def sharing_requests(pid, target, code):
    base = f"/projects/{pid}/sharing"
    return [
        ("GET", base, None),
        ("PUT", base + "/invite", {}),
        ("DELETE", base + "/invite", None),
        ("PATCH", f"{base}/members/{target}", {"role": "owner"}),
        ("DELETE", f"{base}/members/{target}", None),
        ("POST", "/invites/look", {"code": code}),
        ("POST", "/invites/join", {"code": code}),
    ]


@pytest.mark.parametrize("role", ["owner", "editor", "viewer", "outsider", "admin", "shared", "visitor"])
def test_permissions(login, role):
    owner, _ = login("anne")
    tab, uid = login("bob", tags=[role] if role in ("admin", "shared", "visitor") else [])
    _, target = login("chris")
    pid = project(owner)
    repository.set_project_member(pid, target, "editor")
    if role in ("owner", "editor", "viewer"):
        repository.set_project_member(pid, uid, role)
    code = invite(owner, pid)
    manage = role in ("owner", "admin")
    expected = [200, 200, 200, 200, 204, 200, 200] if manage else [200, 403, 403, 403, 403, 200, 200]
    if role == "outsider":
        expected = [404] * 5 + [200, 200]
    if role in ("shared", "visitor"):
        expected = [403] * 7
    for i, (method, path, body) in enumerate(sharing_requests(pid, target, code)):
        if manage and i == 5:
            code = invite(owner, pid)
        if i >= 5:
            body = {"code": code}
        response = tab.request(method, path, json=body)
        assert response.status_code == expected[i], (method, path, response.text)
        if role in ("shared", "visitor"):
            assert "cannot share or join" in response.json()["detail"]
        if role == "outsider" and i < 5:
            assert response.json() == {"detail": "Project not found"}
        if i == 0 and expected[i] == 200:
            assert response.json()["role"] == ("owner" if manage else role)
            assert bool(response.json()["invite"]) == manage
        if i == 5 and expected[i] == 200:
            assert response.json()["invited_by"] == "anne"
            assert response.json()["already_member"] == (role in ("owner", "editor", "viewer"))
        if i == 6 and expected[i] == 200:
            assert response.json()["role"] == ("owner" if manage else "editor")


def test_no_logins(client):
    pid = project(client)
    assert not ok(client.get("/projects"))[0]["can_share"]
    for method, path, body in sharing_requests(pid, "local", "ABCDEFGH"):
        assert client.request(method, path, json=body).status_code == 400


@pytest.mark.parametrize("tag", ["shared", "visitor"])
def test_projects_with_shared_accounts_cannot_be_shared(login, tag):
    owner, _ = login("anne")
    shared, uid = login("group", tags=[tag, "class"])
    outsider, _ = login("bob")
    assert not ok(shared.post("/projects", json={"name": "Group"}))["can_share"]
    for member in (uid, "tag:class"):
        pid = project(owner)
        code = invite(owner, pid)
        repository.set_project_member(pid, member, "viewer")
        path = f"/projects/{pid}"
        assert not ok(owner.get(path))["project"]["can_share"]
        assert owner.put(path + "/sharing/invite", json={}).status_code == 409
        assert outsider.post("/invites/join", json={"code": code}).status_code == 404
    assert not any(p["can_share"] for p in ok(owner.get("/projects")))


def test_roles_through_tags_and_leaving_as_a_viewer(login):
    owner, _ = login("anne")
    tab, uid = login("bob", tags=["class", "team"])
    pid = project(owner)
    path = f"/projects/{pid}"
    repository.set_project_member(pid, uid, "viewer")
    ok(tab.delete(f"{path}/sharing/members/{uid}"))
    assert tab.get(path).status_code == 404
    repository.set_project_member(pid, uid, "viewer")
    repository.set_project_member(pid, "tag:class", "editor")
    assert ok(tab.patch(path, json={"name": "New"}))["role"] == "editor"
    repository.set_project_member(pid, "tag:team", "owner")
    listed = ok(tab.get("/projects"))[0]
    assert (listed["role"], listed["member_count"], listed["can_share"]) == ("owner", 4, True)
    assert ok(tab.get(path + "/sharing"))["members"][1]["kind"] == "tag"
    assert tab.patch(path + "/sharing/members/tag:class", json={"role": "owner"}).status_code == 422
    assert tab.delete(path + "/sharing/members/tag:team").status_code == 422
    ok(tab.delete(path))


def test_last_owner_even_when_both_leave_together(login):
    owner, a = login("anne")
    other, b = login("bob")
    admin, _ = login("admin", tags=["admin"])
    pid = project(owner)
    path = f"/projects/{pid}/sharing"
    first = f"{path}/members/{a}"
    for response in (owner.delete(first), admin.delete(first), owner.patch(first, json={"role": "editor"})):
        assert response.status_code == 409
        assert response.json()["detail"] == "Make someone else an owner first."
    join(other, invite(owner, pid))
    ok(owner.patch(f"{path}/members/{b}", json={"role": "owner"}))
    barrier = Barrier(2)

    def leave(pair):
        tab, uid = pair
        barrier.wait(timeout=5)
        return tab.delete(f"{path}/members/{uid}").status_code

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(leave, [(owner, a), (other, b)])) == [204, 409]
    assert [m["role"] for m in ok(admin.get(path))["members"]] == ["owner"]


def test_replacing_ending_and_expiry(login):
    owner, _ = login("anne")
    editor, _ = login("bob")
    tab, _ = login("chris")
    pid = project(owner)
    path = f"/projects/{pid}/sharing"

    def invalid(code):
        for endpoint in ("look", "join"):
            response = tab.post(f"/invites/{endpoint}", json={"code": code})
            assert response.status_code == 404 and response.json()["detail"] == INVALID

    invalid("no such code")
    old = invite(owner, pid)
    join(editor, old)
    for hours in (168, 1, 24, 720):
        code = old if hours == 168 else invite(owner, pid, expires_in_hours=hours)
        with database.connect() as conn:
            row = conn.execute("SELECT * FROM project_invites").fetchone()
            assert row["code"] == code.replace("-", "")
            assert datetime.fromisoformat(row["expires_at"]) - datetime.fromisoformat(row["created_at"]) == timedelta(hours=hours)
    invalid(old)
    assert ok(owner.delete(path + "/invite"))["invite"] is None
    invalid(code)
    code = invite(owner, pid)
    with database.connect() as conn:
        conn.execute("UPDATE project_invites SET expires_at = ?", (utc_now(),))
    assert ok(owner.get(path))["invite"] is None
    invalid(code)
    repository.delete_expired_sessions_and_links(utc_now())
    with database.connect() as conn:
        assert not conn.execute("SELECT * FROM project_invites").fetchall()
    assert ok(editor.get(path))["role"] == "editor"


def test_guessing_limit_across_addresses_and_accounts(login, monkeypatch):
    owner, _ = login("anne")
    tab, _ = login("bob")
    code = invite(owner, project(owner))
    for i in range(10):
        ok(tab.post("/invites/look", json={"code": code}))
        response = tab.post("/invites/join", json={"code": "wrong"}, headers={"X-Forwarded-For": f"192.0.2.{i}"})
        assert response.status_code == 404
    refused = tab.post("/invites/look", json={"code": "wrong"})
    assert refused.status_code == 429 and refused.json()["detail"] == account_routes.TOO_MANY
    assert sharing.invite_limiter.window == 900
    monkeypatch.setattr(sharing, "invite_limiter", accounts.LoginLimiter(per_address=2))
    for _ in range(2):
        assert tab.post("/invites/look", json={"code": "wrong"}).status_code == 404
    assert owner.post("/invites/join", json={"code": "wrong"}).status_code == 429


def test_a_class_at_one_address_can_still_join_after_trying_an_old_code(login):
    owner, _ = login("anne")
    tab, _ = login("bob")
    code = invite(owner, project(owner))
    for person in range(40):
        for _ in range(5):
            sharing.invite_limiter.failed(f"student {person}", "testclient")
    join(tab, code)


def task(tab, pid, video_factory):
    video = video_factory("walkthrough.mp4", ["red", "blue"])
    recording = ok(tab.post(
        "/recordings/import", data={"project_id": pid}, files={"file": (video.name, video.read_bytes(), "video/mp4")}
    ))["id"]
    run = ok(tab.post(f"/recordings/{recording}/runs/manual"))["id"]
    steps = [ok(tab.post(f"/runs/{run}/candidates/manual", json={"timestamp_ms": t}))["id"] for t in (400, 1400)]
    return recording, run, steps


def test_of_people_renaming_at_the_same_moment_one_is_saved_and_the_others_are_told(login, video_factory):
    owner, _ = login("anne")
    pid = project(owner)
    code = invite(owner, pid)
    tabs = [owner, *(login(f"student{i}")[0] for i in range(5))]
    for tab in tabs[1:]:
        join(tab, code)
    recording, run, _steps = task(owner, pid, video_factory)
    for path, field, name in (
        (f"/projects/{pid}", "name", "name {}"),
        (f"/recordings/{recording}", "filename", "name-{}.mp4"),
        (f"/runs/{run}", "name", "name {}"),
    ):
        before = "start.mp4" if field == "filename" else "start"
        ok(owner.patch(path, json={field: before}))
        for _ in range(5):
            gate = Barrier(len(tabs))

            def rename(i):
                gate.wait()
                return tabs[i].patch(path, json={field: name.format(i), f"previous_{field}": before})

            with ThreadPoolExecutor(len(tabs)) as pool:
                answers = list(pool.map(rename, range(len(tabs))))
            saved = [i for i, answer in enumerate(answers) if answer.status_code == 200]
            assert len(saved) == 1 and {a.status_code for a in answers} == {200, 409}, (path, answers)
            kept = name.format(saved[0])
            assert all(f"“{kept}”" in a.json()["detail"] for a in answers if a.status_code == 409)
            ok(owner.patch(path, json={field: before}))


@pytest.mark.parametrize("work, last_part", [
    ("export", "create_export_bundle"), ("duplicate", "duplicate_run_record"), ("candidates/manual", "extract_frame"),
    ("candidates/manual", "_reads_text"),  # the step is saved by then
])
@pytest.mark.parametrize("what", ["projects", "recordings"])
def test_work_in_something_deleted_meanwhile_ends_with_a_clear_answer(
    login, video_factory, monkeypatch, work, last_part, what
):
    owner, _ = login("anne")
    editor, _ = login("bob")
    pid = project(owner)
    join(editor, invite(owner, pid))
    recording, run, steps = task(owner, pid, video_factory)
    ok(owner.post(f"/runs/{run}/candidates/status", json={"candidate_ids": steps, "status": "accepted"}))
    finish = getattr(main, last_part)

    def delete_first(*args, **kwargs):
        ok(owner.delete(f"/{what}/{pid if what == 'projects' else recording}"))
        return finish(*args, **kwargs)

    monkeypatch.setattr(main, last_part, delete_first)
    body = {"timestamp_ms": 900} if work == "candidates/manual" else {}
    answer = editor.post(f"/runs/{run}/{work}", json=body)
    assert (answer.status_code, answer.json()["detail"]) == (404, main.DELETED_MEANWHILE)


@pytest.mark.parametrize("when", ["unpacking", "making a folder", "answering"])
def test_a_project_file_added_to_a_project_deleted_meanwhile_is_not_to_blame(login, video_factory, monkeypatch, when):
    owner, _ = login("anne")
    editor, _ = login("bob")
    pid = project(owner)
    join(editor, invite(owner, pid))
    task(owner, pid, video_factory)
    content = editor.get(f"/projects/{pid}/project-file").content
    place, part = {
        "unpacking": (main.project_file, "probe_video"),
        "making a folder": (main.project_file, "_unpack"),
        "answering": (main, "_start_background_ingest"),
    }[when]
    finish = getattr(place, part)

    def delete_first(*args):
        ok(owner.delete(f"/projects/{pid}"))
        if when == "making a folder":
            raise OSError(errno.EINVAL, "Invalid argument")  # as macOS says it
        return finish(*args)

    monkeypatch.setattr(place, part, delete_first)
    answer = editor.post(f"/projects/{pid}/project-file", files={"file": ("walk.stepthrough.zip", content, "application/zip")})
    assert (answer.status_code, answer.json()["detail"]) == (404, main.DELETED_MEANWHILE)


def test_a_folder_someone_is_still_writing_in_goes_completely(tmp_path, monkeypatch):
    folder = tmp_path / "project"
    (folder / "recordings").mkdir(parents=True)
    delete, passes = shutil.rmtree, []

    def written_in_meanwhile(path, **kwargs):
        passes.append(path)
        delete(path, **kwargs)
        if len(passes) == 1:
            (path / "recordings").mkdir(parents=True)
            (path / "recordings" / "late.png").write_bytes(b"x")

    monkeypatch.setattr(storage.shutil, "rmtree", written_in_meanwhile)
    storage.remove_folder(folder)
    assert not folder.exists() and len(passes) == 2


def test_other_database_errors_stay_errors(login, monkeypatch):
    owner, _ = login("anne")
    pid = project(owner)

    def broken(*_args):
        with database.connect() as conn:
            conn.execute("INSERT INTO projects SELECT * FROM projects WHERE id = ?", (pid,))

    monkeypatch.setattr(main, "list_recordings", broken)
    with pytest.raises(sqlite3.IntegrityError):
        owner.get(f"/projects/{pid}")


def test_editor_can_work_on_every_part_of_the_project(login, video_factory, fake_reader, wait_for_text, monkeypatch):
    owner, _ = login("anne")
    editor, _ = login("bob")
    pid = project(owner)
    join(editor, invite(owner, pid))
    recording, run, steps = task(editor, pid, video_factory)
    path = f"/projects/{pid}"
    scheme = path + "/coding-scheme"
    book = {"file": ("book.csv", b"dimension,tag\npost,video\n", "text/csv")}
    checked = ok(editor.post(scheme + "/import/check", files=book))
    ok(editor.post(scheme + "/import", files=book, data={"seen": checked["seen"]}))
    dim = ok(editor.post(scheme + "/dimensions", json={"name": "Gesture"}))["dimensions"][-1]
    dimension = f"{scheme}/dimensions/{dim['id']}"
    ok(editor.patch(dimension, json={"name": "Action"}))
    tag = ok(editor.post(dimension + "/tags", json={"name": "tap"}))["dimensions"][-1]["tags"][0]
    tag_path = f"{scheme}/tags/{tag['id']}"
    ok(editor.patch(tag_path, json={"name": "click"}))
    ok(editor.post(f"/runs/{run}/tags", json={"candidate_ids": steps, "add": [tag["id"]]}))
    ok(editor.delete(tag_path))
    ok(editor.delete(dimension))
    ok(editor.patch(f"/recordings/{recording}", json={"filename": "new.mp4"}))
    ok(editor.patch(f"/runs/{run}", json={"name": "Task"}))
    ok(editor.patch(f"/candidates/{steps[0]}", json={"title": "Open"}))
    ok(editor.post(f"/runs/{run}/candidates/status", json={"candidate_ids": steps, "status": "accepted"}))
    ok(editor.post(f"/runs/{run}/pathway/merge", json={"source_candidate_id": steps[0], "target_candidate_id": steps[1]}))
    ok(editor.put(f"/runs/{run}/phases", json={"name": "First", "first_step": steps[0], "last_step": steps[1]}))
    ok(editor.put(f"/runs/{run}/phases/all", json={"phases": []}))
    ok(editor.post(f"/runs/{run}/text"))
    wait_for_text(editor, run)
    ok(editor.delete(f"/runs/{run}/text"))
    duplicate = ok(editor.post(f"/runs/{run}/duplicate"))["id"]
    ok(editor.post(f"/runs/{duplicate}/review-from", json={"source_run_id": run}))
    ok(editor.delete(f"/runs/{duplicate}"))
    with ThreadPoolExecutor(2) as pool:
        bundles = list(pool.map(lambda tab: ok(tab.post(f"/runs/{run}/export", json={"mode": "all"})), (owner, editor)))
    assert bundles[0]["id"] != bundles[1]["id"]
    for bundle in bundles:
        assert editor.get(bundle["zip_url"]).status_code == 200
    data = owner.get(path + "/project-file").content
    files = {"file": ("file.stepthrough.zip", data, "application/zip")}
    ok(editor.post(path + "/project-file", files=files))
    copy = ok(editor.post("/projects/project-file", files=files))
    assert (copy["role"], copy["member_count"], copy["can_share"]) == ("owner", 1, True)
    # Keep it queued until the abort request arrives.
    monkeypatch.setattr(main._job_manager(), "start", lambda *args: None)
    queued = ok(editor.post(f"/recordings/{recording}/runs", json={}))["id"]
    ok(editor.post(f"/runs/{queued}/cancel"))
    repository.update_run(queued, status="cancelled")
    ok(editor.delete(f"/recordings/{recording}"))
    assert editor.delete(path).status_code == 403
    ok(owner.delete(path))


def test_stale_text_between_accounts_and_after_leaving(login, video_factory):
    owner, _ = login("anne")
    editor, uid = login("bob")
    pid = project(owner)
    join(editor, invite(owner, pid))
    recording, run, (step, _) = task(owner, pid, video_factory)
    path = f"/projects/{pid}"
    scheme = path + "/coding-scheme"
    dim = ok(owner.post(scheme + "/dimensions", json={"name": "Gesture", "tags": ["tap"]}))["dimensions"][0]
    dimension = f"{scheme}/dimensions/{dim['id']}"
    tag = f"{scheme}/tags/{dim['tags'][0]['id']}"
    edits = [
        (path, "name", "Walkthrough"),
        (f"/recordings/{recording}", "filename", "walkthrough.mp4"),
        (f"/runs/{run}", "name", ""),
        (f"/candidates/{step}", "title", ""),
        (f"/candidates/{step}", "notes", ""),
        (dimension, "name", "Gesture"),
        (dimension, "short_name", ""),
        (dimension, "description", ""),
        (tag, "name", "tap"),
        (tag, "description", ""),
    ]
    for url, field, before in edits:
        suffix = ".mp4" if field == "filename" else ""
        ok(owner.patch(url, json={field: "First" + suffix, "previous_" + field: before}))
        refused = editor.patch(url, json={field: "Second" + suffix, "previous_" + field: before})
        assert refused.status_code == 409, (url, field, refused.text)
    ok(editor.delete(f"{path}/sharing/members/{uid}"))
    for url, field, before in edits:
        suffix = ".mp4" if field == "filename" else ""
        ok(owner.patch(url, json={field: "Solo" + suffix, "previous_" + field: before}))


def queued_run(pid):
    recording = repository.create_recording(
        project_id=pid, filename="film.mp4", slug="film", source_path="film.mp4",
        duration_ms=1000, width=640, height=360, fps=30,
    )
    return repository.create_run(recording["id"], RunSettings())["id"]


@pytest.mark.parametrize("by_date", [False, True])
def test_deletion_hands_over_even_during_an_analysis(login, by_date, caplog):
    caplog.set_level(logging.INFO, logger="stepthrough.accounts")
    owner, uid = login("anne", delete_after="2030-01-01")
    admin, _ = login("admin", tags=["admin"])
    first, a = login("bob")
    second, b = login("chris")
    _, disabled = login("off")
    _, group = login("group", tags=["shared"])
    _, guest = login("guest", tags=["visitor"], delete_after="2031-01-01")
    kept = project(owner, "Kept")
    lost = project(owner, "Lost")
    together = project(owner, "Co-owned")
    repository.update_user(disabled, is_disabled=True)
    for pid in (kept, lost):
        for member in (disabled, group, guest, "tag:class"):
            repository.set_project_member(pid, member, "editor")
    repository.set_project_member(lost, a, "viewer")
    repository.set_project_member(together, b, "owner")
    repository.set_project_member(together, a, "editor")
    repository.set_project_member(kept, a, "editor")
    repository.set_project_member(kept, b, "editor")
    queued_run(kept)
    busy = queued_run(lost)
    url = f"/admin/users/{uid}"
    refused = admin.delete(url)
    assert refused.status_code == 409 and "Lost" in refused.text and "Kept" not in refused.text
    assert ok(first.get(f"/projects/{kept}"))["project"]["role"] == "editor"
    repository.update_run(busy, status="completed")
    if by_date:
        assert delete_expired_accounts(date(2030, 1, 1)) == ["anne"]
    else:
        assert ok(admin.delete(url)) == {"deleted_projects": ["Lost"]}
    assert ok(first.get(f"/projects/{kept}"))["project"]["role"] == "owner"
    assert ok(second.get(f"/projects/{kept}"))["project"]["role"] == "editor"
    assert ok(first.get(f"/projects/{together}"))["project"]["role"] == "editor"
    assert admin.get(f"/projects/{lost}").status_code == 404
    assert any(kept in r.getMessage() and a in r.getMessage() for r in caplog.records if r.name == "stepthrough.accounts")


def test_transfer_keeps_the_higher_role(login):
    owner, _ = login("anne")
    _, a = login("bob")
    _, b = login("chris")
    roles = ["viewer", "editor", "owner"]
    expected = {}
    for source in roles:
        for target in roles:
            pid = project(owner)
            repository.set_project_member(pid, a, source)
            repository.set_project_member(pid, b, target)
            expected[pid] = max(source, target, key=roles.index)
    assert repository.transfer_projects(a, b) == 9
    for pid, role in expected.items():
        assert repository.project_member_roles(pid, (b,)) == {role}
        assert not repository.project_member_roles(pid, (a,))


def test_migrate_old_members_twice(client):
    pid = project(client)
    repository.set_project_member(pid, "tag:class", "viewer")
    before = repository.list_project_members(pid)
    with database.connect() as conn:
        conn.executescript("""
            ALTER TABLE project_members RENAME TO original;
            CREATE TABLE project_members (
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                member TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'viewer')),
                created_at TEXT NOT NULL,
                PRIMARY KEY (project_id, member)
            );
            INSERT INTO project_members SELECT * FROM original;
            DROP TABLE original;
            CREATE INDEX idx_project_members_member ON project_members(member);
        """)
    database.init_db()
    assert repository.list_project_members(pid) == before
    repository.set_project_member(pid, "tag:team", "editor")
    after = repository.list_project_members(pid)
    database.init_db()
    assert repository.list_project_members(pid) == after
    with database.connect() as conn:
        assert [r["name"] for r in conn.execute("PRAGMA index_info(idx_project_members_member)")] == ["member"]
    ok(client.delete(f"/projects/{pid}"))
    assert repository.list_project_members(pid) == []


def test_listing_projects_batches_memberships(login, monkeypatch):
    owner, _ = login("anne")
    editor, uid = login("bob")
    first = project(owner)
    repository.set_project_member(first, uid, "editor")
    queries = []
    original = database.get_connection

    def trace():
        conn = original()
        conn.set_trace_callback(queries.append)
        return conn

    def list_queries():
        queries.clear()
        rows = ok(editor.get("/projects"))
        return rows, sum(sql.lstrip().upper().startswith("SELECT") for sql in queries)

    monkeypatch.setattr(database, "get_connection", trace)
    _, count = list_queries()
    for _ in range(5):
        project(editor)
    rows, again = list_queries()
    assert len(rows) == 6 and again == count
    for row in rows:
        assert row["member_count"] == (2 if row["id"] == first else 1)
        assert row["can_share"] == (row["id"] != first)


def test_invites_go_with_the_project_or_reset(login):
    owner, _ = login("anne")
    pid = project(owner)
    code = invite(owner, pid)
    ok(owner.delete(f"/projects/{pid}"))
    assert owner.post("/invites/look", json={"code": code}).status_code == 404
    code = invite(owner, project(owner))
    database.reset_db()
    assert owner.post("/invites/look", json={"code": code}).status_code == 404


def test_removing_someone_ends_the_code_they_know(login):
    owner, _ = login("anne")
    editor, b = login("bob")
    pid = project(owner)
    people = f"/projects/{pid}/sharing"
    code = invite(owner, pid)
    join(editor, code)
    ok(owner.delete(f"{people}/members/{b}"))
    assert ok(owner.get(people))["invite"] is None
    assert editor.post("/invites/join", json={"code": code}).status_code == 404
    # Someone who leaves by themselves may come back while the code is open.
    code = invite(owner, pid)
    join(editor, code)
    ok(editor.delete(f"{people}/members/{b}"))
    assert ok(owner.get(people))["invite"]["code"] == code
    assert join(editor, code)["role"] == "editor"


def test_list_leaves_out_a_project_lost_while_listing(login, monkeypatch):
    owner, _ = login("anne")
    editor, b = login("bob")
    lost, kept = project(owner, "Lost"), project(owner, "Kept")
    for pid in (lost, kept):
        join(editor, invite(owner, pid))
    looked_up = main.list_projects

    def removed_meanwhile(members):
        rows = looked_up(members)
        ok(owner.delete(f"/projects/{lost}/sharing/members/{b}"))
        return rows

    monkeypatch.setattr(main, "list_projects", removed_meanwhile)
    assert [item["id"] for item in ok(editor.get("/projects"))] == [kept]


def test_people_choose_the_name_others_see(login, caplog):
    caplog.set_level(logging.INFO, logger="stepthrough.accounts")
    owner, _ = login("anne@example.org")
    editor, b = login("bob", display_name="Bob")
    pid = project(owner)
    code = invite(owner, pid)
    seen = lambda: ok(editor.post("/invites/look", json={"code": code}))["invited_by"]
    assert seen() == "anne@example.org"
    assert ok(owner.patch("/me", json={"display_name": "  Anne   A. "}))["display_name"] == "Anne A."
    assert seen() == "Anne A." and ok(owner.get("/auth/session"))["user"]["display_name"] == "Anne A."
    join(editor, code)
    ok(editor.patch("/me", json={"display_name": "Bobby"}))
    assert [m["name"] for m in ok(owner.get(f"/projects/{pid}/sharing"))["members"]] == ["Anne A.", "Bobby"]
    # Empty takes it away again; what the account signs in with never changes.
    for empty in ("  ", None):
        ok(editor.patch("/me", json={"display_name": "Bobby"}))
        answer = ok(editor.patch("/me", json={"display_name": empty}))
        assert answer["display_name"] is None and answer["name"] == "bob" and answer["id"] == b
    assert editor.patch("/me", json={"display_name": "x" * 201}).status_code == 422
    assert editor.patch("/me", json={}).status_code == 422
    assert "Anne A." not in caplog.text


@pytest.mark.parametrize("tag", ["shared", "visitor"])
def test_a_shared_account_keeps_its_name(login, tag):
    tab, _ = login("class", tags=[tag])
    assert tab.patch("/me", json={"display_name": "Mine"}).status_code == 403
    assert ok(tab.get("/auth/session"))["user"]["display_name"] is None


def test_no_name_to_choose_without_logins(client):
    assert client.patch("/me", json={"display_name": "Someone"}).status_code == 400


def check_closed(owner, pid, tab, code):
    assert ok(owner.get(f"/projects/{pid}/sharing"))["invite"] is None
    for endpoint in ("look", "join"):
        response = tab.post(f"/invites/{endpoint}", json={"code": code})
        assert response.status_code == 404 and response.json()["detail"] == INVALID


@pytest.mark.parametrize("end, hours, expected", [
    ("2030-05-03", 168, "2030-05-03T00:00:00+00:00"),
    ("2030-05-03", 24, "2030-05-02T12:00:00.123456+00:00"),
    ("2031-01-01", 168, "2030-05-08T12:00:00.123456+00:00"),
    (None, 168, "2030-05-08T12:00:00.123456+00:00"),
])
def test_invite_ends_with_its_maker(login, monkeypatch, end, hours, expected):
    monkeypatch.setattr(sharing, "utc_now", lambda: "2030-05-01T12:00:00.123456+00:00")
    owner, uid = login("anne", delete_after=end)
    tab, _ = login("bob")
    admin, _ = login("admin", tags=["admin"])
    pid = project(owner)
    path = f"/projects/{pid}/sharing"
    made = ok(owner.put(path + "/invite", json={"expires_in_hours": hours}))["invite"]
    assert made["expires_at"] == expected
    for changed in ("2032-01-01", None):
        ok(admin.patch(f"/admin/users/{uid}", json={"delete_after": changed}))
        assert ok(owner.get(path))["invite"] == made
        assert ok(tab.post("/invites/look", json={"code": made["code"]}))["expires_at"] == expected


def test_changing_the_makers_end_date(login, monkeypatch):
    monkeypatch.setattr(sharing, "utc_now", lambda: "2030-05-01T12:00:00.123456+00:00")
    owner, uid = login("anne", delete_after="2030-06-01")
    admin, _ = login("admin", tags=["admin"])
    tab, _ = login("bob")
    pid = project(owner)
    path = f"/projects/{pid}/sharing"
    url = f"/admin/users/{uid}"
    code = invite(owner, pid)
    original = ok(owner.get(path))["invite"]
    ok(admin.patch(url, json={"delete_after": "2030-05-03"}))
    midnight = "2030-05-03T00:00:00+00:00"
    monkeypatch.setattr(sharing, "utc_now", lambda: "2030-05-02T23:59:59.999999+00:00")
    assert ok(owner.get(path))["invite"]["expires_at"] == midnight
    assert ok(tab.post("/invites/look", json={"code": code}))["expires_at"] == midnight
    monkeypatch.setattr(sharing, "utc_now", lambda: midnight)
    check_closed(owner, pid, tab, code)
    ok(admin.patch(url, json={"delete_after": "2030-05-02"}))
    check_closed(owner, pid, tab, code)
    ok(admin.patch(url, json={"delete_after": None}))
    assert ok(owner.get(path))["invite"] == original
    assert join(tab, code)["role"] == "editor"


def test_only_the_makers_end_date_limits_the_code(login, monkeypatch):
    monkeypatch.setattr(sharing, "utc_now", lambda: "2030-05-01T12:00:00.123456+00:00")
    owner, _ = login("anne")
    other, uid = login("bob", delete_after="2030-05-02")
    editor, _ = login("chris", delete_after="2030-05-03")
    pid = project(owner)
    path = f"/projects/{pid}/sharing"
    repository.set_project_member(pid, uid, "owner")
    code = invite(owner, pid)
    expires = "2030-05-08T12:00:00.123456+00:00"
    assert ok(other.get(path))["invite"]["expires_at"] == expires
    monkeypatch.setattr(sharing, "utc_now", lambda: "2030-05-02T00:00:00+00:00")
    refused = other.put(path + "/invite", json={})
    assert refused.status_code == 409
    assert refused.json()["detail"] == "Your account has reached its end date, so a code would not work."
    assert ok(editor.post("/invites/look", json={"code": code}))["expires_at"] == expires
    assert join(editor, code)["role"] == "editor"
    assert ok(owner.get(path))["invite"] == {"code": code, "expires_at": expires}


@pytest.mark.parametrize("change", ["deleted", "disabled", "editor", "left", "shared", "visitor"])
def test_maker_can_no_longer_share(login, change):
    owner, _ = login("anne")
    maker, uid = login("bob")
    admin, _ = login("admin", tags=["admin"])
    tab, _ = login("chris")
    pid = project(owner)
    repository.set_project_member(pid, uid, "owner")
    code = invite(maker, pid)
    url = f"/admin/users/{uid}"
    member = f"/projects/{pid}/sharing/members/{uid}"
    if change == "deleted":
        ok(admin.delete(url))
    elif change == "disabled":
        ok(admin.patch(url, json={"is_disabled": True}))
    elif change == "editor":
        ok(owner.patch(member, json={"role": "editor"}))
    elif change == "left":
        ok(maker.delete(member))
    else:
        ok(admin.patch(url, json={"tags": [change]}))
    check_closed(owner, pid, tab, code)
    if change == "disabled":
        ok(admin.patch(url, json={"is_disabled": False}))
        assert join(tab, code)["role"] == "editor"


@pytest.mark.parametrize("tag", ["admin", "team"])
def test_maker_loses_the_tag_that_made_them_an_owner(login, monkeypatch, tag):
    owner, _ = login("anne")
    maker, uid = login("bob", tags=[tag])
    admin, _ = login("admin", tags=["admin"])
    tab, _ = login("chris")
    pid = project(owner)
    if tag == "team":
        repository.set_project_member(pid, "tag:team", "owner")
    code = invite(maker, pid)
    ok(tab.post("/invites/look", json={"code": code}))
    ok(admin.patch(f"/admin/users/{uid}", json={"tags": []}))
    monkeypatch.setattr(sharing, "invite_limiter", accounts.LoginLimiter(per_name=2))
    check_closed(owner, pid, tab, code)
    assert tab.post("/invites/look", json={"code": code}).status_code == 429
