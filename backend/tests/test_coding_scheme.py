"""The coding scheme: dimensions, tags, step tagging, exports, project files, migration and live updates."""

from __future__ import annotations

import csv
import io
import json
import sqlite3
import time
import unicodedata
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import account_routes, accounts, coding, database, live, main, project_file, repository, storage, usage
from app.user_admin import create_account

PASSWORD = "test coding scheme password"
SAMPLES = Path(__file__).with_name("project_files")


def _ok(response):
    assert response.status_code in (200, 204), response.text
    return response.json() if response.status_code == 200 else None


def _seed_run(client: TestClient, video_factory, *, name: str = "Coding test", steps: int = 2) -> tuple[str, str, str, list[str]]:
    project_id = _ok(client.post("/projects", json={"name": name}))["id"]
    video = video_factory(f"{name.lower().replace(' ', '-')}.mp4", ["red", "blue", "green"])
    recording_id = _ok(
        client.post(
            "/recordings/import",
            data={"project_id": project_id},
            files={"file": (video.name, video.read_bytes(), "video/mp4")},
        )
    )["id"]
    run_id = _ok(client.post(f"/recordings/{recording_id}/runs/manual"))["id"]
    step_ids = [
        _ok(client.post(f"/runs/{run_id}/candidates/manual", json={"timestamp_ms": 400 + 800 * i}))["id"]
        for i in range(steps)
    ]
    return project_id, recording_id, run_id, step_ids


def _tag_ids_by_name(scheme: dict) -> dict[str, dict[str, str]]:
    return {dim["name"]: {tag["name"]: tag["id"] for tag in dim["tags"]} for dim in scheme["dimensions"]}


# ── replace_candidates trap ────────────────────────────────────────────────────────────────────────────────────


def test_adding_a_manual_step_keeps_existing_step_tags(client: TestClient, video_factory) -> None:
    """replace_candidates deletes and re-inserts the run's steps; ON DELETE CASCADE must not wipe step_tags."""
    project_id, recording_id, run_id, (step_a, step_b) = _seed_run(client, video_factory, steps=2)
    scheme = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "type of post", "tags": ["reel", "story"]},
        )
    )
    reel_id = scheme["dimensions"][0]["tags"][0]["id"]
    story_id = scheme["dimensions"][0]["tags"][1]["id"]
    with database.connect() as conn:
        conn.execute(
            "INSERT INTO step_tags (step_id, tag_id, tagged_by, tagged_at) VALUES (?, ?, ?, ?)",
            (step_a, reel_id, "researcher-1", "2026-02-03T04:05:06+00:00"),
        )
        conn.execute(
            "INSERT INTO step_tags (step_id, tag_id, tagged_by, tagged_at) VALUES (?, ?, ?, ?)",
            (step_b, story_id, "researcher-2", "2026-02-04T05:06:07+00:00"),
        )

    # Adding a step by hand resequences the run through replace_candidates.
    _ok(client.post(f"/runs/{run_id}/candidates/manual", json={"timestamp_ms": 900}))

    with database.connect() as conn:
        rows = [
            dict(row)
            for row in conn.execute(
                "SELECT step_id, tag_id, tagged_by, tagged_at FROM step_tags ORDER BY tagged_at"
            ).fetchall()
        ]
    assert rows == [
        {"step_id": step_a, "tag_id": reel_id, "tagged_by": "researcher-1", "tagged_at": "2026-02-03T04:05:06+00:00"},
        {"step_id": step_b, "tag_id": story_id, "tagged_by": "researcher-2", "tagged_at": "2026-02-04T05:06:07+00:00"},
    ]

    # When replace_candidates omits a step, only surviving steps keep their tags.
    remaining = [c for c in repository.list_candidates(run_id) if c["id"] != step_b]
    repository.replace_candidates(run_id, recording_id, remaining)
    with database.connect() as conn:
        kept = [
            dict(row)
            for row in conn.execute("SELECT step_id, tag_id, tagged_by, tagged_at FROM step_tags").fetchall()
        ]
    assert kept == [
        {"step_id": step_a, "tag_id": reel_id, "tagged_by": "researcher-1", "tagged_at": "2026-02-03T04:05:06+00:00"},
    ]


# ── name rules, uniqueness, limits & ordering ──────────────────────────────────────────────────────────────────


def test_dimension_and_tag_name_and_description_rules(client: TestClient) -> None:
    project_id = _ok(client.post("/projects", json={"name": "Rules"}))["id"]

    # Empty or whitespace-only names are refused with a plain sentence.
    for bad in ("", "   \t\n  "):
        resp = client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": bad})
        assert resp.status_code == 422 and isinstance(resp.json()["detail"], str)

    # Dimension name > 60 chars refused; 60 chars after collapsing/trimming accepted.
    assert client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "a" * 61}).status_code == 422
    padded_dim = "  " + ("a" * 29) + "   " + ("b" * 30) + "  "  # collapses to 60 chars
    scheme = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": padded_dim, "description": "  keep me  ", "tags": ["  first   tag  "]},
        )
    )
    dim = scheme["dimensions"][0]
    assert dim["name"] == ("a" * 29) + " " + ("b" * 30)
    assert dim["description"] == "keep me"
    assert dim["tags"][0]["name"] == "first tag"

    # Descriptions > 500 chars refused; 500 accepted; "" clears to None.
    assert (
        client.patch(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
            json={"description": "x" * 501},
        ).status_code
        == 422
    )
    updated = _ok(
        client.patch(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
            json={"description": "x" * 500},
        )
    )
    assert updated["dimensions"][0]["description"] == "x" * 500
    cleared = _ok(
        client.patch(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
            json={"description": ""},
        )
    )
    assert cleared["dimensions"][0]["description"] is None

    # Short names: optional, whitespace collapsed, <= 24 chars, need not be unique, "" or None clears.
    assert dim["short_name"] is None
    too_long_short = client.patch(
        f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
        json={"short_name": "s" * 25},
    )
    assert too_long_short.status_code == 422
    assert too_long_short.json()["detail"] == "Shorthand may be at most 24 characters."
    assert (
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Too long short", "short_name": "s" * 25},
        ).status_code
        == 422
    )
    padded_short = "  " + ("s" * 11) + "   " + ("t" * 12) + "  "  # collapses to 24 chars
    with_short = _ok(
        client.patch(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
            json={"short_name": padded_short},
        )
    )
    assert with_short["dimensions"][0]["short_name"] == ("s" * 11) + " " + ("t" * 12)
    # Two dimensions may share the same short name.
    second_dim = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Duplicate short ok", "short_name": "  same   short  "},
        )
    )["dimensions"][1]
    assert second_dim["short_name"] == "same short"
    _ok(
        client.patch(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
            json={"short_name": "same short"},
        )
    )
    # Clearing short_name with "" and with null both yield None.
    cleared_empty = _ok(
        client.patch(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}",
            json={"short_name": "   "},
        )
    )
    assert cleared_empty["dimensions"][0]["short_name"] is None
    cleared_null = _ok(
        client.patch(
            f"/projects/{project_id}/coding-scheme/dimensions/{second_dim['id']}",
            json={"short_name": None},
        )
    )
    assert cleared_null["dimensions"][1]["short_name"] is None
    _ok(client.delete(f"/projects/{project_id}/coding-scheme/dimensions/{second_dim['id']}"))

    # Tag name rules: empty, > 80 chars, and semicolons are refused; 80 chars after trimming allowed.
    for bad_tag in ("", "   ", "t" * 81, "reel; story", ";"):
        resp = client.post(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}/tags",
            json={"name": bad_tag},
        )
        assert resp.status_code == 422 and isinstance(resp.json()["detail"], str)

    padded_tag = "  " + ("t" * 80) + "  "
    scheme = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}/tags",
            json={"name": padded_tag, "description": "   "},
        )
    )
    tag2 = scheme["dimensions"][0]["tags"][1]
    assert tag2["name"] == "t" * 80 and tag2["description"] is None

    # Semicolon on rename is also refused; clearing tag description with "" works.
    assert (
        client.patch(
            f"/projects/{project_id}/coding-scheme/tags/{tag2['id']}",
            json={"name": "a;b"},
        ).status_code
        == 422
    )
    scheme = _ok(
        client.patch(
            f"/projects/{project_id}/coding-scheme/tags/{tag2['id']}",
            json={"description": "tag note"},
        )
    )
    assert scheme["dimensions"][0]["tags"][1]["description"] == "tag note"
    scheme = _ok(
        client.patch(
            f"/projects/{project_id}/coding-scheme/tags/{tag2['id']}",
            json={"description": ""},
        )
    )
    assert scheme["dimensions"][0]["tags"][1]["description"] is None

    # Creating a dimension with tags is all or nothing: one bad or duplicate tag leaves nothing created.
    before_count = len(_ok(client.get(f"/projects/{project_id}/coding-scheme"))["dimensions"])
    assert (
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "atomic check", "tags": ["ok", "bad;tag"]},
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "atomic dup", "tags": ["Reel", "reel"]},
        ).status_code
        == 409
    )
    assert len(_ok(client.get(f"/projects/{project_id}/coding-scheme"))["dimensions"]) == before_count


def test_uniqueness_is_casefolded_and_atomic(client: TestClient) -> None:
    p1 = _ok(client.post("/projects", json={"name": "P1"}))["id"]
    p2 = _ok(client.post("/projects", json={"name": "P2"}))["id"]

    scheme = _ok(
        client.post(
            f"/projects/{p1}/coding-scheme/dimensions",
            json={"name": "Straße", "tags": ["Reel"]},
        )
    )
    dim_id = scheme["dimensions"][0]["id"]
    tag_id = scheme["dimensions"][0]["tags"][0]["id"]

    # Casefold collision (German ß == SS) in same project -> 409; same name in another project -> 200.
    assert client.post(f"/projects/{p1}/coding-scheme/dimensions", json={"name": "STRASSE"}).status_code == 409
    assert client.post(f"/projects/{p2}/coding-scheme/dimensions", json={"name": "STRASSE"}).status_code == 200

    # Renaming a dimension to different casing of its own name is allowed.
    renamed = _ok(client.patch(f"/projects/{p1}/coding-scheme/dimensions/{dim_id}", json={"name": "STRASSE"}))
    assert renamed["dimensions"][0]["name"] == "STRASSE"

    # Tag uniqueness is per dimension (casefold); same tag name in a second dimension is allowed.
    assert (
        client.post(f"/projects/{p1}/coding-scheme/dimensions/{dim_id}/tags", json={"name": "REEL"}).status_code == 409
    )
    dim2 = _ok(client.post(f"/projects/{p1}/coding-scheme/dimensions", json={"name": "Other", "tags": ["reel"]}))[
        "dimensions"
    ][1]
    assert dim2["tags"][0]["name"] == "reel"

    # Renaming a dimension or tag to another's name (casefold) -> 409; own casing -> 200.
    assert client.patch(f"/projects/{p1}/coding-scheme/dimensions/{dim2['id']}", json={"name": "strasse"}).status_code == 409
    assert client.patch(f"/projects/{p1}/coding-scheme/tags/{tag_id}", json={"name": "reel"}).status_code == 200

    # Concurrent attempts to create the same dimension name: BEGIN IMMEDIATE lets only one succeed.
    def try_add(_i: int) -> int:
        try:
            coding.create_dimension(p1, name="Concurrent")
            return 200
        except coding.CodingError as exc:
            return exc.status_code

    with ThreadPoolExecutor(4) as pool:
        results = sorted(pool.map(try_add, range(4)))
    assert results == [200, 409, 409, 409]


def test_dimension_and_tag_limits(client: TestClient) -> None:
    project_id = _ok(client.post("/projects", json={"name": "Limits"}))["id"]
    for i in range(coding.MAX_DIMENSIONS_PER_PROJECT):
        _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": f"Dim {i}"}))
    overflow = client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Too many"})
    assert overflow.status_code == 422

    # Delete one dimension so we can test creating a dimension with 301 tags and 300 tags + 1.
    scheme = _ok(client.get(f"/projects/{project_id}/coding-scheme"))
    _ok(client.delete(f"/projects/{project_id}/coding-scheme/dimensions/{scheme['dimensions'][-1]['id']}"))
    assert (
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Full", "tags": [f"t{i}" for i in range(coding.MAX_TAGS_PER_DIMENSION + 1)]},
        ).status_code
        == 422
    )
    scheme = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Full", "tags": [f"t{i}" for i in range(coding.MAX_TAGS_PER_DIMENSION)]},
        )
    )
    full_dim_id = scheme["dimensions"][-1]["id"]
    assert (
        client.post(f"/projects/{project_id}/coding-scheme/dimensions/{full_dim_id}/tags", json={"name": "extra"}).status_code
        == 422
    )


def test_ordering_reordering_step_counts_and_single_extra_query(client: TestClient, video_factory, monkeypatch) -> None:
    project_id, recording_id, run1, (s1, s2) = _seed_run(client, video_factory, steps=2)
    run2 = _ok(client.post(f"/recordings/{recording_id}/runs/manual"))["id"]
    s3 = _ok(client.post(f"/runs/{run2}/candidates/manual", json={"timestamp_ms": 500}))["id"]

    _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "First", "tags": ["a", "b", "c"]}))
    _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Second", "tags": ["x", "y"]}))
    scheme = _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Third", "tags": ["z"]}))
    dims = scheme["dimensions"]
    tags = _tag_ids_by_name(scheme)

    # Tag s1 with tags from Third, First (c, a), Second (y) and s3 in run2 with First (a).
    _ok(
        client.post(
            f"/runs/{run1}/tags",
            json={"candidate_ids": [s1], "add": [tags["Third"]["z"], tags["First"]["c"], tags["First"]["a"], tags["Second"]["y"]]},
        )
    )
    _ok(client.post(f"/runs/{run2}/tags", json={"candidate_ids": [s3], "add": [tags["First"]["a"]]}))

    # Candidate tags come back ordered by dimension position then tag position.
    detail = _ok(client.get(f"/runs/{run1}"))
    step1 = next(c for c in detail["candidates"] if c["id"] == s1)
    assert step1["tags"] == [tags["First"]["a"], tags["First"]["c"], tags["Second"]["y"], tags["Third"]["z"]]

    # step_count counts across every run in the project.
    counts = {t["name"]: t["step_count"] for d in _ok(client.get(f"/projects/{project_id}/coding-scheme"))["dimensions"] for t in d["tags"]}
    assert counts == {"a": 2, "b": 0, "c": 1, "x": 0, "y": 1, "z": 1}

    # Reorder dimensions (clamping out-of-range indices) and tags; candidate tag order updates accordingly.
    scheme = _ok(client.patch(f"/projects/{project_id}/coding-scheme/dimensions/{dims[2]['id']}", json={"position": -5}))
    assert [d["name"] for d in scheme["dimensions"]] == ["Third", "First", "Second"]
    scheme = _ok(client.patch(f"/projects/{project_id}/coding-scheme/dimensions/{dims[2]['id']}", json={"position": 99}))
    assert [d["name"] for d in scheme["dimensions"]] == ["First", "Second", "Third"]
    scheme = _ok(client.patch(f"/projects/{project_id}/coding-scheme/tags/{tags['First']['c']}", json={"position": 0}))
    assert [t["name"] for t in scheme["dimensions"][0]["tags"]] == ["c", "a", "b"]

    step1_after = next(c for c in _ok(client.get(f"/runs/{run1}"))["candidates"] if c["id"] == s1)
    assert step1_after["tags"] == [tags["First"]["c"], tags["First"]["a"], tags["Second"]["y"], tags["Third"]["z"]]

    # list_candidates and get_candidate each issue at most 2 SQL statements (1 for steps + 1 for tags), never N+1.
    queries: list[str] = []
    real_get_conn = database.get_connection

    def traced_connection():
        conn = real_get_conn()
        conn.set_trace_callback(queries.append)
        return conn

    monkeypatch.setattr(database, "get_connection", traced_connection)
    queries.clear()
    repository.list_candidates(run1)
    selects = [q for q in queries if q.lstrip().upper().startswith("SELECT")]
    assert len(selects) == 2

    queries.clear()
    repository.get_candidate(s1)
    selects = [q for q in queries if q.lstrip().upper().startswith("SELECT")]
    assert len(selects) == 2
    assert s2 != s1


# ── roles & cross-project isolation ────────────────────────────────────────────────────────────────────────────


def test_roles_and_cross_project_isolation(client: TestClient, video_factory, monkeypatch) -> None:
    monkeypatch.setattr(main.app.state, "auth_mode", "password")
    monkeypatch.setattr(accounts, "PASSWORD_ITERATIONS", 1000)
    monkeypatch.setattr(account_routes, "login_limiter", accounts.LoginLimiter())

    owner_row, _ = create_account("owner", password=PASSWORD)
    viewer_row, _ = create_account("viewer", password=PASSWORD)
    stranger_row, _ = create_account("stranger", password=PASSWORD)

    def as_user(name: str) -> TestClient:
        tab = TestClient(main.app)
        _ok(tab.post("/auth/login", json={"name": name, "password": PASSWORD}))
        return tab

    owner = as_user("owner")
    viewer = as_user("viewer")
    stranger = as_user("stranger")
    try:
        p1, _rec1, run1, (step1,) = _seed_run(owner, video_factory, name="Project One", steps=1)
        p2, _rec2, _run2, _steps2 = _seed_run(owner, video_factory, name="Project Two", steps=1)
        repository.set_project_member(p1, viewer_row["id"], "viewer")

        s1 = _ok(owner.post(f"/projects/{p1}/coding-scheme/dimensions", json={"name": "Dim 1", "tags": ["t1"]}))
        s2 = _ok(owner.post(f"/projects/{p2}/coding-scheme/dimensions", json={"name": "Dim 2", "tags": ["t2"]}))
        d1_id, t1_id = s1["dimensions"][0]["id"], s1["dimensions"][0]["tags"][0]["id"]
        d2_id, t2_id = s2["dimensions"][0]["id"], s2["dimensions"][0]["tags"][0]["id"]

        # Viewer can read, cannot write (403).
        assert viewer.get(f"/projects/{p1}/coding-scheme").status_code == 200
        assert viewer.post(f"/projects/{p1}/coding-scheme/dimensions", json={"name": "No"}).status_code == 403
        assert viewer.patch(f"/projects/{p1}/coding-scheme/dimensions/{d1_id}", json={"name": "No"}).status_code == 403
        assert viewer.delete(f"/projects/{p1}/coding-scheme/dimensions/{d1_id}").status_code == 403
        assert viewer.post(f"/projects/{p1}/coding-scheme/dimensions/{d1_id}/tags", json={"name": "No"}).status_code == 403
        assert viewer.patch(f"/projects/{p1}/coding-scheme/tags/{t1_id}", json={"name": "No"}).status_code == 403
        assert viewer.delete(f"/projects/{p1}/coding-scheme/tags/{t1_id}").status_code == 403
        assert viewer.post(f"/runs/{run1}/tags", json={"candidate_ids": [step1], "add": [t1_id]}).status_code == 403

        # Stranger gets 404 everywhere.
        assert stranger.get(f"/projects/{p1}/coding-scheme").status_code == 404
        assert stranger.post(f"/projects/{p1}/coding-scheme/dimensions", json={"name": "No"}).status_code == 404
        assert stranger.patch(f"/projects/{p1}/coding-scheme/dimensions/{d1_id}", json={"name": "No"}).status_code == 404
        assert stranger.delete(f"/projects/{p1}/coding-scheme/dimensions/{d1_id}").status_code == 404
        assert stranger.post(f"/projects/{p1}/coding-scheme/dimensions/{d1_id}/tags", json={"name": "No"}).status_code == 404
        assert stranger.patch(f"/projects/{p1}/coding-scheme/tags/{t1_id}", json={"name": "No"}).status_code == 404
        assert stranger.delete(f"/projects/{p1}/coding-scheme/tags/{t1_id}").status_code == 404
        assert stranger.post(f"/runs/{run1}/tags", json={"candidate_ids": [step1], "add": [t1_id]}).status_code == 404

        # Another project's dimension/tag id returns 404 on scheme routes and 422 on step tagging.
        assert owner.patch(f"/projects/{p1}/coding-scheme/dimensions/{d2_id}", json={"name": "Cross"}).status_code == 404
        assert owner.delete(f"/projects/{p1}/coding-scheme/dimensions/{d2_id}").status_code == 404
        assert owner.post(f"/projects/{p1}/coding-scheme/dimensions/{d2_id}/tags", json={"name": "Cross"}).status_code == 404
        assert owner.patch(f"/projects/{p1}/coding-scheme/tags/{t2_id}", json={"name": "Cross"}).status_code == 404
        assert owner.delete(f"/projects/{p1}/coding-scheme/tags/{t2_id}").status_code == 404
        assert owner.post(f"/runs/{run1}/tags", json={"candidate_ids": [step1], "add": [t2_id]}).status_code == 422
        assert owner_row["id"] != stranger_row["id"]
    finally:
        owner.close()
        viewer.close()
        stranger.close()


# ── step tagging: single-tag, delta semantics, updated_at, 409 multiple off, usage, cascades ───────────────────


def test_step_tagging_deltas_single_tag_multiple_toggle_and_usage(client: TestClient, video_factory, monkeypatch) -> None:
    project_id, _rec, run_id, (s1, s2) = _seed_run(client, video_factory, steps=2)
    _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Type", "multiple": True, "tags": ["reel", "story", "ad"]},
        )
    )
    scheme = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Gesture", "multiple": False, "tags": ["tap", "swipe"]},
        )
    )
    type_dim_id = scheme["dimensions"][0]["id"]
    tags = _tag_ids_by_name(scheme)

    recorded: list[tuple[str, dict]] = []
    monkeypatch.setattr(usage, "record", lambda kind, user, **detail: recorded.append((kind, detail)))

    # Validation errors -> 422.
    assert client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [], "add": [tags["Type"]["reel"]]}).status_code == 422
    assert client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [], "remove": []}).status_code == 422
    assert (
        client.post(
            f"/runs/{run_id}/tags",
            json={"candidate_ids": [s1], "add": [tags["Type"]["reel"]], "remove": [tags["Type"]["reel"]]},
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/runs/{run_id}/tags",
            json={"candidate_ids": ["missing-step"], "add": [tags["Type"]["reel"]]},
        ).status_code
        == 422
    )
    missing_tag = client.post(
        f"/runs/{run_id}/tags",
        json={"candidate_ids": [s1], "add": ["missing-tag"]},
    )
    assert missing_tag.status_code == 422
    assert missing_tag.json()["detail"] == "Some of these tags are not in this project's coding scheme (any more)."
    # Two tags of the same single-tag dimension -> 422.
    assert (
        client.post(
            f"/runs/{run_id}/tags",
            json={"candidate_ids": [s1], "add": [tags["Gesture"]["tap"], tags["Gesture"]["swipe"]]},
        ).status_code
        == 422
    )

    # Delta semantics: coding one dimension keeps another dimension's tags.
    t0 = "2026-03-01T10:00:00+00:00"
    monkeypatch.setattr(coding, "utc_now", lambda: t0)
    ans = _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tags["Type"]["reel"]]}))
    assert ans == {"tags": {s1: [tags["Type"]["reel"]]}}
    assert recorded == [("step_annotated", {"field": "tags"})]

    t1 = "2026-03-01T10:01:00+00:00"
    monkeypatch.setattr(coding, "utc_now", lambda: t1)
    ans = _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tags["Gesture"]["tap"]]}))
    assert ans == {"tags": {s1: [tags["Type"]["reel"], tags["Gesture"]["tap"]]}}

    # Re-adding the same tag changes nothing: updated_at stays t1, no usage event.
    before_s1 = repository.get_candidate(s1)["updated_at"]
    before_s2 = repository.get_candidate(s2)["updated_at"]
    t2 = "2026-03-01T10:02:00+00:00"
    monkeypatch.setattr(coding, "utc_now", lambda: t2)
    recorded.clear()
    ans = _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1, s2], "add": [tags["Gesture"]["tap"]]}))
    assert ans == {"tags": {s1: [tags["Type"]["reel"], tags["Gesture"]["tap"]], s2: [tags["Gesture"]["tap"]]}}
    assert repository.get_candidate(s1)["updated_at"] == before_s1  # s1 already had tap
    assert repository.get_candidate(s2)["updated_at"] == t2  # s2 really changed
    assert repository.get_candidate(s2)["updated_at"] != before_s2
    assert recorded == [("step_annotated", {"field": "tags"})]  # once for the whole batch

    # In a single-tag dimension, adding another tag replaces the previous one.
    ans = _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tags["Gesture"]["swipe"]]}))
    assert ans == {"tags": {s1: [tags["Type"]["reel"], tags["Gesture"]["swipe"]]}}

    # Removing does not record step_annotated.
    recorded.clear()
    ans = _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "remove": [tags["Gesture"]["swipe"]]}))
    assert ans == {"tags": {s1: [tags["Type"]["reel"]]}}
    assert recorded == []

    # Check tagged_by is the current user's id.
    with database.connect() as conn:
        who = conn.execute("SELECT tagged_by FROM step_tags WHERE step_id = ?", (s1,)).fetchone()["tagged_by"]
    assert who == database.LOCAL_USER_ID

    # Turning multiple off fails with 409 saying how many steps carry several tags.
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tags["Type"]["story"]]}))
    refused = client.patch(f"/projects/{project_id}/coding-scheme/dimensions/{type_dim_id}", json={"multiple": False})
    assert refused.status_code == 409 and "1 step" in refused.json()["detail"]

    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s2], "add": [tags["Type"]["reel"], tags["Type"]["ad"]]}))
    refused2 = client.patch(f"/projects/{project_id}/coding-scheme/dimensions/{type_dim_id}", json={"multiple": False})
    assert refused2.status_code == 409 and "2 steps" in refused2.json()["detail"]

    # Remove extra tags -> turning multiple off succeeds.
    _ok(
        client.post(
            f"/runs/{run_id}/tags",
            json={"candidate_ids": [s1, s2], "remove": [tags["Type"]["story"], tags["Type"]["ad"]]},
        )
    )
    switched = _ok(client.patch(f"/projects/{project_id}/coding-scheme/dimensions/{type_dim_id}", json={"multiple": False}))
    assert switched["dimensions"][0]["multiple"] is False


def test_deletes_cascade_cleanly(client: TestClient, video_factory) -> None:
    project_id, _rec, run_id, (s1,) = _seed_run(client, video_factory, steps=1)
    _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "D1", "tags": ["a", "b"]}))
    scheme = _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "D2", "tags": ["c"]}))
    d1, d2 = scheme["dimensions"]
    t_a, t_b = d1["tags"][0]["id"], d1["tags"][1]["id"]
    t_c = d2["tags"][0]["id"]
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [t_a, t_b, t_c]}))

    # Delete one tag -> gone from step_tags and step.
    _ok(client.delete(f"/projects/{project_id}/coding-scheme/tags/{t_a}"))
    assert repository.get_candidate(s1)["tags"] == [t_b, t_c]

    # Delete dimension -> its tags and step_tags cascade.
    _ok(client.delete(f"/projects/{project_id}/coding-scheme/dimensions/{d1['id']}"))
    assert repository.get_candidate(s1)["tags"] == [t_c]

    # Delete run -> step_tags cascade, tag stays with step_count 0.
    _ok(client.delete(f"/runs/{run_id}"))
    scheme_after_run = _ok(client.get(f"/projects/{project_id}/coding-scheme"))
    assert scheme_after_run["dimensions"][0]["tags"][0]["step_count"] == 0

    # Delete project -> dimensions and tags cascade.
    _ok(client.delete(f"/projects/{project_id}"))
    with database.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM tag_dimensions").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM tags").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM step_tags").fetchone()[0] == 0


# ── duplicate run & carry-over review ──────────────────────────────────────────────────────────────────────────


def test_duplicate_run_copies_tags_with_metadata(client: TestClient, video_factory) -> None:
    project_id, _rec, run_id, (s1, s2) = _seed_run(client, video_factory, steps=2)
    scheme = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Post", "tags": ["reel", "story"]},
        )
    )
    reel_id, story_id = [t["id"] for t in scheme["dimensions"][0]["tags"]]
    with database.connect() as conn:
        conn.execute(
            "INSERT INTO step_tags (step_id, tag_id, tagged_by, tagged_at) VALUES (?, ?, ?, ?)",
            (s1, reel_id, "coder-1", "2026-04-01T12:00:00+00:00"),
        )
        conn.execute(
            "INSERT INTO step_tags (step_id, tag_id, tagged_by, tagged_at) VALUES (?, ?, ?, ?)",
            (s1, story_id, "coder-2", "2026-04-01T12:05:00+00:00"),
        )

    dup = _ok(client.post(f"/runs/{run_id}/duplicate"))
    detail = _ok(client.get(f"/runs/{dup['id']}"))
    c1, c2 = detail["candidates"]
    assert c1["tags"] == [reel_id, story_id]
    assert c2["tags"] == []

    with database.connect() as conn:
        copied_rows = [
            dict(row)
            for row in conn.execute(
                "SELECT tag_id, tagged_by, tagged_at FROM step_tags WHERE step_id = ? ORDER BY tagged_at",
                (c1["id"],),
            ).fetchall()
        ]
    assert copied_rows == [
        {"tag_id": reel_id, "tagged_by": "coder-1", "tagged_at": "2026-04-01T12:00:00+00:00"},
        {"tag_id": story_id, "tagged_by": "coder-2", "tagged_at": "2026-04-01T12:05:00+00:00"},
    ]
    assert _ok(client.get(f"/projects/{project_id}/coding-scheme"))["dimensions"][0]["tags"][0]["step_count"] == 2

    # Deleting the original keeps the copy's tags.
    _ok(client.delete(f"/runs/{run_id}"))
    assert _ok(client.get(f"/runs/{dup['id']}"))["candidates"][0]["tags"] == [reel_id, story_id]
    assert s2 != s1


def test_carry_over_review_copies_tags_per_dimension_and_counts_tagged_unmatched(
    client: TestClient, video_factory, wait_for_run
) -> None:
    project_id = _ok(client.post("/projects", json={"name": "Carry over"}))["id"]
    video = video_factory("carry.mp4", ["red", "lime", "blue"])
    recording_id = _ok(
        client.post(
            "/recordings/import",
            data={"project_id": project_id},
            files={"file": (video.name, video.read_bytes(), "video/mp4")},
        )
    )["id"]
    first = wait_for_run(client, _ok(client.post(f"/recordings/{recording_id}/runs", json={}))["id"])
    second = wait_for_run(client, _ok(client.post(f"/recordings/{recording_id}/runs", json={}))["id"])
    a = sorted(first["candidates"], key=lambda c: c["timestamp_ms"])
    b = sorted(second["candidates"], key=lambda c: c["timestamp_ms"])
    assert len(a) == len(b) == 3

    _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel", "story"]}))
    scheme = _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Gesture", "tags": ["tap", "swipe"]}))
    tags = _tag_ids_by_name(scheme)

    # Source step 0: Type=[reel, story], Gesture=[tap]. Target step 0 already has Type=[story] -> keeps Type, gets Gesture.
    _ok(
        client.post(
            f"/runs/{first['summary']['id']}/tags",
            json={"candidate_ids": [a[0]["id"]], "add": [tags["Type"]["reel"], tags["Type"]["story"], tags["Gesture"]["tap"]]},
        )
    )
    _ok(client.post(f"/runs/{second['summary']['id']}/tags", json={"candidate_ids": [b[0]["id"]], "add": [tags["Type"]["story"]]}))

    # Source step 1: Gesture=[swipe]. Target step 1 has Gesture=[tap] -> nothing copied for step 1.
    _ok(client.post(f"/runs/{first['summary']['id']}/tags", json={"candidate_ids": [a[1]["id"]], "add": [tags["Gesture"]["swipe"]]}))
    _ok(client.post(f"/runs/{second['summary']['id']}/tags", json={"candidate_ids": [b[1]["id"]], "add": [tags["Gesture"]["tap"]]}))

    # Source step 2: ONLY tagged (pending, no title/notes) and NOT paired -> counts as unmatched!
    _ok(client.post(f"/runs/{first['summary']['id']}/tags", json={"candidate_ids": [a[2]["id"]], "add": [tags["Type"]["reel"]]}))

    # Manual step in source with tags -> added again and gets its tags.
    manual = _ok(client.post(f"/runs/{first['summary']['id']}/candidates/manual", json={"timestamp_ms": 2500}))
    _ok(client.post(f"/runs/{first['summary']['id']}/tags", json={"candidate_ids": [manual["id"]], "add": [tags["Type"]["reel"], tags["Gesture"]["swipe"]]}))

    pairs = [
        {"source_candidate_id": a[0]["id"], "target_candidate_id": b[0]["id"]},
        {"source_candidate_id": a[1]["id"], "target_candidate_id": b[1]["id"]},
    ]
    result = _ok(
        client.post(
            f"/runs/{second['summary']['id']}/review-from",
            json={"source_run_id": first["summary"]["id"], "pairs": pairs},
        )
    )
    assert result["tags"] == 2  # b[0] (given Gesture) + manual step (given Type & Gesture)
    assert result["added_manual"] == 1
    assert result["unmatched"] == 1  # a[2], which only had tags

    after = sorted(_ok(client.get(f"/runs/{second['summary']['id']}"))["candidates"], key=lambda c: c["timestamp_ms"])
    by_id = {c["id"]: c for c in after}
    assert by_id[b[0]["id"]]["tags"] == [tags["Type"]["story"], tags["Gesture"]["tap"]]
    assert by_id[b[1]["id"]]["tags"] == [tags["Gesture"]["tap"]]
    manual_target = next(c for c in after if c["candidate_origin"] == "manual")
    assert manual_target["tags"] == [tags["Type"]["reel"], tags["Gesture"]["swipe"]]


# ── column names & exports ─────────────────────────────────────────────────────────────────────────────────────


def test_column_names_normalisation_non_latin_punctuation_and_collisions() -> None:
    # Decomposed NFD e + combining acute normalises to NFC é.
    nfd_cafe = unicodedata.normalize("NFD", "Café!")
    cols = coding.column_names(
        [
            "Type of Post",
            "type-of-post!",
            "Type of Post 2",
            "Type of Post?",
            nfd_cafe,
            "日本語 テスト",
            "тип поста",
            "!!!",
            "---",
            "___",
        ]
    )
    assert cols == [
        "tags_type_of_post",
        "tags_type_of_post_2",
        "tags_type_of_post_2_2",
        "tags_type_of_post_3",
        f"tags_{unicodedata.normalize('NFC', 'café')}",
        "tags_日本語_テスト",
        "tags_тип_поста",
        "tags_dimension",
        "tags_dimension_2",
        "tags_dimension_3",
    ]
    assert unicodedata.is_normalized("NFC", cols[4])

    # Also avoids names already given when the numbered one comes before the colliding one.
    assert coding.column_names(["Foo", "Foo 2", "Foo!"]) == ["tags_foo", "tags_foo_2", "tags_foo_3"]


@pytest.mark.parametrize("mode", ["accepted", "all"])
def test_export_with_and_without_coding_scheme(client: TestClient, video_factory, mode: str) -> None:
    project_id, _rec, run_id, (s1, s2) = _seed_run(client, video_factory, name=f"Export {mode}", steps=2)
    _ok(client.patch(f"/candidates/{s1}", json={"status": "accepted", "title": "First", "notes": "note 1"}))
    _ok(client.patch(f"/candidates/{s2}", json={"status": "accepted", "title": "Second"}))

    # Without a scheme: columns are unchanged from before; steps.json has empty coding_scheme and empty tags dicts.
    bundle_no_scheme = _ok(client.post(f"/runs/{run_id}/export", json={"mode": mode}))
    dir_no_scheme = storage.DATA_ROOT / bundle_no_scheme["output_dir"]
    csv_no_scheme = list(csv.reader((dir_no_scheme / "steps.csv").open(encoding="utf-8")))
    header_no_scheme = csv_no_scheme[0]
    assert not any(col.startswith("tags_") for col in header_no_scheme)
    assert header_no_scheme[header_no_scheme.index("notes") + 1] == "scene_score"
    manifest_no_scheme = json.loads((dir_no_scheme / "steps.json").read_text(encoding="utf-8"))
    assert manifest_no_scheme["coding_scheme"] == []
    assert all(step["tags"] == {} for step in manifest_no_scheme["steps"])

    # Add a scheme with three dimensions (including one with a short name and one unused) and tag s1.
    _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={
                "name": "Type of post",
                "short_name": "post",
                "description": "Post format",
                "multiple": True,
                "tags": ["reel", "story"],
            },
        )
    )
    _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Unused dim", "multiple": False, "tags": ["never"]},
        )
    )
    scheme = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Gesture", "multiple": False, "tags": ["tap", "swipe"]},
        )
    )
    tags = _tag_ids_by_name(scheme)
    # Add story then reel to verify export orders them by scheme order (reel; story), not insertion order.
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tags["Type of post"]["story"]]}))
    _ok(
        client.post(
            f"/runs/{run_id}/tags",
            json={"candidate_ids": [s1], "add": [tags["Type of post"]["reel"], tags["Gesture"]["tap"]]},
        )
    )

    bundle = _ok(client.post(f"/runs/{run_id}/export", json={"mode": mode}))
    bundle_dir = storage.DATA_ROOT / bundle["output_dir"]

    # Check steps.csv: one column per dimension right after notes, in scheme order, including unused dim.
    with (bundle_dir / "steps.csv").open(encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        header = list(reader.fieldnames or [])
        rows = list(reader)
    notes_idx = header.index("notes")
    assert header[notes_idx + 1 : notes_idx + 4] == ["tags_type_of_post", "tags_unused_dim", "tags_gesture"]
    assert header[notes_idx + 4] == "scene_score"
    assert (rows[0]["tags_type_of_post"], rows[0]["tags_unused_dim"], rows[0]["tags_gesture"]) == ("reel; story", "", "tap")
    assert (rows[1]["tags_type_of_post"], rows[1]["tags_unused_dim"], rows[1]["tags_gesture"]) == ("", "", "")

    # Check steps.json manifest, step tags, and field_notes.
    manifest = json.loads((bundle_dir / "steps.json").read_text(encoding="utf-8"))
    assert manifest["coding_scheme"] == [
        {
            "name": "Type of post",
            "short_name": "post",
            "description": "Post format",
            "multiple": True,
            "column": "tags_type_of_post",
            "tags": [{"name": "reel", "description": None}, {"name": "story", "description": None}],
        },
        {
            "name": "Unused dim",
            "short_name": None,
            "description": None,
            "multiple": False,
            "column": "tags_unused_dim",
            "tags": [{"name": "never", "description": None}],
        },
        {
            "name": "Gesture",
            "short_name": None,
            "description": None,
            "multiple": False,
            "column": "tags_gesture",
            "tags": [{"name": "tap", "description": None}, {"name": "swipe", "description": None}],
        },
    ]
    assert manifest["steps"][0]["tags"] == {
        "Type of post": ["reel", "story"],
        "Unused dim": [],
        "Gesture": ["tap"],
    }
    assert manifest["steps"][1]["tags"] == {
        "Type of post": [],
        "Unused dim": [],
        "Gesture": [],
    }
    assert "tags" in manifest["field_notes"] and "coding_scheme" in manifest["field_notes"]
    assert "short_name" in manifest["field_notes"]["coding_scheme"]
    assert "tags_" in manifest["field_notes"]["tags"] and "not coded yet" in manifest["field_notes"]["tags"]


# ── project file v1/v2 round trip, merge & malformed rejection ─────────────────────────────────────────────────


def _rewrite_manifest(data: bytes, change) -> bytes:
    source = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as target:
        for info in source.infolist():
            content = source.read(info)
            if info.filename == "project.json":
                manifest = json.loads(content)
                change(manifest)
                content = json.dumps(manifest).encode("utf-8")
            target.writestr(info, content)
    return out.getvalue()


def test_project_file_format_version_round_trip_and_merge(client: TestClient, video_factory) -> None:
    # Project without a scheme writes format_version 1 with no coding_scheme or step tags keys.
    plain_id, _rec, _run, _steps = _seed_run(client, video_factory, name="Plain", steps=1)
    plain_zip = client.get(f"/projects/{plain_id}/project-file").content
    with zipfile.ZipFile(io.BytesIO(plain_zip)) as archive:
        plain_manifest = json.loads(archive.read("project.json"))
    assert plain_manifest["format_version"] == 1
    assert "coding_scheme" not in plain_manifest
    assert "tags" not in plain_manifest["recordings"][0]["runs"][0]["steps"][0]

    # Project with a scheme writes format_version 2.
    p_id, _rec, run_id, (s1, s2) = _seed_run(client, video_factory, name="Coded", steps=2)
    _ok(
        client.post(
            f"/projects/{p_id}/coding-scheme/dimensions",
            json={
                "name": "Type of post",
                "short_name": "post",
                "description": "Kind of post",
                "multiple": True,
                "tags": ["reel", "story"],
            },
        )
    )
    scheme = _ok(
        client.post(
            f"/projects/{p_id}/coding-scheme/dimensions",
            json={"name": "Gesture", "description": "Hand motion", "multiple": False, "tags": ["tap", "swipe"]},
        )
    )
    scheme = _ok(
        client.post(
            f"/projects/{p_id}/coding-scheme/dimensions",
            json={"name": "Finished watching?", "short_name": "finished", "multiple": False, "tags": ["yes"]},
        )
    )
    tags = _tag_ids_by_name(scheme)
    _ok(
        client.post(
            f"/runs/{run_id}/tags",
            json={"candidate_ids": [s1], "add": [tags["Type of post"]["reel"], tags["Type of post"]["story"], tags["Gesture"]["tap"]]},
        )
    )
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s2], "add": [tags["Gesture"]["swipe"]]}))

    v2_zip = client.get(f"/projects/{p_id}/project-file").content
    with zipfile.ZipFile(io.BytesIO(v2_zip)) as archive:
        v2_manifest = json.loads(archive.read("project.json"))
    assert v2_manifest["format_version"] == 2
    assert [d["name"] for d in v2_manifest["coding_scheme"]] == ["Type of post", "Gesture", "Finished watching?"]
    # short_name is written only for dimensions that have one.
    assert v2_manifest["coding_scheme"][0]["short_name"] == "post"
    assert "short_name" not in v2_manifest["coding_scheme"][1]
    assert v2_manifest["coding_scheme"][2]["short_name"] == "finished"

    # Round trip into a NEW project.
    imported = _ok(
        client.post("/projects/project-file", files={"file": ("coded.stepthrough.zip", v2_zip, "application/zip")})
    )
    new_scheme = _ok(client.get(f"/projects/{imported['id']}/coding-scheme"))
    assert [(d["name"], d["short_name"], d["description"], d["multiple"]) for d in new_scheme["dimensions"]] == [
        ("Type of post", "post", "Kind of post", True),
        ("Gesture", None, "Hand motion", False),
        ("Finished watching?", "finished", None, False),
    ]
    new_tags = _tag_ids_by_name(new_scheme)
    # New ids throughout.
    assert new_scheme["dimensions"][0]["id"] != scheme["dimensions"][0]["id"]
    rec_id = _ok(client.get(f"/projects/{imported['id']}"))["recordings"][0]["id"]
    new_run_id = _ok(client.get(f"/recordings/{rec_id}"))["runs"][0]["id"]
    new_steps = _ok(client.get(f"/runs/{new_run_id}"))["candidates"]
    assert new_steps[0]["tags"] == [new_tags["Type of post"]["reel"], new_tags["Type of post"]["story"], new_tags["Gesture"]["tap"]]
    assert new_steps[1]["tags"] == [new_tags["Gesture"]["swipe"]]

    # Merge into an EXISTING project: case-insensitive match keeps existing names, descriptions and short names
    # (including when the target has none), adds new ones after with their own short names, and widens a single-tag
    # dimension to multiple when an imported step carries several tags of it.
    target_id = _ok(client.post("/projects", json={"name": "Existing"}))["id"]
    existing = _ok(
        client.post(
            f"/projects/{target_id}/coding-scheme/dimensions",
            json={"name": "TYPE OF POST", "description": "Keep this description", "multiple": False, "tags": ["REEL"]},
        )
    )
    _ok(
        client.post(
            f"/projects/{target_id}/coding-scheme/dimensions",
            json={"name": "gesture", "short_name": "hand", "multiple": False, "tags": ["tap"]},
        )
    )
    _ok(
        client.patch(
            f"/projects/{target_id}/coding-scheme/tags/{existing['dimensions'][0]['tags'][0]['id']}",
            json={"description": "Keep tag description"},
        )
    )
    _ok(
        client.post(
            f"/projects/{target_id}/project-file",
            files={"file": ("coded.stepthrough.zip", v2_zip, "application/zip")},
        )
    )
    merged = _ok(client.get(f"/projects/{target_id}/coding-scheme"))
    assert [(d["name"], d["short_name"], d["description"], d["multiple"]) for d in merged["dimensions"]] == [
        ("TYPE OF POST", None, "Keep this description", True),  # keeps None short_name; widened for reel & story
        ("gesture", "hand", None, False),  # keeps existing short_name "hand"
        ("Finished watching?", "finished", None, False),  # new dimension keeps its short_name from file
    ]
    assert [(t["name"], t["description"]) for t in merged["dimensions"][0]["tags"]] == [
        ("REEL", "Keep tag description"),
        ("story", None),
    ]
    target_rec = _ok(client.get(f"/projects/{target_id}"))["recordings"][0]["id"]
    target_run = _ok(client.get(f"/recordings/{target_rec}"))["runs"][0]["id"]
    merged_tags = _tag_ids_by_name(merged)
    target_steps = _ok(client.get(f"/runs/{target_run}"))["candidates"]
    assert target_steps[0]["tags"] == [
        merged_tags["TYPE OF POST"]["REEL"],
        merged_tags["TYPE OF POST"]["story"],
        merged_tags["gesture"]["tap"],
    ]


def test_malformed_v2_project_files_are_refused_and_leave_nothing_behind(client: TestClient, video_factory) -> None:
    src_id, _rec, run_id, (s1,) = _seed_run(client, video_factory, name="Source", steps=1)
    scheme = _ok(client.post(f"/projects/{src_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel"]}))
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [scheme["dimensions"][0]["tags"][0]["id"]]}))
    good_zip = client.get(f"/projects/{src_id}/project-file").content

    target_id = _ok(client.post("/projects", json={"name": "Clean target"}))["id"]
    target_proj = _ok(client.get(f"/projects/{target_id}"))["project"]
    target_folder = storage.project_dir(target_proj["slug"], target_proj["id"])

    mutations = [
        lambda m: m.update(coding_scheme="not a list"),
        lambda m: m["coding_scheme"][0].update(name="   "),
        lambda m: m["coding_scheme"][0].update(name="a" * 61),
        lambda m: m["coding_scheme"][0].update(short_name=123),
        lambda m: m["coding_scheme"][0].update(short_name="s" * 25),
        lambda m: m["coding_scheme"][0].update(multiple="yes"),
        lambda m: m["coding_scheme"][0]["tags"][0].update(name="bad;tag"),
        lambda m: m["coding_scheme"].append({**m["coding_scheme"][0], "id": "other-id", "name": "TYPE"}),
        lambda m: m["coding_scheme"][0]["tags"].append({"id": "t2", "name": "REEL", "description": None}),
        lambda m: m["recordings"][0]["runs"][0]["steps"][0].update(tags=["non-existent-tag"]),
        lambda m: m["recordings"][0]["runs"][0]["steps"][0].update(tags="not-a-list"),
        lambda m: m["recordings"][0]["runs"][0]["steps"][0].update(
            tags=[m["coding_scheme"][0]["tags"][0]["id"], m["coding_scheme"][0]["tags"][0]["id"]]
        ),
    ]
    for mutate in mutations:
        bad_zip = _rewrite_manifest(good_zip, mutate)
        refused = client.post(
            f"/projects/{target_id}/project-file",
            files={"file": ("bad.stepthrough.zip", bad_zip, "application/zip")},
        )
        assert refused.status_code == 400 and "damaged" in refused.json()["detail"]
        assert _ok(client.get(f"/projects/{target_id}"))["recordings"] == []
        assert _ok(client.get(f"/projects/{target_id}/coding-scheme")) == {"id": None, "name": None, "description": None, "dimensions": []}
        assert not (target_folder / "recordings").exists() or not any((target_folder / "recordings").iterdir())


def test_v2_sample_imports_coding_scheme_and_step_tags(client: TestClient) -> None:
    sample = SAMPLES / "v2.stepthrough.zip"
    assert sample.is_file()
    project_id = _ok(client.post("/projects", json={"name": "From v2 sample"}))["id"]
    _ok(
        client.post(
            f"/projects/{project_id}/project-file",
            files={"file": (sample.name, sample.read_bytes(), "application/zip")},
        )
    )
    scheme = _ok(client.get(f"/projects/{project_id}/coding-scheme"))
    assert len(scheme["dimensions"]) >= 2
    rec_id = _ok(client.get(f"/projects/{project_id}"))["recordings"][0]["id"]
    run_id = _ok(client.get(f"/recordings/{rec_id}"))["runs"][0]["id"]
    run = _ok(client.get(f"/runs/{run_id}"))
    assert any(step["tags"] for step in run["candidates"])


# ── database migration & reset_db ──────────────────────────────────────────────────────────────────────────────


def test_init_db_migrates_old_database_and_reset_db_clears_coding_tables(monkeypatch, tmp_path) -> None:
    db_path = tmp_path / "legacy-coding.sqlite3"
    monkeypatch.setattr(database, "DB_PATH", db_path)
    # Create an older database with projects & candidate_frames but no coding scheme tables.
    with sqlite3.connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, created_at TEXT NOT NULL);
            CREATE TABLE recordings (
                id TEXT PRIMARY KEY, project_id TEXT NOT NULL, filename TEXT NOT NULL, slug TEXT NOT NULL,
                source_path TEXT NOT NULL, duration_ms INTEGER NOT NULL, width INTEGER NOT NULL,
                height INTEGER NOT NULL, fps REAL NOT NULL, created_at TEXT NOT NULL
            );
            CREATE TABLE detection_runs (
                id TEXT PRIMARY KEY, recording_id TEXT NOT NULL, status TEXT NOT NULL, detector_mode TEXT NOT NULL,
                tolerance REAL NOT NULL, min_scene_gap_ms INTEGER NOT NULL, sample_fps REAL,
                extract_offset_ms INTEGER NOT NULL, progress REAL NOT NULL DEFAULT 0, message TEXT,
                candidate_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, started_at TEXT,
                completed_at TEXT, updated_at TEXT NOT NULL, export_bundle_id TEXT
            );
            CREATE TABLE export_bundles (
                id TEXT PRIMARY KEY, run_id TEXT NOT NULL, output_dir TEXT NOT NULL, zip_path TEXT NOT NULL,
                item_count INTEGER NOT NULL, created_at TEXT NOT NULL, retained INTEGER NOT NULL DEFAULT 0
            );
            """
        )

    database.init_db()
    database.init_db()  # idempotent
    with sqlite3.connect(db_path) as conn:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()}
        indexes = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'").fetchall()}
    assert {"tag_dimensions", "tags", "step_tags"} <= tables
    assert {"idx_tag_dimensions_project_id", "idx_tags_dimension_id", "idx_step_tags_tag_id"} <= indexes

    # Seed coding data and verify reset_db drops & recreates the tables cleanly while keeping accounts.
    project = repository.create_project("Before reset")
    coding.create_dimension(project["id"], name="Type", tags=["reel"])
    assert len(coding.get_scheme(project["id"])["dimensions"]) == 1

    database.reset_db()
    with database.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM tag_dimensions").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM tags").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM step_tags").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM users WHERE id = 'local'").fetchone()[0] == 1


def test_init_db_adds_short_name_column_to_157_database_keeping_data(monkeypatch, tmp_path) -> None:
    db_path = tmp_path / "v157-coding.sqlite3"
    monkeypatch.setattr(database, "DB_PATH", db_path)
    # A 1.5.7 database has tag_dimensions without short_name and already holds dimensions and tags.
    with sqlite3.connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, created_at TEXT NOT NULL);
            CREATE TABLE tag_dimensions (
                id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL,
                description TEXT, multiple INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL, created_at TEXT NOT NULL
            );
            CREATE TABLE tags (
                id TEXT PRIMARY KEY, dimension_id TEXT NOT NULL, name TEXT NOT NULL,
                description TEXT, position INTEGER NOT NULL, created_at TEXT NOT NULL
            );
            INSERT INTO projects (id, name, slug, created_at) VALUES ('p1', 'Existing', 'existing', '2026-01-01T00:00:00+00:00');
            INSERT INTO tag_dimensions (id, project_id, name, description, multiple, position, created_at)
                VALUES ('d1', 'p1', 'Did they finish?', 'Watched to the end', 0, 0, '2026-01-01T00:00:00+00:00');
            INSERT INTO tags (id, dimension_id, name, description, position, created_at)
                VALUES ('t1', 'd1', 'yes', NULL, 0, '2026-01-01T00:00:00+00:00');
            """
        )

    database.init_db()
    database.init_db()  # idempotent

    scheme = coding.get_scheme("p1")
    assert len(scheme["dimensions"]) == 1
    dim = scheme["dimensions"][0]
    assert (dim["id"], dim["name"], dim["short_name"], dim["description"], dim["multiple"]) == (
        "d1",
        "Did they finish?",
        None,
        "Watched to the end",
        False,
    )
    assert [t["name"] for t in dim["tags"]] == ["yes"]

    updated = coding.update_dimension("p1", "d1", fields={"short_name": "finished"})
    assert updated["dimensions"][0]["short_name"] == "finished"


# ── live events in a shared account ────────────────────────────────────────────────────────────────────────────


def test_shared_account_live_events_for_coding_scheme_and_step_tags(client: TestClient, video_factory, monkeypatch) -> None:
    monkeypatch.setattr(main.app.state, "auth_mode", "password")
    monkeypatch.setattr(accounts, "PASSWORD_ITERATIONS", 1000)
    monkeypatch.setattr(account_routes, "login_limiter", accounts.LoginLimiter())
    create_account("group", tags=["shared"], password=PASSWORD)

    a = client
    b = TestClient(main.app)
    try:
        a.headers.update({live.CLIENT_HEADER: "browser-a"})
        b.headers.update({live.CLIENT_HEADER: "browser-b"})
        _ok(a.post("/auth/login", json={"name": "group", "password": PASSWORD}))
        _ok(b.post("/auth/login", json={"name": "group", "password": PASSWORD}))

        project_id, _rec, run_id, (s1, s2) = _seed_run(a, video_factory, name="Shared coding", steps=2)
        since = _ok(b.get("/me/live"))

        # Scheme CRUD emits kind "coding_scheme".
        scheme = _ok(a.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Post", "tags": ["reel"]}))
        dim_id = scheme["dimensions"][0]["id"]
        tag_id = scheme["dimensions"][0]["tags"][0]["id"]
        _ok(a.patch(f"/projects/{project_id}/coding-scheme/dimensions/{dim_id}", json={"description": "desc"}))
        scheme = _ok(a.post(f"/projects/{project_id}/coding-scheme/dimensions/{dim_id}/tags", json={"name": "story"}))
        tag2_id = scheme["dimensions"][0]["tags"][1]["id"]
        _ok(a.patch(f"/projects/{project_id}/coding-scheme/tags/{tag2_id}", json={"name": "stories"}))

        feed = _ok(b.get("/me/live", params={"after": since["seq"], "epoch": since["epoch"], "wait": 0}))
        scheme_events = [e for e in feed["events"] if e["kind"] != "state"]
        assert [e["kind"] for e in scheme_events] == ["coding_scheme"] * 4
        assert all(e["project_id"] == project_id and e["by"] == "browser-a" for e in scheme_events)

        # Tagging one step emits kind "candidate" with the serialised candidate.
        since = feed
        _ok(a.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tag_id]}))
        feed = _ok(b.get("/me/live", params={"after": since["seq"], "epoch": since["epoch"], "wait": 0}))
        events = [e for e in feed["events"] if e["kind"] != "state"]
        assert [e["kind"] for e in events] == ["candidate"]
        assert events[0]["candidate"]["id"] == s1 and events[0]["candidate"]["tags"] == [tag_id]

        # Tagging several steps emits kind "run".
        since = feed
        _ok(a.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1, s2], "add": [tag2_id]}))
        feed = _ok(b.get("/me/live", params={"after": since["seq"], "epoch": since["epoch"], "wait": 0}))
        events = [e for e in feed["events"] if e["kind"] != "state"]
        assert [e["kind"] for e in events] == ["run"]
        assert events[0]["run_id"] == run_id

        # Deleting a tag and a dimension also emit "coding_scheme" with removed=True.
        since = feed
        _ok(a.delete(f"/projects/{project_id}/coding-scheme/tags/{tag2_id}"))
        _ok(a.delete(f"/projects/{project_id}/coding-scheme/dimensions/{dim_id}"))
        feed = _ok(b.get("/me/live", params={"after": since["seq"], "epoch": since["epoch"], "wait": 0}))
        events = [e for e in feed["events"] if e["kind"] != "state"]
        assert [e["kind"] for e in events] == ["coding_scheme", "coding_scheme"]
        assert all(e.get("removed") is True for e in events)
    finally:
        b.close()
        time.sleep(0.01)


# ── order helper, delete guards and project file snapshot consistency ─────────────────────────────────────────


def test_reorder_from_handles_concurrent_additions_deletions_and_conflicts() -> None:
    # Nothing changed.
    assert coding._reorder_from(["a", "b", "c"], "c", 1, ["a", "b", "c"]) == ["a", "c", "b"]

    # A tag added at the end meanwhile stays at the end.
    assert coding._reorder_from(["a", "b", "c", "d"], "c", 0, ["a", "b", "c"]) == ["c", "a", "b", "d"]
    assert coding._reorder_from(["a", "b", "c", "d"], "a", 2, ["a", "b", "c"]) == ["b", "c", "a", "d"]

    # A tag added in the middle meanwhile stays next to the item it follows now.
    assert coding._reorder_from(["a", "x", "b", "c"], "c", 1, ["a", "b", "c"]) == ["a", "c", "x", "b"]
    assert coding._reorder_from(["a", "x", "b", "c"], "b", 2, ["a", "b", "c"]) == ["a", "x", "c", "b"]

    # The neighbour before the target was deleted: lands after the nearest earlier item that still exists, or at 0.
    assert coding._reorder_from(["a", "c", "d"], "d", 2, ["a", "b", "c", "d"]) == ["a", "d", "c"]
    assert coding._reorder_from(["b", "c"], "c", 1, ["a", "b", "c"]) == ["c", "b"]

    # Moved to the start and to the end.
    assert coding._reorder_from(["x", "a", "b", "c"], "c", 0, ["a", "b", "c"]) == ["c", "x", "a", "b"]
    assert coding._reorder_from(["a", "b", "c"], "a", 2, ["a", "b", "c"]) == ["b", "c", "a"]
    assert coding._reorder_from(["a", "b", "c"], "a", 99, ["a", "b", "c"]) == ["b", "c", "a"]

    # Refused when items known to both are already in another relative order.
    with pytest.raises(coding.CodingError) as exc_info:
        coding._reorder_from(["b", "a", "c"], "c", 0, ["a", "b", "c"])
    assert exc_info.value.status_code == 409
    assert exc_info.value.detail == "The order was changed in another browser meanwhile, so it was left as it is."


def test_delete_guards_refuse_unseen_uses_and_tags_for_any_account(client: TestClient, video_factory) -> None:
    project_id, _rec, run_id, (s1, s2, s3) = _seed_run(client, video_factory, name="Delete guards", steps=3)
    scheme = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "gesture", "tags": ["reel", "tap"]},
        )
    )
    dim_id = scheme["dimensions"][0]["id"]
    reel_id, tap_id = [t["id"] for t in scheme["dimensions"][0]["tags"]]

    # Tag on 1 step: seen_uses=0 is refused with singular "1 step".
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [reel_id]}))
    refused_one = client.delete(f"/projects/{project_id}/coding-scheme/tags/{reel_id}", params={"seen_uses": 0})
    assert refused_one.status_code == 409
    assert refused_one.json()["detail"] == "“reel” is on 1 step by now, so it was not deleted."

    # Tag on 3 steps: seen_uses=1 is refused with plural "3 steps"; seen_uses=3 or higher succeeds.
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s2, s3], "add": [reel_id]}))
    refused_three = client.delete(f"/projects/{project_id}/coding-scheme/tags/{reel_id}", params={"seen_uses": 1})
    assert refused_three.status_code == 409
    assert refused_three.json()["detail"] == "“reel” is on 3 steps by now, so it was not deleted."
    _ok(client.delete(f"/projects/{project_id}/coding-scheme/tags/{reel_id}", params={"seen_uses": 5}))

    # Dimension guard: refused when there are more tags or more uses than seen; fewer or equal succeeds.
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tap_id]}))
    refused_tags = client.delete(
        f"/projects/{project_id}/coding-scheme/dimensions/{dim_id}",
        params={"seen_tags": 0, "seen_uses": 1},
    )
    assert refused_tags.status_code == 409
    assert refused_tags.json()["detail"] == "“gesture” was used or added to in another browser meanwhile, so it was not deleted."

    refused_uses = client.delete(
        f"/projects/{project_id}/coding-scheme/dimensions/{dim_id}",
        params={"seen_tags": 1, "seen_uses": 0},
    )
    assert refused_uses.status_code == 409
    assert refused_uses.json()["detail"] == "“gesture” was used or added to in another browser meanwhile, so it was not deleted."

    _ok(
        client.delete(
            f"/projects/{project_id}/coding-scheme/dimensions/{dim_id}",
            params={"seen_tags": 2, "seen_uses": 2},
        )
    )
    # The coding scheme stays, empty, after its last dimension is deleted: its runs use it.
    emptied = _ok(client.get(f"/projects/{project_id}/coding-scheme"))
    assert (emptied["name"], emptied["dimensions"]) == ("Coding scheme", [])


def test_project_file_stream_ignores_tags_added_after_scheme_snapshot(
    client: TestClient, video_factory, monkeypatch
) -> None:
    """A tag created and applied between reading the scheme and reading step_tags must not break the exported zip."""
    project_id, _rec, run_id, (s1,) = _seed_run(client, video_factory, name="Snapshot race", steps=1)
    scheme = _ok(
        client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel"]})
    )
    reel_id = scheme["dimensions"][0]["tags"][0]["id"]
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [reel_id]}))

    real_list_recordings = project_file.list_recordings
    injected = False

    def list_recordings_with_concurrent_tag(pid: str):
        nonlocal injected
        if not injected and pid == project_id:
            injected = True
            # Runs right after _plan read the coding scheme and before it reads step_tags.
            later = coding.create_dimension(project_id, name="Late dimension", tags=["late tag"])
            late_tag_id = next(d for d in later["dimensions"] if d["name"] == "Late dimension")["tags"][0]["id"]
            coding.apply_step_tags(project_id, run_id, candidate_ids=[s1], add=[late_tag_id], remove=[], user_id="local")
        return real_list_recordings(pid)

    monkeypatch.setattr(project_file, "list_recordings", list_recordings_with_concurrent_tag)
    data = client.get(f"/projects/{project_id}/project-file").content
    assert injected

    # The exported file is self-consistent and imports cleanly into a new project.
    imported = _ok(
        client.post("/projects/project-file", files={"file": ("snapshot.stepthrough.zip", data, "application/zip")})
    )
    new_scheme = _ok(client.get(f"/projects/{imported['id']}/coding-scheme"))
    assert [d["name"] for d in new_scheme["dimensions"]] == ["Type"]
    rec_id = _ok(client.get(f"/projects/{imported['id']}"))["recordings"][0]["id"]
    new_run_id = _ok(client.get(f"/recordings/{rec_id}"))["runs"][0]["id"]
    steps = _ok(client.get(f"/runs/{new_run_id}"))["candidates"]
    assert steps[0]["tags"] == [new_scheme["dimensions"][0]["tags"][0]["id"]]
