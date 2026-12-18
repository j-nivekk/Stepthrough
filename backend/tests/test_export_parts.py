"""Selective export parts, self-explaining CSV tables, column dictionary, README and standalone downloads."""

from __future__ import annotations

import csv
import io
import json
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import __version__, account_routes, accounts, database, main, repository, usage
from app.services.export_tables import (
    EXPORT_PARTS,
    LEFT_OUT_PREFIX,
    STEPS_FORMAT,
    column_meaning,
    columns_table,
)
from app.user_admin import create_account

PASSWORD = "test export parts password"

OLD_STEPS_COLUMNS_BEFORE_TAGS = [
    "step_id",
    "step_index",
    "path_step",
    "detour",
    "returns_to_step_id",
    "timestamp_ms",
    "timestamp_tc",
    "image_path",
    "status",
    "origin",
    "phase",
    "title",
    "notes",
]

OLD_STEPS_COLUMNS_AFTER_TAGS = [
    "scene_score",
    "transition_type",
    "change_started_ms",
    "settled_ms",
    "time_on_screen_ms",
    "grouped_states",
    "ocr_text",
    "text_state",
    "revisit_group_id",
    "similar_to_step_id",
    "similar_to_source_candidate_id",
    "source_candidate_id",
    "export_filename",
]

NEW_STEPS_COLUMNS = [
    "screen_id",
    "visit",
    "recording",
    "recording_id",
    "run_id",
    "run_number",
    "run_name",
]


def _ok(response):
    assert response.status_code in (200, 204), response.text
    return response.json() if response.status_code == 200 else None


def _open_zip(data: bytes) -> zipfile.ZipFile:
    return zipfile.ZipFile(io.BytesIO(data))


def _zip_files(archive: zipfile.ZipFile) -> set[str]:
    return {name for name in archive.namelist() if not name.endswith("/")}


def _read_csv(archive: zipfile.ZipFile, name: str) -> tuple[list[str], list[dict[str, str]]]:
    raw = archive.read(name)
    assert not raw.startswith(b"\xef\xbb\xbf"), f"{name} must not have a UTF-8 BOM"
    text = raw.decode("utf-8")
    reader = csv.reader(io.StringIO(text))
    header = next(reader)
    rows = [dict(zip(header, row)) for row in reader]
    return header, rows


def _export_zip(client: TestClient, run_id: str, payload: dict) -> bytes:
    bundle = _ok(client.post(f"/runs/{run_id}/export", json=payload))
    response = client.get(f"/exports/{bundle['id']}/download")
    assert response.status_code == 200
    return response.content


def _seed_full_run(
    client: TestClient,
    video_factory,
    fake_reader,
    wait_for_text,
    *,
    project_name: str = "Walkthrough Study",
    recording_name: str = "session.mp4",
    run_name: str = "First pass",
    ocr_word: str = "UNIQUE_SCREEN_TOKEN_42",
) -> dict:
    """Create a project with coding scheme, recording, 3 steps (2 accepted, 1 rejected), OCR text, phases and return."""
    fake_reader.answer = staticmethod(
        lambda screen: {
            "lines": [[f"Header {ocr_word} line", 10, 20, 180, 24, 0.97]],
            "width": 640,
            "height": 360,
            "memory_mb": 100,
        }
    )

    project = _ok(client.post("/projects", json={"name": project_name}))
    video = video_factory(recording_name, ["red", "blue", "green", "yellow"])
    recording = _ok(
        client.post(
            "/recordings/import",
            data={"project_id": project["id"]},
            files={"file": (video.name, video.read_bytes(), "video/mp4")},
        )
    )
    run = _ok(client.post(f"/recordings/{recording['id']}/runs/manual"))
    _ok(client.patch(f"/runs/{run['id']}", json={"name": run_name}))

    step_ids = [
        _ok(client.post(f"/runs/{run['id']}/candidates/manual", json={"timestamp_ms": ts}))["id"]
        for ts in (400, 1400, 2400, 3400)
    ]
    # Accept steps 0, 1, 3; reject step 2. Add a reviewer return from step 1 back to step 0.
    _ok(client.patch(f"/candidates/{step_ids[0]}", json={"status": "accepted", "title": "Home", "notes": "Landing"}))
    _ok(
        client.patch(
            f"/candidates/{step_ids[1]}",
            json={"status": "accepted", "title": "Settings", "notes": "Opened settings", "returns_to": step_ids[0]},
        )
    )
    _ok(client.patch(f"/candidates/{step_ids[2]}", json={"status": "rejected", "title": "Noise"}))
    _ok(client.patch(f"/candidates/{step_ids[3]}", json={"status": "accepted", "title": "Profile", "notes": "Viewed profile"}))

    # Add a phase covering steps 0..1.
    _ok(
        client.put(
            f"/runs/{run['id']}/phases",
            json={"name": "Onboarding", "first_step": step_ids[0], "last_step": step_ids[1]},
        )
    )

    # Create two dimensions: one with tags (multiple=True), one single-choice without tags.
    scheme = _ok(
        client.post(
            f"/projects/{project['id']}/coding-scheme/dimensions",
            json={
                "name": "Type of post",
                "short_name": "post",
                "description": "What kind of content appears",
                "multiple": True,
                "tags": ["Reel", "Story"],
            },
        )
    )
    scheme = _ok(
        client.post(
            f"/projects/{project['id']}/coding-scheme/dimensions",
            json={
                "name": "Empty dimension",
                "short_name": "empty",
                "description": "No tags yet",
                "multiple": False,
                "tags": [],
            },
        )
    )
    reel_id = scheme["dimensions"][0]["tags"][0]["id"]
    story_id = scheme["dimensions"][0]["tags"][1]["id"]
    _ok(client.patch(f"/projects/{project['id']}/coding-scheme/tags/{reel_id}", json={"description": "Short vertical clip"}))

    # Tag accepted step 0 with Reel, rejected step 2 with Reel + Story, accepted step 3 with Story.
    _ok(client.post(f"/runs/{run['id']}/tags", json={"candidate_ids": [step_ids[0]], "add": [reel_id], "remove": []}))
    _ok(client.post(f"/runs/{run['id']}/tags", json={"candidate_ids": [step_ids[2]], "add": [reel_id, story_id], "remove": []}))
    _ok(client.post(f"/runs/{run['id']}/tags", json={"candidate_ids": [step_ids[3]], "add": [story_id], "remove": []}))

    # Read OCR text on all steps.
    _ok(client.post(f"/runs/{run['id']}/text"))
    wait_for_text(client, run["id"])

    return {
        "project": project,
        "recording": recording,
        "run": _ok(client.get(f"/runs/{run['id']}/summary")),
        "step_ids": step_ids,
        "scheme": scheme,
        "ocr_word": ocr_word,
    }


def test_every_part_none_all_and_invalid_part(client: TestClient, video_factory, fake_reader, wait_for_text) -> None:
    seeded = _seed_full_run(client, video_factory, fake_reader, wait_for_text)
    run_id = seeded["run"]["id"]

    # Unknown part -> 422.
    bad = client.post(f"/runs/{run_id}/export", json={"mode": "accepted", "include": ["bogus"]})
    assert bad.status_code == 422

    expected_steps_header = [
        *OLD_STEPS_COLUMNS_BEFORE_TAGS,
        "tags_type_of_post",
        "tags_empty_dimension",
        *OLD_STEPS_COLUMNS_AFTER_TAGS,
        *NEW_STEPS_COLUMNS,
    ]

    cases: list[tuple[str, dict, set[str], list[str]]] = [
        ("absent", {"mode": "accepted"}, {"steps.csv", "step_tags.csv", "columns.csv", "README.txt", "coding_scheme.csv", "screens.csv", "moves.csv", "phases.csv", "steps.json", "pathway.json"}, []),
        ("null", {"mode": "accepted", "include": None}, {"steps.csv", "step_tags.csv", "columns.csv", "README.txt", "coding_scheme.csv", "screens.csv", "moves.csv", "phases.csv", "steps.json", "pathway.json"}, []),
        ("all", {"mode": "accepted", "include": list(EXPORT_PARTS)}, {"steps.csv", "step_tags.csv", "columns.csv", "README.txt", "coding_scheme.csv", "screens.csv", "moves.csv", "phases.csv", "steps.json", "pathway.json"}, []),
        ("none", {"mode": "accepted", "include": []}, {"steps.csv", "step_tags.csv", "columns.csv", "README.txt"}, list(EXPORT_PARTS)),
        ("codebook", {"mode": "accepted", "include": ["codebook"]}, {"steps.csv", "step_tags.csv", "columns.csv", "README.txt", "coding_scheme.csv"}, ["pathway", "images", "text", "json"]),
        ("pathway", {"mode": "accepted", "include": ["pathway"]}, {"steps.csv", "step_tags.csv", "columns.csv", "README.txt", "screens.csv", "moves.csv", "phases.csv"}, ["codebook", "images", "text", "json"]),
        ("images", {"mode": "accepted", "include": ["images"]}, {"steps.csv", "step_tags.csv", "columns.csv", "README.txt"}, ["codebook", "pathway", "text", "json"]),
        ("text", {"mode": "accepted", "include": ["text"]}, {"steps.csv", "step_tags.csv", "columns.csv", "README.txt"}, ["codebook", "pathway", "images", "json"]),
        ("json", {"mode": "accepted", "include": ["json"]}, {"steps.csv", "step_tags.csv", "columns.csv", "README.txt", "steps.json", "pathway.json"}, ["codebook", "pathway", "images", "text"]),
    ]

    for label, payload, expected_top, expected_left_out in cases:
        raw_zip = _export_zip(client, run_id, payload)
        with _open_zip(raw_zip) as archive:
            files = _zip_files(archive)
            top_files = {name for name in files if "/" not in name}
            assert top_files == expected_top, f"{label}: unexpected top-level files {top_files}"

            png_files = [name for name in files if name.startswith("images/") and name.endswith(".png")]
            xml_files = [name for name in files if name.startswith("images/page/") and name.endswith(".xml")]
            include_images = "images" not in expected_left_out
            include_text = "text" not in expected_left_out
            assert (len(png_files) == 3) == include_images, f"{label}: png count {len(png_files)}"
            assert (len(xml_files) == 3) == include_text, f"{label}: xml count {len(xml_files)}"

            # Shape of steps.csv is identical regardless of chosen parts, and preserves exact old column order.
            steps_header, steps_rows = _read_csv(archive, "steps.csv")
            assert steps_header == expected_steps_header, f"{label}: steps.csv header changed"
            assert len(steps_rows) == 3

            # Without images: image_path is empty everywhere, export_filename stays.
            for row in steps_rows:
                assert row["export_filename"].endswith(".png")
                if include_images:
                    assert row["image_path"] == f"images/{row['export_filename']}"
                else:
                    assert row["image_path"] == ""

            # Without text: text columns stay empty and OCR word appears nowhere in the zip.
            if include_text:
                assert any(seeded["ocr_word"] in row["ocr_text"] for row in steps_rows)
                assert all(row["text_state"] == "read" for row in steps_rows)
            else:
                assert all(row["ocr_text"] == "" and row["text_state"] == "" for row in steps_rows)
                for entry in files:
                    assert seeded["ocr_word"].encode("utf-8") not in archive.read(entry), (
                        f"{label}: OCR text leaked into {entry}"
                    )

            # JSON checks when json is included.
            if "json" not in expected_left_out:
                steps_json = json.loads(archive.read("steps.json").decode("utf-8"))
                keys = list(steps_json.keys())
                assert keys[:3] == ["format", "made_with", "left_out"]
                assert steps_json["format"] == STEPS_FORMAT
                assert steps_json["made_with"] == f"Stepthrough {__version__}"
                assert steps_json["left_out"] == expected_left_out
                field_notes = steps_json["field_notes"]
                assert field_notes["image_path"].startswith(LEFT_OUT_PREFIX) == (not include_images)
                for text_key in ("ocr_text", "text_state", "text_lines", "text_page_xml"):
                    assert field_notes[text_key].startswith(LEFT_OUT_PREFIX) == (not include_text), (
                        f"{label}: field_notes[{text_key!r}] prefix mismatch"
                    )
                pathway_json = json.loads(archive.read("pathway.json").decode("utf-8"))
                for step in steps_json["steps"]:
                    assert step["export_filename"].endswith(".png")
                    if include_images:
                        assert step["image_path"] == f"images/{step['export_filename']}"
                    else:
                        assert step["image_path"] is None
                    if not include_text:
                        assert step["ocr_text"] is None
                        assert step["text_state"] is None
                        assert step["text_lines"] is None
                        assert step["text_page_xml"] is None
                if not include_text:
                    assert steps_json["run"]["text_recognition"] is None
                for pstep in pathway_json["steps"]:
                    if include_images:
                        assert pstep["image_path"] and pstep["image_path"].startswith("images/")
                    else:
                        assert pstep["image_path"] is None

            # Every column of every data CSV in the zip is documented in columns.csv, in order.
            cols_header, cols_rows = _read_csv(archive, "columns.csv")
            assert cols_header == ["file", "column", "meaning"]
            data_csvs = [name for name in ("steps.csv", "step_tags.csv", "coding_scheme.csv", "screens.csv", "moves.csv", "phases.csv") if name in files]
            expected_pairs = []
            for csv_name in data_csvs:
                hdr, _ = _read_csv(archive, csv_name)
                expected_pairs.extend((csv_name, col) for col in hdr)
            actual_pairs = [(row["file"], row["column"]) for row in cols_rows]
            assert actual_pairs == expected_pairs, f"{label}: columns.csv mismatch"
            assert all(row["meaning"].strip() for row in cols_rows)
            steps_meanings = {row["column"]: row["meaning"] for row in cols_rows if row["file"] == "steps.csv"}
            assert steps_meanings["image_path"].startswith(LEFT_OUT_PREFIX) == (not include_images)
            assert steps_meanings["ocr_text"].startswith(LEFT_OUT_PREFIX) == (not include_text)
            assert steps_meanings["text_state"].startswith(LEFT_OUT_PREFIX) == (not include_text)
            assert steps_meanings["export_filename"] == (
                "the file name of this step's screenshot, in images/ when the screenshots are included"
            )

            # README checks: <= 25 lines (with everything present too), UTF-8, mentions version, project, recording, run, steps, no server paths.
            readme = archive.read("README.txt").decode("utf-8")
            lines = readme.splitlines()
            assert len(lines) <= 25, f"{label}: README has {len(lines)} lines"
            if label == "all":
                assert "images/page/" in readme
                assert "coding_scheme.csv" in readme
                assert "pathway.json" in readme
            assert __version__ in readme
            assert seeded["project"]["name"] in readme
            assert seeded["recording"]["filename"] in readme
            assert seeded["run"]["name"] in readme
            assert "3 accepted steps" in readme
            assert str(main.DATA_ROOT) not in readme
            assert "/Users/" not in readme and "/tmp/" not in readme


def test_codebook_absent_when_project_has_no_dimensions(client: TestClient, video_factory) -> None:
    project = _ok(client.post("/projects", json={"name": "No Scheme"}))
    video = video_factory("plain.mp4", ["red", "blue"])
    recording = _ok(
        client.post(
            "/recordings/import",
            data={"project_id": project["id"]},
            files={"file": (video.name, video.read_bytes(), "video/mp4")},
        )
    )
    run = _ok(client.post(f"/recordings/{recording['id']}/runs/manual"))
    step = _ok(client.post(f"/runs/{run['id']}/candidates/manual", json={"timestamp_ms": 500}))
    _ok(client.patch(f"/candidates/{step['id']}", json={"status": "accepted"}))

    raw_zip = _export_zip(client, run["id"], {"mode": "accepted"})
    with _open_zip(raw_zip) as archive:
        assert "coding_scheme.csv" not in _zip_files(archive)
        # No phases: phases.csv has only the header row.
        phases_header, phases_rows = _read_csv(archive, "phases.csv")
        assert phases_header[0] == "name" and phases_rows == []

    # Standalone codebook download returns 404 with a plain message.
    resp = client.get(f"/projects/{project['id']}/coding-scheme.csv")
    assert resp.status_code == 404
    assert isinstance(resp.json()["detail"], str) and resp.json()["detail"]


def test_codebook_rows_counts_and_table_joins_with_reviewer_return(
    client: TestClient, video_factory, fake_reader, wait_for_text
) -> None:
    seeded = _seed_full_run(client, video_factory, fake_reader, wait_for_text)
    run_id = seeded["run"]["id"]

    raw_zip = _export_zip(client, run_id, {"mode": "accepted"})
    with _open_zip(raw_zip) as archive:
        _, steps_rows = _read_csv(archive, "steps.csv")
        _, codebook_rows = _read_csv(archive, "coding_scheme.csv")
        _, screens_rows = _read_csv(archive, "screens.csv")
        _, moves_rows = _read_csv(archive, "moves.csv")
        _, phases_rows = _read_csv(archive, "phases.csv")

    # Codebook rows: Reel on 1 accepted step (rejected step excluded), Story on 1, Empty dimension has 1 empty row.
    assert codebook_rows == [
        {
            "dimension": "Type of post",
            "short_name": "post",
            "dimension_description": "What kind of content appears",
            "tags_per_step": "several",
            "column": "tags_type_of_post",
            "tag": "Reel",
            "tag_description": "Short vertical clip",
            "exported_steps": "1",
        },
        {
            "dimension": "Type of post",
            "short_name": "post",
            "dimension_description": "What kind of content appears",
            "tags_per_step": "several",
            "column": "tags_type_of_post",
            "tag": "Story",
            "tag_description": "",
            "exported_steps": "1",
        },
        {
            "dimension": "Empty dimension",
            "short_name": "empty",
            "dimension_description": "No tags yet",
            "tags_per_step": "one",
            "column": "tags_empty_dimension",
            "tag": "",
            "tag_description": "",
            "exported_steps": "",
        },
    ]

    # Joins: steps -> screens via (screen_id, visit).
    visits_index = {(row["screen_id"], row["visit"]): row for row in screens_rows}
    screen_titles = {row["screen_id"]: row["title"] for row in screens_rows}
    step_by_id = {row["step_id"]: row for row in steps_rows}
    for step in steps_rows:
        visit_row = visits_index[(step["screen_id"], step["visit"])]
        assert visit_row["run_id"] == step["run_id"] == run_id
        assert visit_row["recording_id"] == step["recording_id"] == seeded["recording"]["id"]
        assert visit_row["recording"] == step["recording"] == seeded["recording"]["filename"]
        assert visit_row["run_number"] == step["run_number"] == str(seeded["run"]["run_number"])
        assert visit_row["run_name"] == step["run_name"] == "First pass"

    for visit_row in screens_rows:
        matching_steps = [s for s in steps_rows if s["screen_id"] == visit_row["screen_id"] and s["visit"] == visit_row["visit"]]
        assert int(visit_row["step_count"]) == len(matching_steps)
        assert visit_row["first_step_id"] == matching_steps[0]["step_id"]
        assert visit_row["last_step_id"] == matching_steps[-1]["step_id"]

    # Moves: 3 moves in order: Home -> Settings (recorded), Settings -> Home (researcher return), Home -> Profile (recorded).
    assert len(moves_rows) == 3
    assert [row["origin"] for row in moves_rows] == ["recorded", "researcher", "recorded"]
    assert moves_rows[0]["from_title"] == "Home" and moves_rows[0]["to_title"] == "Settings"
    assert moves_rows[1]["from_title"] == "Settings" and moves_rows[1]["to_title"] == "Home"
    assert moves_rows[1]["kind"] == "return"
    assert moves_rows[1]["from_step_id"] == steps_rows[1]["step_id"]
    assert moves_rows[1]["step_id"] == "" and moves_rows[1]["step_index"] == "" and moves_rows[1]["at_ms"] == ""
    assert moves_rows[2]["from_title"] == "Home" and moves_rows[2]["to_title"] == "Profile"
    for move in moves_rows:
        assert move["from_screen"] in screen_titles and move["to_screen"] in screen_titles
        assert move["from_step_id"] in step_by_id
        if move["step_id"]:
            assert move["step_id"] in step_by_id

    # Phases: 1 stretch covering steps 0..1.
    assert len(phases_rows) == 1
    phase = phases_rows[0]
    assert phase["name"] == "Onboarding"
    assert phase["first_step_id"] == steps_rows[0]["step_id"]
    assert phase["last_step_id"] == steps_rows[1]["step_id"]
    assert phase["run_id"] == run_id


def test_special_characters_commas_quotes_newlines_and_accents(client: TestClient, video_factory) -> None:
    project_name = 'Café, "Étude" & Naïve'
    project = _ok(client.post("/projects", json={"name": project_name}))
    video = video_factory("écran.mp4", ["red", "blue"])
    recording = _ok(
        client.post(
            "/recordings/import",
            data={"project_id": project["id"]},
            files={"file": (video.name, video.read_bytes(), "video/mp4")},
        )
    )
    run = _ok(client.post(f"/recordings/{recording['id']}/runs/manual"))
    run_name = 'Pass "A", café'
    _ok(client.patch(f"/runs/{run['id']}", json={"name": run_name}))

    step_a = _ok(client.post(f"/runs/{run['id']}/candidates/manual", json={"timestamp_ms": 400}))
    step_b = _ok(client.post(f"/runs/{run['id']}/candidates/manual", json={"timestamp_ms": 1400}))
    tricky_title = 'Step "1", café'
    tricky_notes = 'Line one, with "quotes"\nLine two, résumé'
    _ok(client.patch(f"/candidates/{step_a['id']}", json={"status": "accepted", "title": tricky_title, "notes": tricky_notes}))
    _ok(client.patch(f"/candidates/{step_b['id']}", json={"status": "accepted", "title": "Next"}))
    _ok(client.put(f"/runs/{run['id']}/phases", json={"name": 'Phase "1", été', "first_step": step_a["id"], "last_step": step_b["id"]}))

    dim_name = 'Catégorie, "A"'
    tag_name = 'Élément, "1"'
    scheme = _ok(
        client.post(
            f"/projects/{project['id']}/coding-scheme/dimensions",
            json={"name": dim_name, "description": 'Desc "x",\nsecond line', "tags": [tag_name]},
        )
    )
    tag_id = scheme["dimensions"][0]["tags"][0]["id"]
    _ok(client.post(f"/runs/{run['id']}/tags", json={"candidate_ids": [step_a["id"]], "add": [tag_id], "remove": []}))

    raw_zip = _export_zip(client, run["id"], {"mode": "accepted"})
    with _open_zip(raw_zip) as archive:
        _, steps_rows = _read_csv(archive, "steps.csv")
        _, codebook_rows = _read_csv(archive, "coding_scheme.csv")
        _, phases_rows = _read_csv(archive, "phases.csv")
        readme = archive.read("README.txt").decode("utf-8")

    assert steps_rows[0]["title"] == tricky_title
    assert steps_rows[0]["notes"] == tricky_notes
    assert steps_rows[0]["run_name"] == run_name
    assert codebook_rows[0]["dimension"] == dim_name
    assert codebook_rows[0]["dimension_description"] == 'Desc "x",\nsecond line'
    assert codebook_rows[0]["tag"] == tag_name
    assert phases_rows[0]["name"] == 'Phase "1", été'
    assert len(readme.splitlines()) <= 25

    # Both standalone downloads return ASCII-safe Content-Disposition headers even with accented names.
    cb = client.get(f"/projects/{project['id']}/coding-scheme.csv")
    assert cb.status_code == 200
    assert cb.headers["content-disposition"].isascii()
    assert cb.headers["content-disposition"].endswith('.csv"')

    pt = client.get(f"/runs/{run['id']}/pathway/tables?mode=accepted")
    assert pt.status_code == 200
    assert pt.headers["content-disposition"].isascii()
    assert pt.headers["content-disposition"].endswith('.zip"')


def test_standalone_downloads_do_not_replace_last_export_and_enforce_access(
    client: TestClient, video_factory, fake_reader, wait_for_text, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main.app.state, "auth_mode", "password")
    monkeypatch.setattr(accounts, "PASSWORD_ITERATIONS", 1000)
    monkeypatch.setattr(account_routes, "login_limiter", accounts.LoginLimiter())

    create_account("team", tags=["shared"], password=PASSWORD)
    viewer_account, _ = create_account("viewer", tags=[], password=PASSWORD)
    create_account("outsider", tags=[], password=PASSWORD)

    browser_a = client
    _ok(browser_a.post("/auth/login", json={"name": "team", "password": PASSWORD}))

    with TestClient(main.app) as browser_b, TestClient(main.app) as viewer, TestClient(main.app) as outsider:
        _ok(browser_b.post("/auth/login", json={"name": "team", "password": PASSWORD}))
        _ok(viewer.post("/auth/login", json={"name": "viewer", "password": PASSWORD}))
        _ok(outsider.post("/auth/login", json={"name": "outsider", "password": PASSWORD}))

        seeded = _seed_full_run(browser_a, video_factory, fake_reader, wait_for_text)
        project_id = seeded["project"]["id"]
        run_id = seeded["run"]["id"]
        repository.set_project_member(project_id, viewer_account["id"], "viewer")

        # Create an initial export bundle and record its id.
        first_bundle = _ok(browser_a.post(f"/runs/{run_id}/export", json={"mode": "accepted"}))
        assert _ok(browser_a.get(f"/runs/{run_id}/summary"))["export_bundle_id"] == first_bundle["id"]

        # Second browser of the same shared account downloads both standalone files.
        cb_resp = browser_b.get(f"/projects/{project_id}/coding-scheme.csv")
        assert cb_resp.status_code == 200
        assert cb_resp.content.startswith(b"\xef\xbb\xbf")
        cb_rows = list(csv.DictReader(io.StringIO(cb_resp.content.decode("utf-8-sig"))))
        assert "steps" in cb_rows[0] and "exported_steps" not in cb_rows[0]
        # Reel is on step 0 (accepted) + step 2 (rejected) = 2 steps across the whole project.
        assert cb_rows[0]["tag"] == "Reel" and cb_rows[0]["steps"] == "2"
        assert cb_rows[1]["tag"] == "Story" and cb_rows[1]["steps"] == "2"
        assert cb_rows[2]["dimension"] == "Empty dimension" and cb_rows[2]["steps"] == ""

        pt_resp = browser_b.get(f"/runs/{run_id}/pathway/tables?mode=accepted")
        assert pt_resp.status_code == 200
        with _open_zip(pt_resp.content) as archive:
            assert _zip_files(archive) == {"screens.csv", "moves.csv", "phases.csv", "columns.csv", "README.txt"}
            readme = archive.read("README.txt").decode("utf-8")
            assert "team" not in readme  # no account names in README
            assert len(readme.splitlines()) <= 25

        # mode=all includes all 4 candidates.
        pt_all = browser_b.get(f"/runs/{run_id}/pathway/tables?mode=all")
        assert pt_all.status_code == 200
        with _open_zip(pt_all.content) as archive:
            _, sc_rows = _read_csv(archive, "screens.csv")
            assert sum(int(row["step_count"]) for row in sc_rows) == 4

        # Invalid mode -> 422.
        assert browser_b.get(f"/runs/{run_id}/pathway/tables?mode=invalid").status_code == 422

        # Neither standalone download replaced the run's last export!
        assert _ok(browser_a.get(f"/runs/{run_id}/summary"))["export_bundle_id"] == first_bundle["id"]

        # A project viewer can download both standalone read-only exports.
        assert viewer.get(f"/projects/{project_id}/coding-scheme.csv").status_code == 200
        viewer_pt = viewer.get(f"/runs/{run_id}/pathway/tables?mode=accepted")
        assert viewer_pt.status_code == 200
        with _open_zip(viewer_pt.content) as archive:
            assert _zip_files(archive) == {"screens.csv", "moves.csv", "phases.csv", "columns.csv", "README.txt"}

        # Outsider gets 404 for both downloads.
        assert outsider.get(f"/projects/{project_id}/coding-scheme.csv").status_code == 404
        assert outsider.get(f"/runs/{run_id}/pathway/tables?mode=accepted").status_code == 404

        # Non-completed run -> 409; completed run with no accepted steps -> 400.
        repository.update_run(run_id, status="running")
        assert browser_a.get(f"/runs/{run_id}/pathway/tables?mode=accepted").status_code == 409
        repository.update_run(run_id, status="completed")
        for sid in seeded["step_ids"]:
            _ok(browser_a.patch(f"/candidates/{sid}", json={"status": "rejected"}))
        assert browser_a.get(f"/runs/{run_id}/pathway/tables?mode=accepted").status_code == 400


def test_codebook_filename_uses_current_project_name_with_slug_fallback(client: TestClient) -> None:
    project = _ok(client.post("/projects", json={"name": "Original Name"}))
    _ok(client.post(f"/projects/{project['id']}/coding-scheme/dimensions", json={"name": "Kind", "tags": ["A"]}))

    # Renaming the project updates the downloaded codebook filename.
    _ok(client.patch(f"/projects/{project['id']}", json={"name": "Renamed Study"}))
    resp = client.get(f"/projects/{project['id']}/coding-scheme.csv")
    assert resp.status_code == 200
    assert resp.headers["content-disposition"] == 'attachment; filename="renamed-study-coding-scheme.csv"'

    # A purely non-ASCII rename falls back to the stored project slug.
    _ok(client.patch(f"/projects/{project['id']}", json={"name": "日本語"}))
    fallback = client.get(f"/projects/{project['id']}/coding-scheme.csv")
    assert fallback.status_code == 200
    assert fallback.headers["content-disposition"] == 'attachment; filename="original-name-coding-scheme.csv"'


def test_pathway_tables_filename_uses_current_recording_name_with_slug_fallback(
    client: TestClient, video_factory
) -> None:
    project = _ok(client.post("/projects", json={"name": "Study"}))
    video = video_factory("IMG_4821.mp4", ["red", "blue"])
    recording = _ok(
        client.post(
            "/recordings/import",
            data={"project_id": project["id"]},
            files={"file": (video.name, video.read_bytes(), "video/mp4")},
        )
    )
    run = _ok(client.post(f"/recordings/{recording['id']}/runs/manual"))
    step = _ok(client.post(f"/runs/{run['id']}/candidates/manual", json={"timestamp_ms": 400}))
    _ok(client.patch(f"/candidates/{step['id']}", json={"status": "accepted"}))

    # Renaming the recording updates the downloaded pathway tables zip name.
    _ok(client.patch(f"/recordings/{recording['id']}", json={"filename": "participant-03.mp4"}))
    resp = client.get(f"/runs/{run['id']}/pathway/tables?mode=accepted")
    assert resp.status_code == 200
    assert resp.headers["content-disposition"] == 'attachment; filename="participant-03-pathway-tables.zip"'

    # A purely non-ASCII filename falls back to the stored recording slug.
    repository.update_recording_filename(recording["id"], "日本語.mp4")
    fallback = client.get(f"/runs/{run['id']}/pathway/tables?mode=accepted")
    assert fallback.status_code == 200
    assert fallback.headers["content-disposition"] == 'attachment; filename="img-4821-pathway-tables.zip"'


def test_every_engine_column_has_a_meaning_and_undocumented_column_fails() -> None:
    """Adding a column without a meaning must fail immediately."""
    for engine in ("stable_v3", "hybrid_v2", "scene_v1", None):
        all_steps_cols = [*OLD_STEPS_COLUMNS_BEFORE_TAGS, *OLD_STEPS_COLUMNS_AFTER_TAGS, *NEW_STEPS_COLUMNS]
        _, rows = columns_table([("steps.csv", all_steps_cols)], engine=engine)
        assert len(rows) == len(all_steps_cols)
        assert all(meaning.strip() for _, _, meaning in rows)

    with pytest.raises(KeyError):
        column_meaning("steps.csv", "brand_new_undocumented_column", engine="stable_v3")
    with pytest.raises(KeyError):
        column_meaning("screens.csv", "brand_new_undocumented_column", engine="stable_v3")


def test_usage_records_part_count_on_export(
    client: TestClient, video_factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main.app.state, "auth_mode", "password")
    monkeypatch.setattr(accounts, "PASSWORD_ITERATIONS", 1000)
    monkeypatch.setattr(account_routes, "login_limiter", accounts.LoginLimiter())
    create_account("student", tags=[], password=PASSWORD)
    _ok(client.post("/auth/login", json={"name": "student", "password": PASSWORD}))

    project = _ok(client.post("/projects", json={"name": "Usage Check"}))
    video = video_factory("u.mp4", ["red", "blue"])
    recording = _ok(
        client.post(
            "/recordings/import",
            data={"project_id": project["id"]},
            files={"file": (video.name, video.read_bytes(), "video/mp4")},
        )
    )
    run = _ok(client.post(f"/recordings/{recording['id']}/runs/manual"))
    step = _ok(client.post(f"/runs/{run['id']}/candidates/manual", json={"timestamp_ms": 400}))
    _ok(client.patch(f"/candidates/{step['id']}", json={"status": "accepted"}))

    _ok(client.post(f"/runs/{run['id']}/export", json={"mode": "accepted", "include": ["pathway", "codebook"]}))
    usage.flush()
    with database.connect() as conn:
        row = conn.execute(
            "SELECT detail FROM usage_events WHERE kind = 'exported' ORDER BY at DESC LIMIT 1"
        ).fetchone()
    assert row is not None
    detail = json.loads(row["detail"])
    assert detail["parts"] == 2
