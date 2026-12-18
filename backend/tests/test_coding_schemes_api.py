"""Several coding schemes per project, one per run: the scheme routes, switching a run, hidden tags, review and export."""

from __future__ import annotations

import csv
import json
import time

from fastapi.testclient import TestClient

from app import account_routes, accounts, codebook, coding, live, main, repository, storage
from app.user_admin import create_account

PASSWORD = "test coding schemes password"


def _ok(response):
    assert response.status_code in (200, 204), response.text
    return response.json() if response.status_code == 200 else None


def _project(client: TestClient, name: str = "Schemes") -> str:
    return _ok(client.post("/projects", json={"name": name}))["id"]


def _seed_run(client: TestClient, video_factory, *, name: str = "Schemes", steps: int = 2) -> tuple[str, str, str, list[str]]:
    project_id = _project(client, name)
    video = video_factory(f"{name.lower().replace(' ', '-')}.mp4", ["red", "blue", "green"])
    recording_id = _ok(
        client.post(
            "/recordings/import",
            data={"project_id": project_id},
            files={"file": (video.name, video.read_bytes(), "video/mp4")},
        )
    )["id"]
    run_id, step_ids = _manual_run(client, recording_id, steps)
    return project_id, recording_id, run_id, step_ids


def _manual_run(client: TestClient, recording_id: str, steps: int) -> tuple[str, list[str]]:
    run_id = _ok(client.post(f"/recordings/{recording_id}/runs/manual"))["id"]
    step_ids = [
        _ok(client.post(f"/runs/{run_id}/candidates/manual", json={"timestamp_ms": 400 + 800 * i}))["id"]
        for i in range(steps)
    ]
    return run_id, step_ids


def _tag_ids(scheme: dict) -> dict[str, dict[str, str]]:
    return {dim["name"]: {tag["name"]: tag["id"] for tag in dim["tags"]} for dim in scheme["dimensions"]}


def _step_tags(client: TestClient, run_id: str) -> dict[str, list[str]]:
    return {candidate["id"]: candidate["tags"] for candidate in _ok(client.get(f"/runs/{run_id}"))["candidates"]}


def _names(client: TestClient, project_id: str) -> list[str]:
    return [item["name"] for item in _ok(client.get(f"/projects/{project_id}/coding-schemes"))["schemes"]]


def test_schemes_are_listed_created_renamed_moved_and_deleted(client: TestClient) -> None:
    project_id = _project(client)
    assert _ok(client.get(f"/projects/{project_id}/coding-schemes")) == {"schemes": []}
    empty = _ok(client.get(f"/projects/{project_id}/coding-scheme"))
    assert empty["id"] is None and empty["name"] is None and empty["dimensions"] == []

    first = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "  First   pass "}))
    assert first == {
        "id": first["id"],
        "name": "First pass",
        "description": None,
        "position": 0,
        "dimension_count": 0,
        "run_count": 0,
        "dimension_names": [],
        "tag_counts": [],
    }
    second = _ok(
        client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Second pass", "description": "for later"})
    )
    assert second["position"] == 1 and second["description"] == "for later"

    # Names are unique in the project, compared without case, and cannot be empty or too long.
    assert client.post(f"/projects/{project_id}/coding-schemes", json={"name": "first PASS"}).status_code == 409
    assert client.post(f"/projects/{project_id}/coding-schemes", json={"name": "   "}).status_code == 422
    too_long = "x" * (coding.MAX_SCHEME_NAME_LENGTH + 1)
    assert client.post(f"/projects/{project_id}/coding-schemes", json={"name": too_long}).status_code == 422
    assert _names(client, project_id) == ["First pass", "Second pass"]

    # One scheme with its name and description.
    shown = _ok(client.get(f"/projects/{project_id}/coding-schemes/{second['id']}"))
    assert (shown["id"], shown["name"], shown["description"], shown["dimensions"]) == (
        second["id"],
        "Second pass",
        "for later",
        [],
    )
    # Today's route acts on the first scheme.
    assert _ok(client.get(f"/projects/{project_id}/coding-scheme"))["id"] == first["id"]

    renamed = _ok(client.patch(f"/projects/{project_id}/coding-schemes/{second['id']}", json={"name": "Second look"}))
    assert renamed["name"] == "Second look" and renamed["description"] == "for later"
    assert (
        client.patch(f"/projects/{project_id}/coding-schemes/{second['id']}", json={"name": "FIRST pass"}).status_code
        == 409
    )
    cleared = _ok(client.patch(f"/projects/{project_id}/coding-schemes/{second['id']}", json={"description": None}))
    assert cleared["description"] is None and cleared["name"] == "Second look"

    # Moving the second to the front makes it the first scheme, which today's routes then act on.
    moved = _ok(client.patch(f"/projects/{project_id}/coding-schemes/{second['id']}", json={"position": 0}))
    assert moved["position"] == 0
    assert _names(client, project_id) == ["Second look", "First pass"]
    assert _ok(client.get(f"/projects/{project_id}/coding-scheme"))["id"] == second["id"]

    assert client.delete(f"/projects/{project_id}/coding-schemes/{first['id']}").status_code == 204
    assert _names(client, project_id) == ["Second look"]
    assert client.get(f"/projects/{project_id}/coding-schemes/{first['id']}").status_code == 404
    assert client.delete(f"/projects/{project_id}/coding-schemes/{first['id']}").status_code == 404
    assert client.patch(f"/projects/{project_id}/coding-schemes/{first['id']}", json={"name": "Gone"}).status_code == 404

    # A scheme of another project is not found here.
    other_id = _project(client, "Other")
    other = _ok(client.post(f"/projects/{other_id}/coding-schemes", json={"name": "Elsewhere"}))
    assert client.get(f"/projects/{project_id}/coding-schemes/{other['id']}").status_code == 404
    assert client.delete(f"/projects/{project_id}/coding-schemes/{other['id']}").status_code == 404


def test_a_scheme_a_run_uses_cannot_be_deleted_and_run_summaries_name_it(client: TestClient, video_factory) -> None:
    project_id, recording_id, run_id, _steps = _seed_run(client, video_factory, name="In use")
    summary = _ok(client.get(f"/runs/{run_id}/summary"))
    assert summary["coding_scheme_id"] is None and summary["coding_scheme_name"] is None

    # The first dimension through today's route makes the project's scheme, which the run then uses.
    scheme = _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel"]}))
    assert scheme["name"] == coding.DEFAULT_SCHEME_NAME and scheme["id"]
    (listed,) = _ok(client.get(f"/projects/{project_id}/coding-schemes"))["schemes"]
    assert (listed["id"], listed["dimension_count"], listed["run_count"]) == (scheme["id"], 1, 1)

    summary = _ok(client.get(f"/runs/{run_id}/summary"))
    assert summary["coding_scheme_id"] == scheme["id"]
    assert summary["coding_scheme_name"] == coding.DEFAULT_SCHEME_NAME
    (in_recording,) = _ok(client.get(f"/recordings/{recording_id}"))["runs"]
    assert (in_recording["coding_scheme_id"], in_recording["coding_scheme_name"]) == (
        scheme["id"],
        coding.DEFAULT_SCHEME_NAME,
    )
    detail = _ok(client.get(f"/runs/{run_id}"))["summary"]
    assert detail["coding_scheme_id"] == scheme["id"]

    # A new run of the project gets its first scheme too.
    new_run = _ok(client.post(f"/recordings/{recording_id}/runs/manual"))
    assert new_run["coding_scheme_id"] == scheme["id"]

    spare = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Spare"}))
    refused = client.delete(f"/projects/{project_id}/coding-schemes/{scheme['id']}")
    assert refused.status_code == 409 and isinstance(refused.json()["detail"], str)
    assert client.delete(f"/projects/{project_id}/coding-schemes/{spare['id']}").status_code == 204
    assert _names(client, project_id) == [coding.DEFAULT_SCHEME_NAME]


def test_copying_a_scheme_copies_dimensions_and_tags_but_no_step_tags(client: TestClient, video_factory) -> None:
    project_id, _rec, run_id, (step, _other) = _seed_run(client, video_factory, name="Copies")
    _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Type", "short_name": "type", "description": "Post format", "multiple": False, "tags": ["reel", "story"]},
        )
    )
    source = _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Gesture", "tags": ["tap"]}))
    tags = _tag_ids(source)
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step], "add": [tags["Type"]["reel"]]}))

    copied = _ok(client.post(f"/projects/{project_id}/coding-schemes/{source['id']}/copy"))
    assert copied["name"] == f"{coding.DEFAULT_SCHEME_NAME} (copy)"
    assert (copied["dimension_count"], copied["run_count"]) == (2, 0)
    again = _ok(client.post(f"/projects/{project_id}/coding-schemes/{source['id']}/copy", json={}))
    assert again["name"] == f"{coding.DEFAULT_SCHEME_NAME} (copy 2)"
    named = _ok(client.post(f"/projects/{project_id}/coding-schemes/{source['id']}/copy", json={"name": "Mine"}))
    assert named["name"] == "Mine"
    assert client.post(f"/projects/{project_id}/coding-schemes/{source['id']}/copy", json={"name": "mine"}).status_code == 409

    shown = _ok(client.get(f"/projects/{project_id}/coding-schemes/{copied['id']}"))
    original = _ok(client.get(f"/projects/{project_id}/coding-schemes/{source['id']}"))

    def fields(scheme: dict) -> list:
        return [
            (d["name"], d["short_name"], d["description"], d["multiple"], d["column"], [t["name"] for t in d["tags"]])
            for d in scheme["dimensions"]
        ]

    assert fields(shown) == fields(original)
    old_ids = {d["id"] for d in original["dimensions"]} | {t["id"] for d in original["dimensions"] for t in d["tags"]}
    new_ids = {d["id"] for d in shown["dimensions"]} | {t["id"] for d in shown["dimensions"] for t in d["tags"]}
    assert not old_ids & new_ids
    assert all(t["step_count"] == 0 for d in shown["dimensions"] for t in d["tags"])
    assert original["dimensions"][0]["tags"][0]["step_count"] == 1

    # Creating with copy_of does the same; an unknown scheme to copy is not found.
    made = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Made", "copy_of": source["id"]}))
    assert made["dimension_count"] == 2
    assert client.post(f"/projects/{project_id}/coding-schemes", json={"name": "No", "copy_of": "nope"}).status_code == 404
    assert client.post(f"/projects/{project_id}/coding-schemes/nope/copy").status_code == 404

    # A long name is shortened to make room for the ending.
    long_name = "L" * coding.MAX_SCHEME_NAME_LENGTH
    long_one = _ok(client.patch(f"/projects/{project_id}/coding-schemes/{named['id']}", json={"name": long_name}))
    long_copy = _ok(client.post(f"/projects/{project_id}/coding-schemes/{long_one['id']}/copy"))
    assert len(long_copy["name"]) <= coding.MAX_SCHEME_NAME_LENGTH and long_copy["name"].endswith(" (copy)")


def test_dimension_and_tag_routes_for_one_scheme_and_todays_routes_on_the_first(client: TestClient) -> None:
    project_id = _project(client, "Per scheme")
    first = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "First"}))
    second = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Second"}))
    base = f"/projects/{project_id}/coding-schemes/{second['id']}"

    in_second = _ok(client.post(f"{base}/dimensions", json={"name": "Mood", "tags": ["calm"]}))
    assert (in_second["id"], in_second["name"]) == (second["id"], "Second")
    dim_id = in_second["dimensions"][0]["id"]
    # Dimension names are unique within a scheme, not the project.
    in_first = _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Mood", "tags": ["calm"]}))
    assert in_first["id"] == first["id"]
    first_dim_id = in_first["dimensions"][0]["id"]
    assert client.post(f"{base}/dimensions", json={"name": "MOOD"}).status_code == 409

    assert [d["id"] for d in _ok(client.get(f"/projects/{project_id}/coding-scheme"))["dimensions"]] == [first_dim_id]
    assert [d["id"] for d in _ok(client.get(base))["dimensions"]] == [dim_id]

    renamed = _ok(client.patch(f"{base}/dimensions/{dim_id}", json={"name": "Feeling", "multiple": False}))
    assert renamed["dimensions"][0]["name"] == "Feeling" and renamed["dimensions"][0]["multiple"] is False
    # A dimension of the second scheme is not found through the first (nor through today's routes).
    assert client.patch(f"/projects/{project_id}/coding-schemes/{first['id']}/dimensions/{dim_id}", json={"name": "X"}).status_code == 404
    assert client.patch(f"/projects/{project_id}/coding-scheme/dimensions/{dim_id}", json={"name": "X"}).status_code == 404
    assert client.post(f"/projects/{project_id}/coding-scheme/dimensions/{dim_id}/tags", json={"name": "X"}).status_code == 404

    with_tag = _ok(client.post(f"{base}/dimensions/{dim_id}/tags", json={"name": "tense", "description": "on edge"}))
    tag_id = _tag_ids(with_tag)["Feeling"]["tense"]
    assert client.patch(f"/projects/{project_id}/coding-scheme/tags/{tag_id}", json={"name": "X"}).status_code == 404
    assert client.delete(f"/projects/{project_id}/coding-scheme/tags/{tag_id}").status_code == 404
    updated = _ok(client.patch(f"{base}/tags/{tag_id}", json={"name": "tight", "position": 0}))
    assert [t["name"] for t in updated["dimensions"][0]["tags"]] == ["tight", "calm"]
    after_delete = _ok(client.delete(f"{base}/tags/{tag_id}"))
    assert [t["name"] for t in after_delete["dimensions"][0]["tags"]] == ["calm"]
    emptied = _ok(client.delete(f"{base}/dimensions/{dim_id}"))
    assert (emptied["id"], emptied["dimensions"]) == (second["id"], [])

    # The first scheme kept its dimension all along.
    assert [d["id"] for d in _ok(client.get(f"/projects/{project_id}/coding-scheme"))["dimensions"]] == [first_dim_id]

    # A scheme that is not in the project.
    other_id = _project(client, "Elsewhere")
    elsewhere = _ok(client.post(f"/projects/{other_id}/coding-schemes", json={"name": "Theirs"}))
    for scheme_id in ("nope", elsewhere["id"]):
        refused = client.post(f"/projects/{project_id}/coding-schemes/{scheme_id}/dimensions", json={"name": "No"})
        assert refused.status_code == 404
    assert _ok(client.get(f"/projects/{other_id}/coding-scheme"))["dimensions"] == []


def test_codebook_download_check_and_import_for_a_second_scheme(client: TestClient) -> None:
    project_id = _ok(client.post("/projects", json={"name": "Codebook study"}))["id"]
    _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel"]}))
    second = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Platforms"}))
    base = f"/projects/{project_id}/coding-schemes/{second['id']}"

    assert client.get(f"{base}.csv").status_code == 404

    data = "dimension,tag,tags_per_step\nPlatform,TikTok,one\nPlatform,Instagram,\n".encode("utf-8")
    check = _ok(client.post(f"{base}/import/check", files={"file": ("codebook.csv", data, "text/csv")}))
    assert check["problems"] == [] and [d["name"] for d in check["new_dimensions"]] == ["Platform"]
    imported = _ok(
        client.post(
            f"{base}/import",
            files={"file": ("codebook.csv", data, "text/csv")},
            data={"seen": check["seen"], "use_file": "[]"},
        )
    )
    assert imported["id"] == second["id"]
    assert [(d["name"], d["multiple"], [t["name"] for t in d["tags"]]) for d in imported["dimensions"]] == [
        ("Platform", False, ["TikTok", "Instagram"])
    ]
    # The first scheme is as it was; checking the same file against it would add the dimension there.
    assert [d["name"] for d in _ok(client.get(f"/projects/{project_id}/coding-scheme"))["dimensions"]] == ["Type"]
    old_check = _ok(
        client.post(f"/projects/{project_id}/coding-scheme/import/check", files={"file": ("codebook.csv", data, "text/csv")})
    )
    assert [d["name"] for d in old_check["new_dimensions"]] == ["Platform"]
    assert [m["dimension"] for m in old_check["missing"]] == ["Type"]
    again = _ok(client.post(f"{base}/import/check", files={"file": ("codebook.csv", data, "text/csv")}))
    assert again["new_dimensions"] == [] and again["missing"] == []

    download = client.get(f"{base}.csv")
    assert download.status_code == 200
    assert download.content.startswith(b"\xef\xbb\xbf")
    assert 'filename="codebook-study-platforms.csv"' in download.headers["content-disposition"]
    text = download.content.decode("utf-8-sig")
    assert "Platform" in text and "TikTok" in text and "reel" not in text
    old_download = client.get(f"/projects/{project_id}/coding-scheme.csv")
    assert 'filename="codebook-study-coding-scheme.csv"' in old_download.headers["content-disposition"]
    old_text = old_download.content.decode("utf-8-sig")
    assert "reel" in old_text and "Platform" not in old_text

    # Far too large a file is refused before it is read, here too; a scheme not in the project is not found.
    large = b"dimension,tag\n" + b"x" * (codebook.MAX_CODEBOOK_BYTES + 512 * 1024)
    for path in ("import/check", "import"):
        response = client.post(f"{base}/{path}", files={"file": ("large.csv", large, "text/csv")}, data={"seen": "x"})
        assert response.status_code == 413
        assert response.json()["detail"] == codebook.TOO_LARGE
    missing = f"/projects/{project_id}/coding-schemes/nope"
    assert client.post(f"{missing}/import/check", files={"file": ("codebook.csv", data, "text/csv")}).status_code == 404
    assert (
        client.post(
            f"{missing}/import", files={"file": ("codebook.csv", data, "text/csv")}, data={"seen": check["seen"]}
        ).status_code
        == 404
    )
    assert client.get(f"{missing}.csv").status_code == 404


def test_switching_a_run_hides_its_tags_and_can_bring_them_over(client: TestClient, video_factory) -> None:
    project_id, _rec, run_id, (step_a, step_b) = _seed_run(client, video_factory, name="Switching")
    _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel", "story"]}))
    first = _ok(
        client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Gesture", "multiple": False, "tags": ["tap"]})
    )
    old = _tag_ids(first)
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_a], "add": [old["Type"]["reel"], old["Gesture"]["tap"]]}))
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_b], "add": [old["Type"]["story"]]}))

    second = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Second"}))
    base = f"/projects/{project_id}/coding-schemes/{second['id']}"
    _ok(client.post(f"{base}/dimensions", json={"name": "type", "tags": ["REEL", "carousel"]}))
    new = _tag_ids(_ok(client.post(f"{base}/dimensions", json={"name": "Other", "tags": ["x"]})))

    shown = _ok(client.get(f"/runs/{run_id}/coding-scheme"))
    assert shown == {
        "coding_scheme_id": first["id"],
        "coding_scheme_name": coding.DEFAULT_SCHEME_NAME,
        "brought_over": 0,
        "hidden": [],
    }

    # Switching without bringing over: the old tags stay, out of sight.
    switched = _ok(client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": second["id"]}))
    assert switched == {
        "coding_scheme_id": second["id"],
        "coding_scheme_name": "Second",
        "brought_over": 0,
        "hidden": [{"scheme_id": first["id"], "scheme_name": coding.DEFAULT_SCHEME_NAME, "step_count": 2}],
    }
    assert _step_tags(client, run_id) == {step_a: [], step_b: []}
    summary = _ok(client.get(f"/runs/{run_id}/summary"))
    assert (summary["coding_scheme_id"], summary["coding_scheme_name"]) == (second["id"], "Second")
    assert _ok(client.get(f"/runs/{run_id}/coding-scheme"))["hidden"] == switched["hidden"]

    # Only the tags of the run's scheme can be given to its steps.
    refused = client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_a], "add": [old["Type"]["story"]]})
    assert refused.status_code == 422
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_b], "add": [new["Other"]["x"]]}))

    # Switching back shows the old tags again; those of the second scheme are hidden now.
    back = _ok(client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": first["id"]}))
    assert back["hidden"] == [{"scheme_id": second["id"], "scheme_name": "Second", "step_count": 1}]
    tags = _step_tags(client, run_id)
    assert sorted(tags[step_a]) == sorted([old["Type"]["reel"], old["Gesture"]["tap"]])
    assert tags[step_b] == [old["Type"]["story"]]

    # Bringing over: dimension and tag names that match, whatever their case.
    brought = _ok(client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": second["id"], "bring_over": True}))
    assert brought["brought_over"] == 1
    reel = _tag_ids(_ok(client.get(base)))["type"]["REEL"]
    assert _step_tags(client, run_id) == {step_a: [reel], step_b: [new["Other"]["x"]]}
    assert brought["hidden"] == [{"scheme_id": first["id"], "scheme_name": coding.DEFAULT_SCHEME_NAME, "step_count": 2}]

    # The same scheme again changes nothing; schemes not in the project are not found.
    same = _ok(client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": second["id"], "bring_over": True}))
    assert (same["coding_scheme_id"], same["brought_over"]) == (second["id"], 0)
    other_id = _project(client, "Not this one")
    elsewhere = _ok(client.post(f"/projects/{other_id}/coding-schemes", json={"name": "Theirs"}))
    for scheme_id in ("nope", elsewhere["id"]):
        assert client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": scheme_id}).status_code == 404
    assert _ok(client.get(f"/runs/{run_id}/summary"))["coding_scheme_id"] == second["id"]

    # The schemes count the run where it is now.
    counts = {item["id"]: item["run_count"] for item in _ok(client.get(f"/projects/{project_id}/coding-schemes"))["schemes"]}
    assert counts == {first["id"]: 0, second["id"]: 1}


def test_hidden_tags_are_listed_and_removed(client: TestClient, video_factory) -> None:
    project_id, _rec, run_id, (step_a, step_b) = _seed_run(client, video_factory, name="Hidden")
    first = _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel", "story"]}))
    old = _tag_ids(first)
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_a], "add": [old["Type"]["reel"], old["Type"]["story"]]}))
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_b], "add": [old["Type"]["story"]]}))
    second = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Second", "copy_of": first["id"]}))
    third = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Third", "copy_of": first["id"]}))

    _ok(client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": second["id"], "bring_over": True}))
    _ok(client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": third["id"]}))
    hidden = _ok(client.get(f"/runs/{run_id}/coding-scheme"))["hidden"]
    assert sorted((item["scheme_name"], item["step_count"]) for item in hidden) == [
        (coding.DEFAULT_SCHEME_NAME, 2),
        ("Second", 2),
    ]

    # Not the tags of the run's own scheme; one scheme at a time, or all of them.
    third_reel = _tag_ids(_ok(client.get(f"/projects/{project_id}/coding-schemes/{third['id']}")))["Type"]["reel"]
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_a], "add": [third_reel]}))
    assert client.delete(f"/runs/{run_id}/hidden-tags", params={"scheme_id": third["id"]}).status_code == 422
    assert _ok(client.delete(f"/runs/{run_id}/hidden-tags", params={"scheme_id": second["id"]})) == {"removed": 3}
    assert [item["scheme_id"] for item in _ok(client.get(f"/runs/{run_id}/coding-scheme"))["hidden"]] == [first["id"]]
    assert _ok(client.delete(f"/runs/{run_id}/hidden-tags")) == {"removed": 3}
    assert _ok(client.get(f"/runs/{run_id}/coding-scheme"))["hidden"] == []
    assert _ok(client.delete(f"/runs/{run_id}/hidden-tags")) == {"removed": 0}
    assert _step_tags(client, run_id) == {step_a: [third_reel], step_b: []}

    # Switching back finds nothing left in the first scheme.
    _ok(client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": first["id"]}))
    assert _step_tags(client, run_id) == {step_a: [], step_b: []}


def test_review_from_gives_an_untagged_run_the_scheme_of_the_source(client: TestClient, video_factory) -> None:
    project_id, recording_id, source_run, source_steps = _seed_run(client, video_factory, name="Review", steps=2)
    first = _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel"]}))
    second = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Second"}))
    second_tags = _tag_ids(
        _ok(client.post(f"/projects/{project_id}/coding-schemes/{second['id']}/dimensions", json={"name": "Mood", "tags": ["calm"]}))
    )
    _ok(client.put(f"/runs/{source_run}/coding-scheme", json={"coding_scheme_id": second["id"]}))
    _ok(client.post(f"/runs/{source_run}/tags", json={"candidate_ids": [source_steps[0]], "add": [second_tags["Mood"]["calm"]]}))

    def review(target_run: str, target_steps: list[str]) -> dict:
        pairs = [{"source_candidate_id": s, "target_candidate_id": t} for s, t in zip(source_steps, target_steps)]
        return _ok(client.post(f"/runs/{target_run}/review-from", json={"source_run_id": source_run, "pairs": pairs}))

    # A run without tags takes the source's scheme, and its tags come too.
    target_run, target_steps = _manual_run(client, recording_id, 2)
    assert _ok(client.get(f"/runs/{target_run}/summary"))["coding_scheme_id"] == first["id"]
    assert review(target_run, target_steps)["tags"] == 1
    assert _ok(client.get(f"/runs/{target_run}/summary"))["coding_scheme_id"] == second["id"]
    assert _step_tags(client, target_run)[target_steps[0]] == [second_tags["Mood"]["calm"]]

    # A run with tags in its own scheme keeps it, and nothing of the other scheme is brought over.
    tagged_run, tagged_steps = _manual_run(client, recording_id, 2)
    _ok(client.post(f"/runs/{tagged_run}/tags", json={"candidate_ids": [tagged_steps[1]], "add": [_tag_ids(first)["Type"]["reel"]]}))
    assert review(tagged_run, tagged_steps)["tags"] == 0
    assert _ok(client.get(f"/runs/{tagged_run}/summary"))["coding_scheme_id"] == first["id"]
    assert _step_tags(client, tagged_run) == {tagged_steps[0]: [], tagged_steps[1]: [_tag_ids(first)["Type"]["reel"]]}


def _bundle_csv(bundle: dict, name: str) -> tuple[list[str], list[dict[str, str]]]:
    with (storage.DATA_ROOT / bundle["output_dir"] / name).open(encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        return list(reader.fieldnames or []), list(reader)


def test_a_run_exports_the_tag_columns_of_its_own_scheme(client: TestClient, video_factory) -> None:
    project_id, _rec, run_id, (step_a, _step_b) = _seed_run(client, video_factory, name="Export schemes")
    first = _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type of post", "tags": ["reel"]}))
    # a tag in the first scheme, out of sight once the run uses the second, and left out of its export
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_a], "add": [_tag_ids(first)["Type of post"]["reel"]]}))
    second = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Platforms"}))
    base = f"/projects/{project_id}/coding-schemes/{second['id']}"
    _ok(client.post(f"{base}/dimensions", json={"name": "Platform", "tags": ["TikTok", "Instagram"]}))
    tags = _tag_ids(_ok(client.post(f"{base}/dimensions", json={"name": "Gesture", "multiple": False, "tags": ["tap"]})))
    _ok(client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": second["id"]}))
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_a], "add": [tags["Platform"]["TikTok"], tags["Gesture"]["tap"]]}))

    bundle = _ok(client.post(f"/runs/{run_id}/export", json={"mode": "all"}))
    with (storage.DATA_ROOT / bundle["output_dir"] / "steps.csv").open(encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        header = list(reader.fieldnames or [])
        rows = list(reader)
    assert [column for column in header if column.startswith("tags_")] == ["tags_platform", "tags_gesture"]
    assert sorted((row["tags_platform"], row["tags_gesture"]) for row in rows) == [("", ""), ("TikTok", "tap")]

    _header, scheme_rows = _bundle_csv(bundle, "coding_scheme.csv")
    assert [(row["dimension"], row["tag"], row["exported_steps"]) for row in scheme_rows] == [
        ("Platform", "TikTok", "1"),
        ("Platform", "Instagram", "0"),
        ("Gesture", "tap", "1"),
    ]
    step_tags_header, step_tags = _bundle_csv(bundle, "step_tags.csv")
    assert step_tags_header == [
        "step_id", "step_index", "coding_scheme", "dimension", "column", "tag",
        "recording", "recording_id", "run_id", "run_number", "run_name",
    ]
    tagged = next(row for row in rows if row["tags_platform"])
    assert [
        (row["step_id"], row["coding_scheme"], row["dimension"], row["column"], row["tag"], row["run_id"])
        for row in step_tags
    ] == [
        (tagged["step_id"], "Platforms", "Platform", "tags_platform", "TikTok", run_id),
        (tagged["step_id"], "Platforms", "Gesture", "tags_gesture", "tap", run_id),
    ]
    _header, columns = _bundle_csv(bundle, "columns.csv")
    assert [row["column"] for row in columns if row["file"] == "step_tags.csv"] == step_tags_header

    output = storage.DATA_ROOT / bundle["output_dir"]
    assert "Coding scheme: Platforms\n" in (output / "README.txt").read_text(encoding="utf-8")
    assert "- step_tags.csv: " in (output / "README.txt").read_text(encoding="utf-8")
    steps_json = json.loads((output / "steps.json").read_text(encoding="utf-8"))
    assert steps_json["coding_scheme_name"] == "Platforms"
    assert [dim["name"] for dim in steps_json["coding_scheme"]] == ["Platform", "Gesture"]
    assert sorted((step["tags"] for step in steps_json["steps"]), key=str) == sorted(
        [{"Platform": ["TikTok"], "Gesture": ["tap"]}, {"Platform": [], "Gesture": []}], key=str
    )
    assert "Type of post" not in json.dumps(steps_json) and "reel" not in (output / "steps.csv").read_text()


def test_viewers_can_read_schemes_but_not_change_them(client: TestClient, video_factory, monkeypatch) -> None:
    monkeypatch.setattr(main.app.state, "auth_mode", "password")
    monkeypatch.setattr(accounts, "PASSWORD_ITERATIONS", 1000)
    monkeypatch.setattr(account_routes, "login_limiter", accounts.LoginLimiter())
    create_account("owner", password=PASSWORD)
    viewer_row, _ = create_account("viewer", password=PASSWORD)
    create_account("stranger", password=PASSWORD)

    def as_user(name: str) -> TestClient:
        tab = TestClient(main.app)
        _ok(tab.post("/auth/login", json={"name": name, "password": PASSWORD}))
        return tab

    owner, viewer, stranger = as_user("owner"), as_user("viewer"), as_user("stranger")
    try:
        project_id, _rec, run_id, _steps = _seed_run(owner, video_factory, name="Roles", steps=1)
        repository.set_project_member(project_id, viewer_row["id"], "viewer")
        first = _ok(owner.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Dim", "tags": ["t"]}))
        dim_id, tag_id = first["dimensions"][0]["id"], first["dimensions"][0]["tags"][0]["id"]
        second = _ok(owner.post(f"/projects/{project_id}/coding-schemes", json={"name": "Second", "copy_of": first["id"]}))
        schemes = f"/projects/{project_id}/coding-schemes"
        base = f"{schemes}/{first['id']}"
        data = b"dimension,tag\nMood,calm\n"

        assert viewer.get(schemes).status_code == 200
        assert viewer.get(base).status_code == 200
        assert viewer.get(f"{base}.csv").status_code == 200
        assert viewer.get(f"/runs/{run_id}/coding-scheme").status_code == 200
        preview = f"/runs/{run_id}/coding-scheme/preview"
        assert viewer.get(preview, params={"scheme_id": second["id"]}).status_code == 200

        writes = [
            lambda c: c.post(schemes, json={"name": "No"}),
            lambda c: c.patch(base, json={"name": "No"}),
            lambda c: c.delete(f"{schemes}/{second['id']}"),
            lambda c: c.post(f"{base}/copy"),
            lambda c: c.post(f"{base}/dimensions", json={"name": "No"}),
            lambda c: c.patch(f"{base}/dimensions/{dim_id}", json={"name": "No"}),
            lambda c: c.delete(f"{base}/dimensions/{dim_id}"),
            lambda c: c.post(f"{base}/dimensions/{dim_id}/tags", json={"name": "No"}),
            lambda c: c.patch(f"{base}/tags/{tag_id}", json={"name": "No"}),
            lambda c: c.delete(f"{base}/tags/{tag_id}"),
            lambda c: c.post(f"{base}/import/check", files={"file": ("codebook.csv", data, "text/csv")}),
            lambda c: c.post(f"{base}/import", files={"file": ("codebook.csv", data, "text/csv")}, data={"seen": "x"}),
            lambda c: c.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": second["id"]}),
            lambda c: c.delete(f"/runs/{run_id}/hidden-tags"),
        ]
        for write in writes:
            assert write(viewer).status_code == 403
            assert write(stranger).status_code == 404
        assert stranger.get(schemes).status_code == 404
        assert stranger.get(base).status_code == 404
        assert stranger.get(f"/runs/{run_id}/coding-scheme").status_code == 404
        assert stranger.get(preview, params={"scheme_id": second["id"]}).status_code == 404

        # Nothing changed.
        assert _names(owner, project_id) == [coding.DEFAULT_SCHEME_NAME, "Second"]
        assert _ok(owner.get(f"/runs/{run_id}/summary"))["coding_scheme_id"] == first["id"]
    finally:
        owner.close()
        viewer.close()
        stranger.close()


def test_shared_account_hears_of_scheme_changes_and_run_switches(client: TestClient, video_factory, monkeypatch) -> None:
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
        project_id, recording_id, run_id, _steps = _seed_run(a, video_factory, name="Shared schemes", steps=1)

        def events_since(since: dict) -> tuple[dict, list[dict]]:
            feed = _ok(b.get("/me/live", params={"after": since["seq"], "epoch": since["epoch"], "wait": 0}))
            return feed, [e for e in feed["events"] if e["kind"] != "state"]

        since = _ok(b.get("/me/live"))
        first = _ok(a.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel"]}))
        second = _ok(a.post(f"/projects/{project_id}/coding-schemes", json={"name": "Second"}))
        _ok(a.patch(f"/projects/{project_id}/coding-schemes/{second['id']}", json={"name": "Later"}))
        _ok(a.post(f"/projects/{project_id}/coding-schemes/{second['id']}/dimensions", json={"name": "Mood"}))
        since, events = events_since(since)
        assert [(e["kind"], e["scheme_id"]) for e in events] == [
            ("coding_scheme", first["id"]),
            ("coding_scheme", second["id"]),
            ("coding_scheme", second["id"]),
            ("coding_scheme", second["id"]),
        ]
        assert all(e["project_id"] == project_id and e["by"] == "browser-a" for e in events)

        _ok(a.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": second["id"]}))
        since, events = events_since(since)
        assert [e["kind"] for e in events] == ["run", "coding_scheme"]
        assert (events[0]["run_id"], events[0]["recording_id"]) == (run_id, recording_id)
        assert events[1]["scheme_id"] == second["id"]

        # The same scheme again changes nothing, so nobody is told.
        _ok(a.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": second["id"]}))
        since, events = events_since(since)
        assert events == []

        _ok(a.delete(f"/projects/{project_id}/coding-schemes/{first['id']}"))
        since, events = events_since(since)
        assert [(e["kind"], e["scheme_id"], e.get("removed")) for e in events] == [("coding_scheme", first["id"], True)]
    finally:
        b.close()
        time.sleep(0.01)


def _tag_counts(client: TestClient, project_id: str) -> dict[str, list[int]]:
    return {
        item["name"]: item["tag_counts"] for item in _ok(client.get(f"/projects/{project_id}/coding-schemes"))["schemes"]
    }


def _dimension_names(client: TestClient, project_id: str) -> dict[str, list[str]]:
    return {
        item["name"]: item["dimension_names"]
        for item in _ok(client.get(f"/projects/{project_id}/coding-schemes"))["schemes"]
    }


def test_scheme_summaries_give_the_tags_of_each_dimension_in_order(client: TestClient) -> None:
    project_id = _project(client, "Stripes")
    first = coding.DEFAULT_SCHEME_NAME
    _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel", "story", "carousel"]}))
    _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Gesture"}))
    scheme = _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Mood", "tags": ["calm"]}))
    assert _tag_counts(client, project_id) == {first: [3, 0, 1]}
    assert _dimension_names(client, project_id) == {first: ["Type", "Gesture", "Mood"]}

    # A new scheme has none; a copy has those of what it copies; a rename gives them too.
    empty = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Empty"}))
    assert empty["tag_counts"] == []
    copied = _ok(client.post(f"/projects/{project_id}/coding-schemes/{scheme['id']}/copy"))
    assert copied["tag_counts"] == [3, 0, 1]
    assert copied["dimension_names"] == ["Type", "Gesture", "Mood"]
    renamed = _ok(client.patch(f"/projects/{project_id}/coding-schemes/{scheme['id']}", json={"name": "Renamed"}))
    assert renamed["tag_counts"] == [3, 0, 1]

    # They follow new tags, deleted tags and moved dimensions, in the scheme changed only.
    dims = {dim["name"]: dim for dim in scheme["dimensions"]}
    _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions/{dims['Gesture']['id']}/tags", json={"name": "tap"}))
    reel = dims["Type"]["tags"][0]["id"]
    _ok(client.delete(f"/projects/{project_id}/coding-scheme/tags/{reel}"))
    _ok(client.patch(f"/projects/{project_id}/coding-scheme/dimensions/{dims['Mood']['id']}", json={"position": 0}))
    assert _tag_counts(client, project_id) == {"Renamed": [1, 2, 1], "Empty": [], copied["name"]: [3, 0, 1]}
    assert _dimension_names(client, project_id) == {
        "Renamed": ["Mood", "Type", "Gesture"],
        "Empty": [],
        copied["name"]: ["Type", "Gesture", "Mood"],
    }


def test_the_preview_of_a_switch_gives_what_the_switch_brings_over(client: TestClient, video_factory) -> None:
    project_id, _rec, run_id, (step_a, step_b) = _seed_run(client, video_factory, name="Preview")
    _ok(client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": "Type", "tags": ["reel", "story"]}))
    first = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "Gesture", "multiple": False, "tags": ["tap", "swipe"]},
        )
    )
    old = _tag_ids(first)
    preview = f"/runs/{run_id}/coding-scheme/preview"

    second = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Second"}))
    base = f"/projects/{project_id}/coding-schemes/{second['id']}"
    _ok(client.post(f"{base}/dimensions", json={"name": "TYPE", "tags": ["Reel", "story", "carousel"]}))
    _ok(client.post(f"{base}/dimensions", json={"name": "gesture", "multiple": False, "tags": ["TAP"]}))
    empty = _ok(client.post(f"/projects/{project_id}/coding-schemes", json={"name": "Empty"}))

    # A run without tags brings nothing over, and nothing is missing.
    nothing = {"steps": 0, "tags": 0, "same_names": True}
    assert _ok(client.get(preview, params={"scheme_id": second["id"]})) == nothing
    assert _ok(client.get(preview, params={"scheme_id": empty["id"]})) == nothing

    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_a], "add": [old["Type"]["reel"], old["Type"]["story"], old["Gesture"]["tap"]]}))
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_b], "add": [old["Type"]["story"]]}))
    assert _ok(client.get(preview, params={"scheme_id": second["id"]})) == {"steps": 2, "tags": 4, "same_names": True}
    # The scheme the run uses gives zeros; one without the dimensions brings nothing over and misses names.
    assert _ok(client.get(preview, params={"scheme_id": first["id"]})) == nothing
    assert _ok(client.get(preview, params={"scheme_id": empty["id"]})) == {"steps": 0, "tags": 0, "same_names": False}

    # A tag with no namesake in the new scheme is said to be missing, and is not counted.
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [step_b], "add": [old["Gesture"]["swipe"]]}))
    looked = _ok(client.get(preview, params={"scheme_id": second["id"]}))
    assert looked == {"steps": 2, "tags": 4, "same_names": False}

    # Nothing was written.
    assert _ok(client.get(f"/runs/{run_id}/summary"))["coding_scheme_id"] == first["id"]
    assert all(
        tag["step_count"] == 0 for dim in _ok(client.get(base))["dimensions"] for tag in dim["tags"]
    )

    # The switch brings over what the preview said.
    switched = _ok(client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": second["id"], "bring_over": True}))
    assert switched["brought_over"] == looked["steps"]
    assert sum(len(tags) for tags in _step_tags(client, run_id).values()) == looked["tags"]

    # Back on the first scheme, the steps have those tags in the second already: nothing more to bring over.
    _ok(client.put(f"/runs/{run_id}/coding-scheme", json={"coding_scheme_id": first["id"]}))
    assert _ok(client.get(preview, params={"scheme_id": second["id"]})) == {"steps": 0, "tags": 0, "same_names": False}

    # Schemes not in the run's project, and runs that do not exist, are not found.
    other_id = _project(client, "Not this one")
    elsewhere = _ok(client.post(f"/projects/{other_id}/coding-schemes", json={"name": "Theirs"}))
    for scheme_id in ("nope", elsewhere["id"]):
        assert client.get(preview, params={"scheme_id": scheme_id}).status_code == 404
    assert client.get("/runs/nope/coding-scheme/preview", params={"scheme_id": second["id"]}).status_code == 404
    assert client.get(preview).status_code == 422
