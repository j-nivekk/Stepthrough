"""Shared accounts: many browsers signed in to one account at once (see app/live.py)."""

from __future__ import annotations

import random
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from io import BytesIO
from threading import Barrier, Event
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from app import account_routes, accounts, database, export_cleanup, live, main
from app.user_admin import create_account

PASSWORD = "test shared account password"


def browser_headers(name: str) -> dict[str, str]:
    return {live.CLIENT_HEADER: name}


def ok(response):
    assert response.status_code in (200, 204), response.text
    return response.json() if response.status_code == 200 else None


@pytest.fixture()
def logins(client, monkeypatch):
    monkeypatch.setattr(main.app.state, "auth_mode", "password")
    monkeypatch.setattr(accounts, "PASSWORD_ITERATIONS", 1000)
    monkeypatch.setattr(account_routes, "login_limiter", accounts.LoginLimiter())
    opened: list[TestClient] = []

    def log_in(name: str, browser: str, *, first: bool = False) -> TestClient:
        tab = client if first else TestClient(main.app)
        if not first:
            opened.append(tab)
        tab.headers.update(browser_headers(browser))
        ok(tab.post("/auth/login", json={"name": name, "password": PASSWORD}))
        return tab

    try:
        yield log_in
    finally:
        for tab in opened:
            tab.close()


@pytest.fixture()
def group(logins):
    """Two browsers, A and B, both signed in to the shared account ``group``."""
    create_account("group", tags=["shared"], password=PASSWORD)
    return logins("group", "browser-a", first=True), logins("group", "browser-b")


def start(tab: TestClient) -> dict:
    """Where a browser begins: the current change number and epoch."""
    return ok(tab.get("/me/live"))


def changes(tab: TestClient, since: dict, wait: float = 0) -> dict:
    return ok(tab.get("/me/live", params={"after": since["seq"], "epoch": since["epoch"], "wait": wait}))


def kinds(feed: dict) -> list[str]:
    return [event["kind"] for event in feed["events"] if event["kind"] != "state"]


def a_task(tab: TestClient, video_factory, steps: int = 2) -> tuple[str, str, str, list[str]]:
    """A project with one recording and a task with ``steps`` steps added by hand."""
    project_id = ok(tab.post("/projects", json={"name": "Group project"}))["id"]
    video = video_factory("walkthrough.mp4", ["red", "blue", "green"])
    recording_id = ok(tab.post(
        "/recordings/import", data={"project_id": project_id}, files={"file": (video.name, video.read_bytes(), "video/mp4")}
    ))["id"]
    run_id = ok(tab.post(f"/recordings/{recording_id}/runs/manual"))["id"]
    step_ids = [ok(tab.post(f"/runs/{run_id}/candidates/manual", json={"timestamp_ms": 400 + 900 * i}))["id"] for i in range(steps)]
    return project_id, recording_id, run_id, step_ids


def test_every_change_reaches_the_other_browsers(group, video_factory):
    a, b = group
    since = start(b)
    assert since["reset"] and since["events"] == []

    project_id = ok(a.post("/projects", json={"name": "Shared project"}))["id"]
    feed = changes(b, since)
    assert kinds(feed) == ["projects"]
    assert feed["events"][0]["project_id"] == project_id and feed["events"][0]["by"] == "browser-a"
    assert project_id in {project["id"] for project in ok(b.get("/projects"))}

    since = feed
    video = video_factory("walkthrough.mp4", ["red", "blue"])
    recording_id = ok(a.post(
        "/recordings/import", data={"project_id": project_id}, files={"file": (video.name, video.read_bytes(), "video/mp4")}
    ))["id"]
    run_id = ok(b.post(f"/recordings/{recording_id}/runs/manual"))["id"]
    step = ok(a.post(f"/runs/{run_id}/candidates/manual", json={"timestamp_ms": 500}))
    ok(b.patch(f"/candidates/{step['id']}", json={"status": "accepted", "title": "Home"}))
    feed = changes(a, since)
    assert kinds(feed) == ["project", "recording", "run", "candidate"]
    candidate_event = feed["events"][-1]
    assert candidate_event["by"] == "browser-b" and candidate_event["run_id"] == run_id
    assert candidate_event["candidate"]["status"] == "accepted" and candidate_event["candidate"]["title"] == "Home"

    since = feed
    ok(a.patch(f"/projects/{project_id}", json={"name": "Renamed", "previous_name": "Shared project"}))
    ok(a.post(f"/runs/{run_id}/export", json={"mode": "auto"}))
    ok(b.delete(f"/projects/{project_id}"))
    assert kinds(changes(a, since)) == ["projects", "run", "project_deleted"]


def test_a_waiting_browser_hears_of_a_change_at_once(group):
    a, b = group
    since = start(b)
    with ThreadPoolExecutor(1) as pool:
        began = time.monotonic()
        waiting = pool.submit(changes, b, since, 10)
        time.sleep(0.5)
        assert not waiting.done(), "the long poll answered without a change"
        ok(a.post("/projects", json={"name": "Now"}))
        feed = waiting.result(timeout=5)
    assert kinds(feed) == ["projects"]
    assert time.monotonic() - began < 3


def test_a_browser_that_missed_too_much_loads_everything_again(group, monkeypatch):
    a, b = group
    since = start(b)
    monkeypatch.setattr(live, "KEEP_EVENTS", 3)
    main._live()._feeds.clear()  # feeds made from now on keep 3 events
    since = start(b)
    for number in range(5):
        ok(a.post("/projects", json={"name": f"Project {number}"}))
    assert changes(b, since)["reset"]
    assert changes(b, {**since, "epoch": "an earlier server"})["reset"]


def test_text_saved_meanwhile_is_not_written_over(group, video_factory):
    a, b = group
    _project, _recording, _run, (step_id, _other) = a_task(a, video_factory)
    ok(a.patch(f"/candidates/{step_id}", json={"notes": "A's notes", "previous_notes": ""}))
    refused = b.patch(f"/candidates/{step_id}", json={"notes": "B's notes", "previous_notes": ""})
    assert refused.status_code == 409 and "another browser" in refused.json()["detail"]
    assert ok(b.get(f"/runs/{_run}"))["candidates"][0]["notes"] == "A's notes"
    # from the text it was given, B's change goes through; decisions and screen choices are simply the latest
    ok(b.patch(f"/candidates/{step_id}", json={"notes": "B's notes", "previous_notes": "A's notes"}))
    ok(a.patch(f"/candidates/{step_id}", json={"status": "rejected"}))
    ok(b.patch(f"/candidates/{step_id}", json={"status": "accepted"}))
    step = ok(b.get(f"/runs/{_run}"))["candidates"][0]
    assert (step["notes"], step["status"]) == ("B's notes", "accepted")


def test_a_step_added_by_hand_does_not_undo_a_decision_made_meanwhile(group, video_factory, monkeypatch):
    a, b = group
    _project, _recording, run_id, (first, _second) = a_task(a, video_factory)
    extracting, finish = Event(), Event()
    extract = main.extract_frame

    def slow_extract(*args, **kwargs):
        extracting.set()
        assert finish.wait(10), "the test did not let the step be added"
        return extract(*args, **kwargs)

    monkeypatch.setattr(main, "extract_frame", slow_extract)
    with ThreadPoolExecutor(2) as pool:
        adding = pool.submit(a.post, f"/runs/{run_id}/candidates/manual", json={"timestamp_ms": 1800})
        assert extracting.wait(10)
        since = start(b)
        busy = changes(b, {**since, "seq": since["seq"] - 1})["busy"]
        assert [entry["label"] for entry in busy] == ["adding a step by hand to this task"] and busy[0]["run_id"] == run_id
        deciding = pool.submit(b.patch, f"/candidates/{first}", json={"status": "accepted"})
        time.sleep(0.4)
        assert not deciding.done(), "the decision did not wait for the step being added"
        finish.set()
        ok(adding.result(timeout=10))
        ok(deciding.result(timeout=10))
    steps = ok(b.get(f"/runs/{run_id}"))["candidates"]
    assert len(steps) == 3
    assert next(step for step in steps if step["id"] == first)["status"] == "accepted"
    assert start(b)["busy"] == []


def test_presence_shows_what_another_browser_is_doing_until_it_goes(group, monkeypatch):
    a, b = group
    clock = [1000.0]
    monkeypatch.setattr(live, "monotonic", lambda: clock[0])
    editing = {"kind": "editing", "run_id": "run-1", "candidate_id": "step-1"}
    ok(a.put("/me/presence", json={"targets": [editing, {"kind": "made up"}]}))
    seen = start(b)["presence"]
    assert [entry["client"] for entry in seen] == ["browser-a"]
    assert seen[0]["targets"][0] == {**editing, "since": seen[0]["targets"][0]["since"]}
    # a second browser on the same step comes later: the first keeps it
    clock[0] += 5
    ok(b.put("/me/presence", json={"targets": [editing]}))
    claims = {entry["client"]: entry["targets"][0]["since"] for entry in start(a)["presence"]}
    assert claims["browser-a"] < claims["browser-b"]
    # browser A stops saying so (a closed tab): gone after the time presence lasts
    clock[0] += live.PRESENCE_SECONDS + 1
    ok(b.put("/me/presence", json={"targets": [editing]}))
    assert [entry["client"] for entry in start(b)["presence"]] == ["browser-b"]
    ok(b.put("/me/presence", json={"targets": []}))
    assert start(a)["presence"] == []


def test_several_steps_change_in_one_go(group, video_factory):
    a, b = group
    _project, _recording, run_id, steps = a_task(a, video_factory, steps=3)
    since = start(b)
    ok(a.post(f"/runs/{run_id}/candidates/status", json={"candidate_ids": steps, "status": "accepted"}))
    assert kinds(changes(b, since)) == ["run"]
    assert {step["status"] for step in ok(b.get(f"/runs/{run_id}"))["candidates"]} == {"accepted"}
    assert a.post(f"/runs/{run_id}/candidates/status", json={"candidate_ids": ["not-a-step"], "status": "rejected"}).status_code == 422


def test_two_exports_at_once_are_both_downloadable(group, video_factory, monkeypatch):
    a, b = group
    _project, _recording, run_id, _steps = a_task(a, video_factory)
    with ThreadPoolExecutor(2) as pool:
        first, second = pool.map(lambda tab: ok(tab.post(f"/runs/{run_id}/export", json={"mode": "all"})), (a, b))
    assert first["id"] != second["id"]
    for bundle in (first, second):
        download = b.get(bundle["zip_url"])
        assert download.status_code == 200
        with ZipFile(BytesIO(download.content)) as archive:
            assert "steps.json" in archive.namelist()

    # Once the grace period is over, only the latest is kept.
    latest = ok(a.get(f"/runs/{run_id}"))["export_bundle"]["id"]
    older = first if second["id"] == latest else second
    monkeypatch.setattr(export_cleanup, "EXPORT_GRACE", timedelta(0))
    assert export_cleanup.clear_old_exports()[0] == 1
    assert b.get(older["zip_url"]).status_code == 404
    assert b.get(f"/exports/{latest}/download").status_code == 200


def test_renaming_from_a_name_changed_meanwhile_is_refused(group, video_factory):
    a, b = group
    project_id, recording_id, run_id, _steps = a_task(a, video_factory)
    ok(a.patch(f"/projects/{project_id}", json={"name": "A's name", "previous_name": "Group project"}))
    stale = b.patch(f"/projects/{project_id}", json={"name": "B's name", "previous_name": "Group project"})
    assert stale.status_code == 409 and "A's name" in stale.json()["detail"]
    ok(a.patch(f"/recordings/{recording_id}", json={"filename": "renamed.mp4", "previous_filename": "walkthrough.mp4"}))
    assert b.patch(f"/recordings/{recording_id}", json={"filename": "b.mp4", "previous_filename": "walkthrough.mp4"}).status_code == 409
    # a run without a name is shown by its number; "" says that is what the browser saw
    ok(a.patch(f"/runs/{run_id}", json={"name": "A's run", "previous_name": ""}))
    stale = b.patch(f"/runs/{run_id}", json={"name": "B's run", "previous_name": ""})
    assert stale.status_code == 409 and "A's run" in stale.json()["detail"]
    ok(a.patch(f"/runs/{run_id}", json={"name": "", "previous_name": "A's run"}))
    stale = b.patch(f"/runs/{run_id}", json={"name": "B's run", "previous_name": "A's run"})
    assert stale.status_code == 409 and "run #1 again" in stale.json()["detail"]


def test_regular_accounts_keep_working_as_before(logins, video_factory):
    create_account("ordinary", password=PASSWORD)
    tab = logins("ordinary", "browser-a", first=True)
    assert tab.get("/me/live").status_code == 403
    assert tab.put("/me/presence", json={"targets": []}).status_code == 403
    project_id, _recording, run_id, (step_id, _other) = a_task(tab, video_factory)
    ok(tab.patch(f"/candidates/{step_id}", json={"notes": "mine", "previous_notes": "something else"}))
    assert ok(tab.patch(f"/projects/{project_id}", json={"name": "Changed", "previous_name": "stale"}))["name"] == "Changed"
    assert main._live()._feeds == {}  # nothing is announced for accounts that are not shared
    ok(tab.post(f"/runs/{run_id}/candidates/status", json={"candidate_ids": [step_id], "status": "rejected"}))


def test_an_administrator_cannot_be_shared(logins):
    admin, _link = create_account("admin", tags=["admin"], password=PASSWORD)
    ordinary, _link = create_account("ordinary", password=PASSWORD)
    tab = logins("admin", "browser-a", first=True)
    forbidden = {"tags": ["shared", "admin"]}
    assert tab.post("/admin/users", json={"name": "mixed", **forbidden}).status_code == 422
    assert tab.patch(f"/admin/users/{admin['id']}", json=forbidden).status_code == 422
    assert tab.patch(f"/admin/users/{ordinary['id']}", json=forbidden).status_code == 422
    assert tab.get("/me/live").status_code == 403


def test_nobody_changes_the_password_for_the_whole_group(group, logins):
    a, b = group
    refused = a.post("/me/password", json={"current_password": PASSWORD, "new_password": "a brand new passphrase"})
    assert refused.status_code == 403
    assert "administrator" in refused.json()["detail"]
    assert b.get("/me").status_code == 200  # nobody was logged out
    logins("group", "browser-c")  # and the password is the same


def test_the_feed_says_how_far_to_spread_reloads(group, logins):
    a, _b = group
    assert start(a)["pace"] == {"spread_ms": 1500}
    create_account("admin", tags=["admin"], password=PASSWORD)
    ok(logins("admin", "browser-admin").patch("/admin/server-settings", json={"live_spread_seconds": 4}))
    assert start(a)["pace"] == {"spread_ms": 4000}


def test_the_hub_shows_busy_work_only_while_it_runs():
    hub = live.LiveHub()
    with hub.busy({"group"}, {"run_id": "run-1", "label": "merging two screens"}):
        assert [entry["label"] for entry in hub.snapshot("group", None)["busy"]] == ["merging two screens"]
    assert hub.snapshot("group", None)["busy"] == []
    with hub.busy(set(), {"run_id": "run-1", "label": "nobody to tell"}):
        assert hub._feeds == {"group": hub._feeds["group"]}


def test_presence_keeps_to_what_the_app_shows():
    targets = live.clean_targets([
        {"kind": "uploading", "project_id": "p", "name": "a.mp4", "progress": 3},
        {"kind": "editing", "run_id": "r"},
        {"kind": "editing_scheme", "project_id": "p" * 80, "item_id": "i" * 80, "extra": "dropped"},
        {"kind": "editing_scheme", "project_id": "p"},
        {"kind": "editing_scheme", "project_id": 123, "item_id": "i"},
        {"kind": "importing_project", "name": "p.stepthrough.zip", "progress": 0.456, "project_id": "ignored"},
        {"kind": "importing_project"},
        "nonsense",
    ])
    assert targets == [
        {"kind": "uploading", "project_id": "p", "name": "a.mp4", "progress": 1.0},
        {"kind": "editing_scheme", "project_id": "p" * 64, "item_id": "i" * 64},
        {"kind": "importing_project", "name": "p.stepthrough.zip", "progress": 0.46},
    ]


def test_coding_scheme_text_saved_meanwhile_is_not_written_over(group, logins):
    a, b = group
    project_id = ok(a.post("/projects", json={"name": "Shared scheme"}))["id"]
    scheme = ok(
        a.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Type", "description": "Original", "multiple": True, "tags": ["reel", "story"]},
        )
    )
    dim = scheme["dimensions"][0]
    tag = dim["tags"][0]

    # Browser A renames dimension and tag; Browser B with stale previous_name is refused.
    ok(a.patch(f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}", json={"name": "Format", "previous_name": "Type"}))
    refused_dim = b.patch(
        f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
        json={"name": "Kind", "previous_name": "Type"},
    )
    assert refused_dim.status_code == 409
    assert refused_dim.json()["detail"] == "This dimension was renamed to “Format” in another browser meanwhile."

    ok(a.patch(f"/projects/{project_id}/coding-scheme/tags/{tag['id']}", json={"name": "short", "previous_name": "reel"}))
    refused_tag = b.patch(
        f"/projects/{project_id}/coding-scheme/tags/{tag['id']}",
        json={"name": "clip", "previous_name": "reel"},
    )
    assert refused_tag.status_code == 409
    assert refused_tag.json()["detail"] == "This tag was renamed to “short” in another browser meanwhile."

    # Same correction made by both browsers is not refused.
    ok(b.patch(f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}", json={"name": "Format", "previous_name": "Type"}))
    ok(b.patch(f"/projects/{project_id}/coding-scheme/tags/{tag['id']}", json={"name": "short", "previous_name": "reel"}))

    # Stale previous_short_name (including "" for empty) is refused, and nothing of a multi-field request is saved.
    ok(
        a.patch(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
            json={"short_name": "fmt", "previous_short_name": ""},
        )
    )
    refused_short = b.patch(
        f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
        json={
            "name": "Should not save",
            "short_name": "kind",
            "previous_name": "Format",
            "previous_short_name": "",
        },
    )
    assert refused_short.status_code == 409
    assert (
        refused_short.json()["detail"]
        == "The short name of this dimension was changed in another browser meanwhile, so yours was not saved."
    )
    after_short = ok(b.get(f"/projects/{project_id}/coding-scheme"))["dimensions"][0]
    assert (after_short["name"], after_short["short_name"]) == ("Format", "fmt")

    # Same short name edit in both browsers succeeds.
    ok(
        b.patch(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
            json={"short_name": "fmt", "previous_short_name": ""},
        )
    )

    # Stale previous_description (including "" for empty) is refused, and nothing of a multi-field request is saved.
    ok(
        a.patch(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
            json={"description": "A's note", "previous_description": "Original"},
        )
    )
    refused_multi = b.patch(
        f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
        json={
            "name": "Should not save",
            "description": "B's note",
            "multiple": False,
            "previous_name": "Format",
            "previous_description": "Original",
        },
    )
    assert refused_multi.status_code == 409
    assert (
        refused_multi.json()["detail"]
        == "The description of this dimension was changed in another browser meanwhile, so yours was not saved."
    )
    after = ok(b.get(f"/projects/{project_id}/coding-scheme"))["dimensions"][0]
    assert (after["name"], after["description"], after["multiple"]) == ("Format", "A's note", True)

    ok(
        a.patch(
            f"/projects/{project_id}/coding-scheme/tags/{tag['id']}",
            json={"description": "Tag note", "previous_description": ""},
        )
    )
    refused_tag_desc = b.patch(
        f"/projects/{project_id}/coding-scheme/tags/{tag['id']}",
        json={"name": "Should not save", "description": "Other note", "previous_name": "short", "previous_description": ""},
    )
    assert refused_tag_desc.status_code == 409
    assert (
        refused_tag_desc.json()["detail"]
        == "The description of this tag was changed in another browser meanwhile, so yours was not saved."
    )
    tag_after = ok(b.get(f"/projects/{project_id}/coding-scheme"))["dimensions"][0]["tags"][0]
    assert (tag_after["name"], tag_after["description"]) == ("short", "Tag note")

    # Same description correction in both browsers succeeds.
    ok(
        b.patch(
            f"/projects/{project_id}/coding-scheme/tags/{tag['id']}",
            json={"description": "Tag note", "previous_description": ""},
        )
    )

    # A regular (non-shared) account is not refused for stale previous_name or previous_description.
    create_account("ordinary", password=PASSWORD)
    regular = logins("ordinary", "browser-regular")
    reg_project = ok(regular.post("/projects", json={"name": "Solo"}))["id"]
    reg_scheme = ok(
        regular.post(f"/projects/{reg_project}/coding-scheme/dimensions", json={"name": "Solo dim", "tags": ["solo tag"]})
    )
    reg_dim_id = reg_scheme["dimensions"][0]["id"]
    reg_tag_id = reg_scheme["dimensions"][0]["tags"][0]["id"]
    updated_dim = ok(
        regular.patch(
            f"/projects/{reg_project}/coding-scheme/dimensions/{reg_dim_id}",
            json={
                "name": "Renamed dim",
                "short_name": "solo",
                "description": "New",
                "previous_name": "stale",
                "previous_short_name": "stale",
                "previous_description": "stale",
            },
        )
    )
    assert updated_dim["dimensions"][0]["name"] == "Renamed dim"
    assert updated_dim["dimensions"][0]["short_name"] == "solo"
    updated_tag = ok(
        regular.patch(
            f"/projects/{reg_project}/coding-scheme/tags/{reg_tag_id}",
            json={"name": "Renamed tag", "description": "New", "previous_name": "stale", "previous_description": "stale"},
        )
    )
    assert updated_tag["dimensions"][0]["tags"][0]["name"] == "Renamed tag"


def test_coding_scheme_order_delete_guards_and_removed_events(group, video_factory):
    a, b = group
    project_id, _rec, run_id, (step_id, _other) = a_task(a, video_factory)
    scheme = ok(
        a.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Gesture", "tags": ["tap", "swipe", "pinch"]},
        )
    )
    dim = scheme["dimensions"][0]
    tap_id, swipe_id, pinch_id = [t["id"] for t in dim["tags"]]

    # Browser B adds a tag while Browser A moves "pinch" to the start using the order A saw.
    with_fourth = ok(a.post(f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}/tags", json={"name": "hold"}))
    hold_id = with_fourth["dimensions"][0]["tags"][3]["id"]
    reordered = ok(
        b.patch(
            f"/projects/{project_id}/coding-scheme/tags/{pinch_id}",
            json={"position": 0, "previous_order": [tap_id, swipe_id, pinch_id]},
        )
    )
    assert [t["id"] for t in reordered["dimensions"][0]["tags"]] == [pinch_id, tap_id, swipe_id, hold_id]

    # Browser A still holds the old order (relative order of known ids changed) -> refused with 409.
    stale_move = a.patch(
        f"/projects/{project_id}/coding-scheme/tags/{swipe_id}",
        json={"position": 0, "previous_order": [tap_id, swipe_id, pinch_id]},
    )
    assert stale_move.status_code == 409
    assert stale_move.json()["detail"] == "The order was changed in another browser meanwhile, so it was left as it is."

    # Browser A tags a step; Browser B tries to delete that tag thinking it has 0 uses -> 409.
    ok(a.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_id], "add": [tap_id]}))
    refused_tag_del = b.delete(f"/projects/{project_id}/coding-scheme/tags/{tap_id}", params={"seen_uses": 0})
    assert refused_tag_del.status_code == 409
    assert refused_tag_del.json()["detail"] == "“tap” is on 1 step by now, so it was not deleted."

    # Deleting a tag and deleting a dimension each announce coding_scheme with removed=True.
    since = start(b)
    ok(a.delete(f"/projects/{project_id}/coding-scheme/tags/{tap_id}", params={"seen_uses": 1}))
    ok(a.delete(f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}", params={"seen_tags": 3, "seen_uses": 0}))
    events = [event for event in changes(b, since)["events"] if event["kind"] != "state"]
    assert [event["kind"] for event in events] == ["coding_scheme", "coding_scheme"]
    assert all(event.get("removed") is True for event in events)


def test_importing_a_project_file_into_a_project_announces_coding_scheme(group, video_factory):
    a, b = group
    source_id, _rec, _run, _steps = a_task(a, video_factory, steps=1)
    ok(a.post(f"/projects/{source_id}/coding-scheme/dimensions", json={"name": "Post", "tags": ["reel"]}))
    data = a.get(f"/projects/{source_id}/project-file").content

    target_id = ok(a.post("/projects", json={"name": "Target project"}))["id"]
    since = start(b)
    ok(
        a.post(
            f"/projects/{target_id}/project-file",
            files={"file": ("source.stepthrough.zip", data, "application/zip")},
        )
    )
    feed = changes(b, since)
    assert kinds(feed) == ["project", "coding_scheme"]
    scheme_event = [e for e in feed["events"] if e["kind"] == "coding_scheme"][0]
    assert scheme_event["project_id"] == target_id and scheme_event["by"] == "browser-a"


def test_concurrent_browsers_adding_same_tag_and_tagging_same_step(group, video_factory):
    a, b = group
    project_id, _rec, run_id, (step_id, _other) = a_task(a, video_factory)
    ok(a.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Dim A", "multiple": True, "tags": ["a1"]}))
    ok(a.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Dim B", "multiple": True, "tags": ["b1"]}))
    scheme = ok(
        a.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Single", "multiple": False, "tags": ["s1", "s2"]},
        )
    )
    dim_a, dim_b, dim_single = scheme["dimensions"]

    # Two browsers add the same tag name at the same moment: one 200, one 409, one tag in the end.
    barrier = Barrier(2)

    def add_same_tag(tab: TestClient) -> int:
        barrier.wait(timeout=5)
        return tab.post(f"/projects/{project_id}/coding-scheme/dimensions/{dim_a['id']}/tags", json={"name": "Duplicate"}).status_code

    with ThreadPoolExecutor(2) as pool:
        statuses = sorted(pool.map(add_same_tag, (a, b)))
    assert statuses == [200, 409]
    names = [t["name"] for t in ok(a.get(f"/projects/{project_id}/coding-scheme"))["dimensions"][0]["tags"]]
    assert names.count("Duplicate") == 1

    # Two browsers tag the same step at once with tags of two dimensions: both stay.
    tag_a1 = dim_a["tags"][0]["id"]
    tag_b1 = dim_b["tags"][0]["id"]
    barrier2 = Barrier(2)

    def tag_step(args: tuple[TestClient, str]) -> int:
        tab, tag_id = args
        barrier2.wait(timeout=5)
        return tab.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_id], "add": [tag_id]}).status_code

    with ThreadPoolExecutor(2) as pool:
        assert list(pool.map(tag_step, ((a, tag_a1), (b, tag_b1)))) == [200, 200]
    step_tags = ok(a.get(f"/runs/{run_id}"))["candidates"][0]["tags"]
    assert {tag_a1, tag_b1} <= set(step_tags)

    # Two browsers tag the same step at once in a single-tag dimension: exactly one stays.
    tag_s1, tag_s2 = [t["id"] for t in dim_single["tags"]]
    barrier3 = Barrier(2)

    def tag_single(args: tuple[TestClient, str]) -> int:
        tab, tag_id = args
        barrier3.wait(timeout=5)
        return tab.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_id], "add": [tag_id]}).status_code

    with ThreadPoolExecutor(2) as pool:
        assert list(pool.map(tag_single, ((a, tag_s1), (b, tag_s2)))) == [200, 200]
    final_tags = set(ok(a.get(f"/runs/{run_id}"))["candidates"][0]["tags"])
    assert len(final_tags & {tag_s1, tag_s2}) == 1


def test_many_browsers_editing_and_tagging_at_random_keep_invariants(logins, video_factory):
    create_account("busy-group", tags=["shared"], password=PASSWORD)
    tabs = [logins("busy-group", f"browser-{i}", first=(i == 0)) for i in range(8)]
    project_id, _rec, run_id, step_ids = a_task(tabs[0], video_factory, steps=3)
    ok(
        tabs[0].post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Multi", "multiple": True, "tags": ["m1", "m2", "m3", "m4"]},
        )
    )
    ok(
        tabs[0].post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Single", "multiple": False, "tags": ["s1", "s2", "s3"]},
        )
    )

    deadline = time.monotonic() + 0.5
    unexpected: list[tuple[str, int, str]] = []

    def worker(index: int) -> None:
        rng = random.Random(100 + index)
        tab = tabs[index]
        counter = 0
        while time.monotonic() < deadline:
            counter += 1
            scheme = tab.get(f"/projects/{project_id}/coding-scheme")
            if scheme.status_code != 200:
                unexpected.append(("get_scheme", scheme.status_code, scheme.text))
                continue
            dims = scheme.json()["dimensions"]
            all_tags = [tag for dim in dims for tag in dim["tags"]]
            action = rng.choice(["tag", "untag", "rename_tag", "rename_dim", "sort_tag", "sort_dim", "create_tag", "delete_tag"])

            if action == "tag" and all_tags:
                tag = rng.choice(all_tags)
                chosen = rng.sample(step_ids, k=rng.randint(1, len(step_ids)))
                resp = tab.post(f"/runs/{run_id}/tags", json={"candidate_ids": chosen, "add": [tag["id"]]})
            elif action == "untag" and all_tags:
                tag = rng.choice(all_tags)
                chosen = rng.sample(step_ids, k=rng.randint(1, len(step_ids)))
                resp = tab.post(f"/runs/{run_id}/tags", json={"candidate_ids": chosen, "remove": [tag["id"]]})
            elif action == "rename_tag" and all_tags:
                tag = rng.choice(all_tags)
                resp = tab.patch(
                    f"/projects/{project_id}/coding-scheme/tags/{tag['id']}",
                    json={"name": f"t-{index}-{counter}", "previous_name": tag["name"]},
                )
            elif action == "rename_dim" and dims:
                dim = rng.choice(dims)
                resp = tab.patch(
                    f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
                    json={"name": f"d-{index}-{counter}", "previous_name": dim["name"]},
                )
            elif action == "sort_tag" and dims:
                dim = rng.choice(dims)
                if not dim["tags"]:
                    continue
                tag = rng.choice(dim["tags"])
                order = [t["id"] for t in dim["tags"]]
                body = {"position": rng.randint(0, len(order) - 1)}
                if rng.random() < 0.5:
                    body["previous_order"] = order
                resp = tab.patch(f"/projects/{project_id}/coding-scheme/tags/{tag['id']}", json=body)
            elif action == "sort_dim" and dims:
                dim = rng.choice(dims)
                order = [d["id"] for d in dims]
                body = {"position": rng.randint(0, len(order) - 1)}
                if rng.random() < 0.5:
                    body["previous_order"] = order
                resp = tab.patch(f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}", json=body)
            elif action == "create_tag" and dims:
                dim = rng.choice(dims)
                resp = tab.post(
                    f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}/tags",
                    json={"name": f"new-{index}-{counter}"},
                )
            elif action == "delete_tag" and all_tags:
                tag = rng.choice(all_tags)
                params = {"seen_uses": tag["step_count"]} if rng.random() < 0.5 else {}
                resp = tab.delete(f"/projects/{project_id}/coding-scheme/tags/{tag['id']}", params=params)
            else:
                continue

            if resp.status_code not in (200, 404, 409, 422):
                unexpected.append((action, resp.status_code, resp.text))

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(worker, range(8)))

    assert unexpected == []

    # Verify database invariants: contiguous 0..n-1 positions, no dangling step_tags, and single-tag dims respected.
    with database.connect() as conn:
        dim_positions = [
            row["position"]
            for row in conn.execute(
                "SELECT position FROM tag_dimensions WHERE project_id = ? ORDER BY position ASC", (project_id,)
            ).fetchall()
        ]
        assert dim_positions == list(range(len(dim_positions)))

        for dim_row in conn.execute("SELECT id FROM tag_dimensions WHERE project_id = ?", (project_id,)).fetchall():
            tag_positions = [
                row["position"]
                for row in conn.execute(
                    "SELECT position FROM tags WHERE dimension_id = ? ORDER BY position ASC", (dim_row["id"],)
                ).fetchall()
            ]
            assert tag_positions == list(range(len(tag_positions)))

        dangling = conn.execute(
            "SELECT COUNT(*) FROM step_tags st WHERE NOT EXISTS (SELECT 1 FROM tags t WHERE t.id = st.tag_id)"
        ).fetchone()[0]
        assert dangling == 0

        violations = conn.execute(
            """
            SELECT st.step_id, t.dimension_id, COUNT(*) AS cnt
            FROM step_tags st
            JOIN tags t ON t.id = st.tag_id
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE d.multiple = 0
            GROUP BY st.step_id, t.dimension_id
            HAVING COUNT(*) > 1
            """
        ).fetchall()
        assert violations == []
