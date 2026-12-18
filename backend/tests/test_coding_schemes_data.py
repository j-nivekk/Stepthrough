"""Several coding schemes per project, one per run: the database upgrade, app/coding.py and app/codebook.py, called
directly."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from uuid import uuid4

import pytest

from app import codebook, coding, database

NOW = "2026-12-18T10:00:00+00:00"


@pytest.fixture()
def db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    import app.config as config

    data_root = tmp_path / "data"
    db_path = data_root / "stepthrough.sqlite3"
    monkeypatch.setattr(config, "DATA_ROOT", data_root)
    monkeypatch.setattr(config, "DB_PATH", db_path)
    monkeypatch.setattr(database, "DB_PATH", db_path)
    database.init_db()
    return db_path


def _project(name: str = "Study") -> str:
    project_id = uuid4().hex
    with database.connect() as conn:
        conn.execute(
            "INSERT INTO projects (id, name, slug, created_at) VALUES (?, ?, ?, ?)",
            (project_id, name, name.lower(), NOW),
        )
        conn.execute(
            "INSERT INTO recordings (id, project_id, filename, slug, source_path, duration_ms, width, height, fps, "
            "created_at) VALUES (?, ?, 'a.mp4', 'a', 'a.mp4', 10000, 640, 360, 30, ?)",
            (f"rec-{project_id}", project_id, NOW),
        )
    return project_id


def _run(project_id: str, *, steps: int = 3) -> tuple[str, list[str]]:
    """A run of the project with steps; like repository.create_run, it takes the project's first scheme."""
    run_id = uuid4().hex
    step_ids = [uuid4().hex for _ in range(steps)]
    with database.connect() as conn:
        conn.execute(
            "INSERT INTO detection_runs (id, recording_id, status, detector_mode, tolerance, min_scene_gap_ms, "
            "extract_offset_ms, created_at, updated_at, coding_scheme_id) "
            "VALUES (?, ?, 'completed', 'content', 50, 900, 200, ?, ?, ?)",
            (run_id, f"rec-{project_id}", NOW, NOW, coding.first_scheme_id(conn, project_id)),
        )
        for index, step_id in enumerate(step_ids):
            conn.execute(
                "INSERT INTO candidate_frames (id, run_id, recording_id, detector_index, timestamp_ms, timestamp_tc, "
                "image_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '00:00:00.000', 'x.jpg', ?, ?)",
                (step_id, run_id, f"rec-{project_id}", index, 1000 * index, NOW, NOW),
            )
    return run_id, step_ids


def _first_scheme(project_id: str) -> str | None:
    with database.connect() as conn:
        return coding.first_scheme_id(conn, project_id)


def _tags(scheme: dict) -> dict[str, dict[str, str]]:
    return {dim["name"]: {tag["name"]: tag["id"] for tag in dim["tags"]} for dim in scheme["dimensions"]}


def _step_tag_rows() -> set[tuple[str, str]]:
    with database.connect() as conn:
        return {(row[0], row[1]) for row in conn.execute("SELECT step_id, tag_id FROM step_tags").fetchall()}


def _tag(project_id: str, run_id: str, steps: list[str], *tag_ids: str) -> dict[str, list[str]]:
    return coding.apply_step_tags(
        project_id, run_id, candidate_ids=steps, add=list(tag_ids), remove=[], user_id="coder"
    )[0]


def _shown(project_id: str, run_id: str, steps: list[str], untouched_tag: str) -> dict[str, list[str]]:
    """The tags the steps show, read by removing a tag of the run's scheme that none of them has."""
    return coding.apply_step_tags(
        project_id, run_id, candidate_ids=steps, add=[], remove=[untouched_tag], user_id="coder"
    )[0]


# ── the upgrade of a 1.5.11 database ───────────────────────────────────────────────────────────────────────────

OLD_SCHEMA = """
CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE recordings (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, filename TEXT NOT NULL,
    slug TEXT NOT NULL, source_path TEXT NOT NULL, duration_ms INTEGER NOT NULL, width INTEGER NOT NULL,
    height INTEGER NOT NULL, fps REAL NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE detection_runs (
    id TEXT PRIMARY KEY, recording_id TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
    status TEXT NOT NULL, detector_mode TEXT NOT NULL, tolerance REAL NOT NULL, min_scene_gap_ms INTEGER NOT NULL,
    sample_fps REAL, extract_offset_ms INTEGER NOT NULL, progress REAL NOT NULL DEFAULT 0, message TEXT,
    candidate_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, started_at TEXT, completed_at TEXT,
    updated_at TEXT NOT NULL, export_bundle_id TEXT, run_number INTEGER
);
CREATE TABLE candidate_frames (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES detection_runs(id) ON DELETE CASCADE,
    recording_id TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE, detector_index INTEGER NOT NULL,
    timestamp_ms INTEGER NOT NULL, timestamp_tc TEXT NOT NULL, image_path TEXT NOT NULL,
    scene_score REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending', title TEXT, notes TEXT,
    image_hash TEXT, histogram_signature TEXT, revisit_group_id TEXT, similar_to_candidate_id TEXT,
    similarity_distance REAL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(run_id, detector_index)
);
CREATE TABLE export_bundles (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES detection_runs(id) ON DELETE CASCADE,
    output_dir TEXT NOT NULL, zip_path TEXT NOT NULL, item_count INTEGER NOT NULL, created_at TEXT NOT NULL,
    retained INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE tag_dimensions (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL,
    short_name TEXT, description TEXT, multiple INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE tags (
    id TEXT PRIMARY KEY, dimension_id TEXT NOT NULL REFERENCES tag_dimensions(id) ON DELETE CASCADE,
    name TEXT NOT NULL, description TEXT, position INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE step_tags (
    step_id TEXT NOT NULL REFERENCES candidate_frames(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE, tagged_by TEXT, tagged_at TEXT NOT NULL,
    PRIMARY KEY (step_id, tag_id)
);
INSERT INTO projects VALUES ('coded', 'Coded', 'coded', '2026-01-01T00:00:00+00:00');
INSERT INTO projects VALUES ('plain', 'Plain', 'plain', '2026-01-01T00:00:00+00:00');
INSERT INTO projects VALUES ('runless', 'Runless', 'runless', '2026-01-01T00:00:00+00:00');
INSERT INTO recordings VALUES ('rec-coded', 'coded', 'a.mp4', 'a', 'a.mp4', 1000, 640, 360, 30, '2026-01-01T00:00:00+00:00');
INSERT INTO recordings VALUES ('rec-plain', 'plain', 'b.mp4', 'b', 'b.mp4', 1000, 640, 360, 30, '2026-01-01T00:00:00+00:00');
INSERT INTO detection_runs (id, recording_id, status, detector_mode, tolerance, min_scene_gap_ms, extract_offset_ms,
    created_at, updated_at) VALUES
    ('run-1', 'rec-coded', 'completed', 'content', 50, 900, 200, '2026-01-02T00:00:00+00:00', '2026-01-02T00:00:00+00:00'),
    ('run-2', 'rec-coded', 'completed', 'content', 50, 900, 200, '2026-01-03T00:00:00+00:00', '2026-01-03T00:00:00+00:00'),
    ('run-3', 'rec-plain', 'completed', 'content', 50, 900, 200, '2026-01-03T00:00:00+00:00', '2026-01-03T00:00:00+00:00');
INSERT INTO candidate_frames (id, run_id, recording_id, detector_index, timestamp_ms, timestamp_tc, image_path,
    created_at, updated_at) VALUES
    ('s1', 'run-1', 'rec-coded', 0, 0, '0', 'x', '2026-01-02T00:00:00+00:00', '2026-01-02T00:00:00+00:00'),
    ('s2', 'run-1', 'rec-coded', 1, 500, '0', 'x', '2026-01-02T00:00:00+00:00', '2026-01-02T00:00:00+00:00'),
    ('s3', 'run-2', 'rec-coded', 0, 0, '0', 'x', '2026-01-03T00:00:00+00:00', '2026-01-03T00:00:00+00:00');
INSERT INTO tag_dimensions VALUES ('d-type', 'coded', 'Type', 'type', 'what it is', 1, 0, '2026-01-01T09:00:00+00:00');
INSERT INTO tag_dimensions VALUES ('d-done', 'coded', 'Finished', NULL, NULL, 0, 1, '2026-01-01T10:00:00+00:00');
INSERT INTO tag_dimensions VALUES ('d-lone', 'runless', 'Lone', NULL, NULL, 1, 0, '2026-01-05T00:00:00+00:00');
INSERT INTO tags VALUES ('t-reel', 'd-type', 'reel', NULL, 0, '2026-01-01T09:00:00+00:00');
INSERT INTO tags VALUES ('t-story', 'd-type', 'story', 'a story', 1, '2026-01-01T09:00:00+00:00');
INSERT INTO tags VALUES ('t-yes', 'd-done', 'yes', NULL, 0, '2026-01-01T10:00:00+00:00');
INSERT INTO tags VALUES ('t-lone', 'd-lone', 'x', NULL, 0, '2026-01-05T00:00:00+00:00');
INSERT INTO step_tags VALUES ('s1', 't-reel', 'coder-1', '2026-01-02T01:00:00+00:00');
INSERT INTO step_tags VALUES ('s1', 't-story', 'coder-1', '2026-01-02T01:00:00+00:00');
INSERT INTO step_tags VALUES ('s2', 't-yes', 'coder-2', '2026-01-02T02:00:00+00:00');
INSERT INTO step_tags VALUES ('s3', 't-reel', 'coder-2', '2026-01-03T02:00:00+00:00');
"""


def _snapshot(db_path: Path) -> dict[str, list[tuple]]:
    with sqlite3.connect(db_path) as conn:
        return {
            "schemes": conn.execute("SELECT * FROM coding_schemes ORDER BY id").fetchall(),
            "dimensions": conn.execute("SELECT id, project_id, scheme_id FROM tag_dimensions ORDER BY id").fetchall(),
            "runs": conn.execute("SELECT id, coding_scheme_id FROM detection_runs ORDER BY id").fetchall(),
            "step_tags": conn.execute("SELECT * FROM step_tags ORDER BY step_id, tag_id").fetchall(),
        }


def test_upgrade_puts_every_dimension_and_run_of_a_1_5_11_database_in_one_scheme(monkeypatch, tmp_path) -> None:
    db_path = tmp_path / "v1511.sqlite3"
    monkeypatch.setattr(database, "DB_PATH", db_path)
    with sqlite3.connect(db_path) as conn:
        conn.executescript(OLD_SCHEMA)
        step_tags_before = conn.execute("SELECT * FROM step_tags ORDER BY step_id, tag_id").fetchall()

    database.init_db()
    first = _snapshot(db_path)
    database.init_db()  # running it again changes nothing
    assert _snapshot(db_path) == first

    with sqlite3.connect(db_path) as conn:
        schemes = conn.execute(
            "SELECT project_id, name, description, position, created_at FROM coding_schemes ORDER BY project_id"
        ).fetchall()
        # A project with dimensions gets one scheme, as old as its first dimension; one without gets none.
        assert schemes == [
            ("coded", "Coding scheme", None, 0, "2026-01-01T09:00:00+00:00"),
            ("runless", "Coding scheme", None, 0, "2026-01-05T00:00:00+00:00"),
        ]
        scheme_of = dict(conn.execute("SELECT project_id, id FROM coding_schemes").fetchall())
        dims = dict(conn.execute("SELECT id, scheme_id FROM tag_dimensions").fetchall())
        assert dims == {"d-type": scheme_of["coded"], "d-done": scheme_of["coded"], "d-lone": scheme_of["runless"]}
        runs = dict(conn.execute("SELECT id, coding_scheme_id FROM detection_runs").fetchall())
        assert runs == {"run-1": scheme_of["coded"], "run-2": scheme_of["coded"], "run-3": None}
        # No tag lost, and project_id stays filled beside scheme_id for versions before 1.5.12.
        assert conn.execute("SELECT * FROM step_tags ORDER BY step_id, tag_id").fetchall() == step_tags_before
        assert conn.execute("SELECT COUNT(*) FROM tag_dimensions WHERE project_id IS NULL").fetchone()[0] == 0
        # The added columns carry their foreign keys, and the indexes are there.
        dim_keys = {(row[2], row[3], row[6]) for row in conn.execute("PRAGMA foreign_key_list(tag_dimensions)")}
        assert ("coding_schemes", "scheme_id", "CASCADE") in dim_keys
        run_keys = {(row[2], row[3], row[6]) for row in conn.execute("PRAGMA foreign_key_list(detection_runs)")}
        assert ("coding_schemes", "coding_scheme_id", "SET NULL") in run_keys
        indexes = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'")}
        assert {
            "idx_coding_schemes_project_id",
            "idx_tag_dimensions_scheme_id",
            "idx_runs_coding_scheme_id",
        } <= indexes

    scheme = coding.get_scheme("coded")
    assert (scheme["id"], scheme["name"]) == (scheme_of["coded"], "Coding scheme")
    assert [(d["id"], d["short_name"], d["multiple"]) for d in scheme["dimensions"]] == [
        ("d-type", "type", True),
        ("d-done", None, False),
    ]
    counts = {t["name"]: t["step_count"] for d in scheme["dimensions"] for t in d["tags"]}
    assert counts == {"reel": 2, "story": 1, "yes": 1}
    assert coding.get_scheme_for_run("run-1") == scheme
    assert coding.get_scheme("plain") == {"id": None, "name": None, "description": None, "dimensions": []}
    assert coding.get_scheme_for_run("run-3") == {"id": None, "name": None, "description": None, "dimensions": []}

    # What a version before 1.5.12 adds to the database afterwards joins the first scheme at the next start.
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO tag_dimensions (id, project_id, name, multiple, position, created_at) "
            "VALUES ('d-late', 'coded', 'Late', 1, 2, '2026-02-01T00:00:00+00:00')"
        )
        conn.execute(
            "INSERT INTO detection_runs (id, recording_id, status, detector_mode, tolerance, min_scene_gap_ms, "
            "extract_offset_ms, created_at, updated_at) VALUES ('run-4', 'rec-coded', 'completed', 'content', 50, "
            "900, 200, '2026-02-01T00:00:00+00:00', '2026-02-01T00:00:00+00:00')"
        )
    database.init_db()
    assert coding.run_scheme_id("run-4") == scheme["id"]
    assert [d["name"] for d in coding.get_scheme("coded")["dimensions"]] == ["Type", "Finished", "Late"]

    # On an upgraded database, deleting a scheme takes its dimensions and tags along.
    coding.delete_scheme("runless", scheme_of["runless"])
    with database.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM tag_dimensions WHERE project_id = 'runless'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM tags WHERE id = 't-lone'").fetchone()[0] == 0

    # reset_db drops the schemes with the rest.
    database.reset_db()
    with database.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM coding_schemes").fetchone()[0] == 0


# ── schemes: create, rename, reorder, copy, limits ─────────────────────────────────────────────────────────────


def test_create_rename_reorder_and_copy_schemes(db) -> None:
    project_id = _project()
    run_id, steps = _run(project_id)
    assert coding.list_schemes(project_id) == []
    assert coding.run_scheme_id(run_id) is None

    first = coding.create_scheme(project_id, name="  First   scheme ", description=" mine ", user_id="kevin")
    assert first == {
        "id": first["id"],
        "name": "First scheme",
        "description": "mine",
        "position": 0,
        "dimension_count": 0,
        "run_count": 1,
        "dimension_names": [],
        "tag_counts": [],
    }
    # The project's first scheme goes to the runs it already has.
    assert coding.run_scheme_id(run_id) == first["id"]
    with database.connect() as conn:
        row = conn.execute("SELECT modified_by FROM coding_schemes WHERE id = ?", (first["id"],)).fetchone()
    assert row["modified_by"] == "kevin"

    coding.create_dimension(
        project_id,
        name="Type",
        short_name="type",
        description="what it is",
        tags=["reel", "story"],
        scheme_id=first["id"],
    )
    scheme = coding.create_dimension(project_id, name="Gesture", multiple=False, tags=["tap"], scheme_id=first["id"])
    tags = _tags(scheme)
    coding.update_tag(project_id, tags["Type"]["story"], fields={"description": "a story"}, scheme_id=first["id"])
    _tag(project_id, run_id, steps[:1], tags["Type"]["reel"], tags["Gesture"]["tap"])

    # A copy has the dimensions and tags, with new ids, in the same order; the tags on steps stay with the original.
    copy = coding.create_scheme(project_id, name="Copy", copy_of=first["id"])
    assert (copy["position"], copy["dimension_count"], copy["run_count"]) == (1, 2, 0)
    original = coding.get_scheme(project_id, scheme_id=first["id"])
    copied = coding.get_scheme(project_id, scheme_id=copy["id"])

    def shape(item: dict) -> list:
        return [
            (
                d["name"],
                d["short_name"],
                d["description"],
                d["multiple"],
                d["column"],
                [(t["name"], t["description"]) for t in d["tags"]],
            )
            for d in item["dimensions"]
        ]

    assert shape(copied) == shape(original)
    assert {d["id"] for d in copied["dimensions"]}.isdisjoint(d["id"] for d in original["dimensions"])
    assert [t["step_count"] for d in copied["dimensions"] for t in d["tags"]] == [0, 0, 0]
    assert [t["step_count"] for d in original["dimensions"] for t in d["tags"]] == [1, 0, 1]
    assert coding.run_scheme_id(run_id) == first["id"]

    # Names are unique in the project, any case; a scheme may take another casing of its own name.
    for name in ("first SCHEME", "COPY"):
        with pytest.raises(coding.CodingError) as refused:
            coding.create_scheme(project_id, name=name)
        assert refused.value.status_code == 409
    with pytest.raises(coding.CodingError) as refused:
        coding.update_scheme(project_id, copy["id"], name="first scheme")
    assert refused.value.status_code == 409
    renamed = coding.update_scheme(project_id, copy["id"], name="copy", description="for the second round")
    assert (renamed["name"], renamed["description"]) == ("copy", "for the second round")
    assert coding.update_scheme(project_id, copy["id"], description="")["description"] is None
    assert coding.update_scheme(project_id, copy["id"])["name"] == "copy"  # nothing asked, nothing changed
    for bad in ("", "   ", "x" * (coding.MAX_SCHEME_NAME_LENGTH + 1)):
        with pytest.raises(coding.CodingError) as refused:
            coding.create_scheme(project_id, name=bad)
        assert refused.value.status_code == 422

    # Moving a scheme to the top makes it the first, the one calls without a scheme act on.
    third = coding.create_scheme(project_id, name="Third")
    assert coding.update_scheme(project_id, third["id"], position=-3, user_id="kevin")["position"] == 0
    assert [s["name"] for s in coding.list_schemes(project_id)] == ["Third", "First scheme", "copy"]
    assert [s["position"] for s in coding.list_schemes(project_id)] == [0, 1, 2]
    assert coding.get_scheme(project_id)["id"] == third["id"]
    coding.update_scheme(project_id, third["id"], position=99)
    assert [s["name"] for s in coding.list_schemes(project_id)] == ["First scheme", "copy", "Third"]

    # A scheme of another project, or none at all, is not in this project.
    other = _project("Other")
    elsewhere = coding.create_scheme(other, name="Elsewhere")
    for call in (
        lambda: coding.create_scheme(project_id, name="Copy of elsewhere", copy_of=elsewhere["id"]),
        lambda: coding.create_scheme(project_id, name="Copy of nothing", copy_of="missing"),
        lambda: coding.update_scheme(project_id, elsewhere["id"], name="Mine now"),
        lambda: coding.get_scheme(project_id, scheme_id=elsewhere["id"]),
        lambda: coding.delete_scheme(project_id, elsewhere["id"]),
    ):
        with pytest.raises(coding.CodingError) as refused:
            call()
        assert (refused.value.status_code, refused.value.detail) == (404, coding.SCHEME_NOT_IN_PROJECT)


def test_a_project_may_have_at_most_so_many_schemes(db) -> None:
    project_id = _project()
    for index in range(coding.MAX_SCHEMES_PER_PROJECT):
        coding.create_scheme(project_id, name=f"Scheme {index}")
    with pytest.raises(coding.CodingError) as refused:
        coding.create_scheme(project_id, name="One too many")
    assert refused.value.status_code == 409
    assert len(coding.list_schemes(project_id)) == coding.MAX_SCHEMES_PER_PROJECT


def test_delete_is_refused_while_a_run_uses_the_scheme_and_takes_everything_of_it_otherwise(db) -> None:
    project_id = _project()
    run_id, steps = _run(project_id)
    used = coding.create_scheme(project_id, name="Used")
    spare = coding.create_scheme(project_id, name="Spare")
    last = coding.create_scheme(project_id, name="Last")
    spare_tags = _tags(coding.create_dimension(project_id, name="Type", tags=["reel"], scheme_id=spare["id"]))
    used_tags = _tags(coding.create_dimension(project_id, name="Type", tags=["reel"], scheme_id=used["id"]))
    _tag(project_id, run_id, steps[:1], used_tags["Type"]["reel"])

    # Tagged in the spare scheme, then back: those tags are hidden on the run, and go with the scheme.
    coding.switch_run_scheme(project_id, run_id, spare["id"])
    _tag(project_id, run_id, steps[:2], spare_tags["Type"]["reel"])
    with pytest.raises(coding.CodingError) as refused:
        coding.delete_scheme(project_id, spare["id"])
    assert (refused.value.status_code, refused.value.detail) == (
        409,
        "1 run uses this coding scheme, so it was not deleted.",
    )
    coding.switch_run_scheme(project_id, run_id, used["id"])
    second_run, _ = _run(project_id)
    with pytest.raises(coding.CodingError) as refused:
        coding.delete_scheme(project_id, used["id"])
    assert refused.value.detail == "2 runs use this coding scheme, so it was not deleted."

    coding.delete_scheme(project_id, spare["id"])
    assert [(s["name"], s["position"]) for s in coding.list_schemes(project_id)] == [("Used", 0), ("Last", 1)]
    assert _step_tag_rows() == {(steps[0], used_tags["Type"]["reel"])}
    with database.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM tag_dimensions WHERE scheme_id = ?", (spare["id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM tags WHERE id = ?", (spare_tags["Type"]["reel"],)).fetchone()[0] == 0
    assert coding.hidden_tags(run_id) == []
    coding.delete_scheme(project_id, last["id"])
    assert [s["name"] for s in coding.list_schemes(project_id)] == ["Used"]
    assert coding.run_scheme_id(second_run) == used["id"]


# ── dimensions and tags in a scheme ────────────────────────────────────────────────────────────────────────────


def test_dimension_names_and_the_limit_are_per_scheme(db) -> None:
    project_id = _project()
    one = coding.create_scheme(project_id, name="One")
    two = coding.create_scheme(project_id, name="Two")

    in_one = coding.create_dimension(project_id, name="Type", tags=["reel"], scheme_id=one["id"])
    in_two = coding.create_dimension(project_id, name="TYPE", tags=["reel"], scheme_id=two["id"])
    assert (in_one["id"], in_two["id"]) == (one["id"], two["id"])
    with pytest.raises(coding.CodingError) as refused:
        coding.create_dimension(project_id, name="type", scheme_id=one["id"])
    assert (refused.value.status_code, refused.value.detail) == (
        409,
        "A dimension named “type” already exists in this coding scheme.",
    )
    other = coding.create_dimension(project_id, name="Other", scheme_id=one["id"])["dimensions"][1]
    with pytest.raises(coding.CodingError) as refused:
        coding.update_dimension(project_id, other["id"], fields={"name": "TYPE"}, scheme_id=one["id"])
    assert refused.value.status_code == 409

    # A dimension or tag of another scheme is not found in this one.
    two_dim = in_two["dimensions"][0]
    two_tag = two_dim["tags"][0]["id"]
    for call in (
        lambda: coding.update_dimension(project_id, two_dim["id"], fields={"name": "x"}, scheme_id=one["id"]),
        lambda: coding.delete_dimension(project_id, two_dim["id"], scheme_id=one["id"]),
        lambda: coding.create_tag(project_id, two_dim["id"], name="new", scheme_id=one["id"]),
    ):
        with pytest.raises(coding.CodingError) as refused:
            call()
        assert (refused.value.status_code, refused.value.detail) == (404, "Dimension not found.")
    for call in (
        lambda: coding.update_tag(project_id, two_tag, fields={"name": "x"}, scheme_id=one["id"]),
        lambda: coding.delete_tag(project_id, two_tag, scheme_id=one["id"]),
    ):
        with pytest.raises(coding.CodingError) as refused:
            call()
        assert (refused.value.status_code, refused.value.detail) == (404, "Tag not found.")
    with pytest.raises(coding.CodingError) as refused:
        coding.create_dimension(project_id, name="Lost", scheme_id="missing")
    assert (refused.value.status_code, refused.value.detail) == (404, coding.SCHEME_NOT_IN_PROJECT)

    # The limit counts the dimensions of one scheme: a full scheme leaves room in another.
    for index in range(coding.MAX_DIMENSIONS_PER_SCHEME - 2):
        coding.create_dimension(project_id, name=f"Dim {index}", scheme_id=one["id"])
    with pytest.raises(coding.CodingError) as refused:
        coding.create_dimension(project_id, name="Too many", scheme_id=one["id"])
    assert refused.value.status_code == 422
    assert len(coding.create_dimension(project_id, name="Room", scheme_id=two["id"])["dimensions"]) == 2

    # Writes note who changed the scheme when they are told.
    coding.update_tag(project_id, two_tag, fields={"name": "Reel"}, scheme_id=two["id"], user_id="kevin")
    with database.connect() as conn:
        rows = dict(conn.execute("SELECT id, modified_by FROM coding_schemes").fetchall())
    assert rows == {one["id"]: None, two["id"]: "kevin"}


def test_calls_without_a_scheme_act_on_the_first_one_as_before(db) -> None:
    project_id = _project()
    run_id, steps = _run(project_id)

    # The first dimension makes the project's scheme, and gives it to the runs.
    scheme = coding.create_dimension(project_id, name="Type", tags=["reel", "story"])
    assert (scheme["name"], scheme["description"]) == (coding.DEFAULT_SCHEME_NAME, None)
    first_id = scheme["id"]
    assert coding.run_scheme_id(run_id) == first_id
    assert [s["name"] for s in coding.list_schemes(project_id)] == [coding.DEFAULT_SCHEME_NAME]

    # A second scheme with the same names; the calls without a scheme stay in the first.
    second = coding.create_scheme(project_id, name="Second")
    second_scheme = coding.create_dimension(project_id, name="Type", tags=["reel"], scheme_id=second["id"])
    second_dim = second_scheme["dimensions"][0]
    dim_id = scheme["dimensions"][0]["id"]
    reel_id, story_id = (t["id"] for t in scheme["dimensions"][0]["tags"])

    scheme = coding.create_dimension(project_id, name="Gesture", tags=["tap"])
    assert scheme["id"] == first_id and [d["name"] for d in scheme["dimensions"]] == ["Type", "Gesture"]
    scheme = coding.update_dimension(project_id, dim_id, fields={"short_name": "type", "position": 1})
    assert [d["name"] for d in scheme["dimensions"]] == ["Gesture", "Type"]
    scheme = coding.create_tag(project_id, dim_id, name="advert")
    scheme = coding.update_tag(project_id, story_id, fields={"name": "Story", "position": 0})
    assert [t["name"] for t in scheme["dimensions"][1]["tags"]] == ["Story", "reel", "advert"]
    scheme = coding.delete_tag(project_id, reel_id)
    assert [t["name"] for t in scheme["dimensions"][1]["tags"]] == ["Story", "advert"]
    gesture_id = scheme["dimensions"][0]["id"]
    scheme = coding.delete_dimension(project_id, gesture_id)
    assert [d["name"] for d in scheme["dimensions"]] == ["Type"]
    assert coding.get_scheme(project_id) == scheme
    # The second scheme's own dimension cannot be reached that way.
    with pytest.raises(coding.CodingError) as refused:
        coding.delete_dimension(project_id, second_dim["id"])
    assert refused.value.status_code == 404
    assert coding.get_scheme(project_id, scheme_id=second["id"]) == second_scheme

    # Tagging works as before, in the run's scheme.
    assert _tag(project_id, run_id, steps[:1], story_id) == {steps[0]: [story_id]}

    # A project without any scheme: nothing to change, and nothing made by trying.
    empty = _project("Empty")
    with pytest.raises(coding.CodingError) as refused:
        coding.update_dimension(empty, "missing", fields={"name": "x"})
    assert (refused.value.status_code, refused.value.detail) == (404, "Dimension not found.")
    with pytest.raises(coding.CodingError) as refused:
        coding.create_tag(empty, "missing", name="x")
    assert refused.value.status_code == 404
    assert coding.list_schemes(empty) == []


# ── a run's scheme: switching, bringing tags over, hidden tags ─────────────────────────────────────────────────


def test_switching_hides_the_tags_of_the_old_scheme_and_switching_back_shows_them(db) -> None:
    project_id = _project()
    run_id, steps = _run(project_id)
    a = _tags(coding.create_dimension(project_id, name="Type", tags=["reel", "story"]))
    first_id = coding.run_scheme_id(run_id)
    b_summary = coding.create_scheme(project_id, name="B")
    b = _tags(coding.create_dimension(project_id, name="Mood", tags=["calm"], scheme_id=b_summary["id"]))
    _tag(project_id, run_id, steps[:2], a["Type"]["reel"])
    other_run, other_steps = _run(project_id)
    _tag(project_id, other_run, other_steps[:1], a["Type"]["reel"])

    switched = coding.switch_run_scheme(project_id, run_id, b_summary["id"], user_id="kevin")
    assert switched == {"coding_scheme_id": b_summary["id"], "coding_scheme_name": "B", "brought_over": 0}
    assert coding.get_scheme_for_run(run_id)["id"] == b_summary["id"]
    assert coding.hidden_tags(run_id) == [{"scheme_id": first_id, "scheme_name": "Coding scheme", "step_count": 2}]
    assert coding.hidden_tags(other_run) == []
    # Step counts are of every step with the tag, hidden ones too.
    assert coding.get_scheme(project_id)["dimensions"][0]["tags"][0]["step_count"] == 3
    with database.connect() as conn:
        assert conn.execute("SELECT modified_by FROM detection_runs WHERE id = ?", (run_id,)).fetchone()[0] == "kevin"

    # Tagging now works in the new scheme only, and leaves the hidden tags alone.
    assert _tag(project_id, run_id, steps[:1], b["Mood"]["calm"]) == {steps[0]: [b["Mood"]["calm"]]}
    assert (steps[0], a["Type"]["reel"]) in _step_tag_rows()

    # Switching back shows the old tags again, and hides the new ones.
    back = coding.switch_run_scheme(project_id, run_id, first_id)
    assert back["coding_scheme_name"] == "Coding scheme"
    assert _tag(project_id, run_id, steps, a["Type"]["story"]) == {
        steps[0]: [a["Type"]["reel"], a["Type"]["story"]],
        steps[1]: [a["Type"]["reel"], a["Type"]["story"]],
        steps[2]: [a["Type"]["story"]],
    }
    assert coding.hidden_tags(run_id) == [{"scheme_id": b_summary["id"], "scheme_name": "B", "step_count": 1}]

    # The same scheme again changes nothing; another project's scheme or run is refused.
    assert coding.switch_run_scheme(project_id, run_id, first_id, bring_over=True)["brought_over"] == 0
    elsewhere = _project("Elsewhere")
    foreign = coding.create_scheme(elsewhere, name="Foreign")
    with pytest.raises(coding.CodingError) as refused:
        coding.switch_run_scheme(project_id, run_id, foreign["id"])
    assert (refused.value.status_code, refused.value.detail) == (404, coding.SCHEME_NOT_IN_PROJECT)
    foreign_run, _ = _run(elsewhere)
    with pytest.raises(coding.CodingError) as refused:
        coding.switch_run_scheme(project_id, foreign_run, first_id)
    assert refused.value.status_code == 404
    assert coding.run_scheme_id(foreign_run) == foreign["id"]


def test_bringing_tags_over_matches_names_and_respects_one_tag_dimensions(db) -> None:
    project_id = _project()
    run_id, (s1, s2, s3) = _run(project_id)
    old = coding.create_scheme(project_id, name="Old")
    coding.create_dimension(project_id, name="Type", tags=["reel", "story"], scheme_id=old["id"])
    coding.create_dimension(project_id, name="Gesture", tags=["tap", "swipe"], scheme_id=old["id"])
    a = _tags(coding.create_dimension(project_id, name="Only old", tags=["x"], scheme_id=old["id"]))
    new = coding.create_scheme(project_id, name="New")
    coding.create_dimension(project_id, name="type", tags=["REEL", "story", "advert"], scheme_id=new["id"])
    coding.create_dimension(project_id, name="GESTURE", multiple=False, tags=["tap", "swipe"], scheme_id=new["id"])
    b = _tags(coding.create_dimension(project_id, name="Only new", tags=["x"], scheme_id=new["id"]))

    _tag(project_id, run_id, [s1], a["Type"]["reel"], a["Type"]["story"], a["Gesture"]["tap"], a["Gesture"]["swipe"])
    _tag(project_id, run_id, [s1], a["Only old"]["x"])
    _tag(project_id, run_id, [s2], a["Gesture"]["swipe"])
    with database.connect() as conn:
        conn.execute("UPDATE step_tags SET tagged_by = 'coder-1', tagged_at = '2026-01-01T00:00:00+00:00'")
    # s2 had "tap" in the new scheme from an earlier time the run used it; GESTURE takes one tag only.
    coding.switch_run_scheme(project_id, run_id, new["id"])
    _tag(project_id, run_id, [s2], b["GESTURE"]["tap"])
    coding.switch_run_scheme(project_id, run_id, old["id"])
    old_rows = _step_tag_rows()

    result = coding.switch_run_scheme(project_id, run_id, new["id"], bring_over=True)
    assert result == {"coding_scheme_id": new["id"], "coding_scheme_name": "New", "brought_over": 1}
    assert _shown(project_id, run_id, [s1, s2, s3], b["Only new"]["x"]) == {
        s1: [b["type"]["REEL"], b["type"]["story"], b["GESTURE"]["tap"]],
        s2: [b["GESTURE"]["tap"]],
        s3: [],
    }
    # The old tags stay (hidden), and who gave a tag, and when, came along.
    assert old_rows <= _step_tag_rows()
    with database.connect() as conn:
        brought = conn.execute(
            "SELECT tagged_by, tagged_at FROM step_tags WHERE step_id = ? AND tag_id = ?", (s1, b["type"]["REEL"])
        ).fetchone()
    assert tuple(brought) == ("coder-1", "2026-01-01T00:00:00+00:00")
    assert coding.hidden_tags(run_id) == [{"scheme_id": old["id"], "scheme_name": "Old", "step_count": 2}]

    # Bringing over again from the old scheme adds nothing new.
    coding.switch_run_scheme(project_id, run_id, old["id"])
    assert coding.switch_run_scheme(project_id, run_id, new["id"], bring_over=True)["brought_over"] == 0


def test_hidden_tags_are_listed_per_scheme_and_can_be_cleared(db) -> None:
    project_id = _project()
    run_id, steps = _run(project_id)
    schemes = [coding.create_scheme(project_id, name=name) for name in ("A", "B", "C")]
    tags = [
        _tags(coding.create_dimension(project_id, name="Type", tags=["reel", "story"], scheme_id=s["id"]))["Type"]
        for s in schemes
    ]
    _tag(project_id, run_id, steps[:2], tags[0]["reel"], tags[0]["story"])  # the run uses A, its first
    coding.switch_run_scheme(project_id, run_id, schemes[1]["id"])
    _tag(project_id, run_id, steps[2:], tags[1]["reel"])
    coding.switch_run_scheme(project_id, run_id, schemes[2]["id"])
    _tag(project_id, run_id, steps, tags[2]["story"])

    assert coding.hidden_tags(run_id) == [
        {"scheme_id": schemes[0]["id"], "scheme_name": "A", "step_count": 2},
        {"scheme_id": schemes[1]["id"], "scheme_name": "B", "step_count": 1},
    ]
    assert coding.clear_hidden_tags(run_id, scheme_id=schemes[2]["id"]) == 0  # its own scheme is never touched
    assert coding.clear_hidden_tags(run_id, scheme_id=schemes[0]["id"]) == 4
    assert coding.hidden_tags(run_id) == [{"scheme_id": schemes[1]["id"], "scheme_name": "B", "step_count": 1}]
    assert coding.clear_hidden_tags(run_id) == 1
    assert coding.hidden_tags(run_id) == []
    assert _step_tag_rows() == {(step, tags[2]["story"]) for step in steps}
    assert coding.clear_hidden_tags(run_id) == 0


# ── tagging steps and carrying tags over ───────────────────────────────────────────────────────────────────────


def test_step_tags_only_take_tags_of_the_runs_scheme(db) -> None:
    project_id = _project()
    run_id, steps = _run(project_id)

    # A run in a project without a scheme cannot be tagged yet.
    with pytest.raises(coding.CodingError) as refused:
        _tag(project_id, run_id, steps[:1], "anything")
    assert (refused.value.status_code, refused.value.detail) == (422, "This run has no coding scheme yet.")

    a = _tags(coding.create_dimension(project_id, name="Type", tags=["reel"]))
    other = coding.create_scheme(project_id, name="Other")
    b = _tags(coding.create_dimension(project_id, name="Type", tags=["reel"], scheme_id=other["id"]))
    for add, remove in (([b["Type"]["reel"]], []), ([], [b["Type"]["reel"]])):
        with pytest.raises(coding.CodingError) as refused:
            coding.apply_step_tags(project_id, run_id, candidate_ids=steps[:1], add=add, remove=remove, user_id="c")
        assert (refused.value.status_code, refused.value.detail) == (
            422,
            "Some of these tags are not in this project's coding scheme (any more).",
        )
    assert _tag(project_id, run_id, steps[:1], a["Type"]["reel"]) == {steps[0]: [a["Type"]["reel"]]}

    # A run left without a scheme in a project that has one takes the project's first.
    with database.connect() as conn:
        conn.execute("UPDATE detection_runs SET coding_scheme_id = NULL WHERE id = ?", (run_id,))
    assert _tag(project_id, run_id, steps[1:2], a["Type"]["reel"]) == {steps[1]: [a["Type"]["reel"]]}
    assert coding.run_scheme_id(run_id) == _first_scheme(project_id)


def test_carry_over_copies_only_tags_of_the_target_runs_scheme(db) -> None:
    project_id = _project()
    source, (a1, a2) = _run(project_id, steps=2)
    first = _tags(coding.create_dimension(project_id, name="Type", tags=["reel", "story"]))
    second_summary = coding.create_scheme(project_id, name="Second")
    second = _tags(coding.create_dimension(project_id, name="Mood", tags=["calm"], scheme_id=second_summary["id"]))
    # The source has tags in both schemes: the first shown, the second hidden.
    coding.switch_run_scheme(project_id, source, second_summary["id"])
    _tag(project_id, source, [a1, a2], second["Mood"]["calm"])
    coding.switch_run_scheme(project_id, source, _first_scheme(project_id))
    _tag(project_id, source, [a1], first["Type"]["reel"])

    target, (b1, b2) = _run(project_id, steps=2)
    coding.switch_run_scheme(project_id, target, second_summary["id"])
    assert coding.carry_over_tags(source, target, {a1: b1, a2: b2}) == 2
    target_rows = {row for row in _step_tag_rows() if row[0] in (b1, b2)}
    assert target_rows == {(b1, second["Mood"]["calm"]), (b2, second["Mood"]["calm"])}

    # A target without a scheme takes nothing.
    elsewhere = _project("Elsewhere")
    lonely, (c1,) = _run(elsewhere, steps=1)
    assert coding.carry_over_tags(source, lonely, {a1: c1}) == 0


# ── codebooks per scheme ───────────────────────────────────────────────────────────────────────────────────────


CODEBOOK = "dimension,tags_per_step,tag\nType,one,reel\nType,,story\nMood,several,calm\n".encode("utf-8")


def test_codebooks_are_checked_against_and_imported_into_one_scheme(db) -> None:
    project_id = _project()
    run_id, steps = _run(project_id)

    # Into a project without a scheme: the import makes the first, and its runs take it.
    check = codebook.check_codebook(project_id, CODEBOOK)
    assert check.problems == () and [d.name for d in check.new_dimensions] == ["Type", "Mood"]
    scheme = codebook.import_codebook(project_id, CODEBOOK, seen=check.seen)
    assert scheme["name"] == coding.DEFAULT_SCHEME_NAME
    assert coding.run_scheme_id(run_id) == scheme["id"]

    # Into a second scheme, which has a "Type" of its own taking several tags, on two of a step's tags.
    second = coding.create_scheme(project_id, name="Second")
    own = _tags(coding.create_dimension(project_id, name="Type", tags=["reel", "story"], scheme_id=second["id"]))
    coding.switch_run_scheme(project_id, run_id, second["id"])
    _tag(project_id, run_id, steps[:1], own["Type"]["reel"], own["Type"]["story"])
    check = codebook.check_codebook(project_id, CODEBOOK, scheme_id=second["id"])
    assert [d.name for d in check.new_dimensions] == ["Mood"]
    switch = next(diff for diff in check.differences if diff.field == "tags_per_step")
    assert switch.blocked_by_steps == 1  # counted in this scheme only
    with pytest.raises(coding.CodingError) as refused:
        codebook.import_codebook(project_id, CODEBOOK, seen=check.seen, use_file=[switch.key], scheme_id=second["id"])
    assert refused.value.status_code == 422
    imported = codebook.import_codebook(project_id, CODEBOOK, seen=check.seen, scheme_id=second["id"], user_id="kevin")
    assert imported["id"] == second["id"]
    assert [d["name"] for d in imported["dimensions"]] == ["Type", "Mood"]
    assert imported["dimensions"][0]["multiple"] is True
    # The first scheme is as it was, and a check against it finds nothing to do.
    first_check = codebook.check_codebook(project_id, CODEBOOK)
    assert (first_check.new_dimensions, first_check.new_tags, first_check.differences) == ((), (), ())

    # The fingerprint is of the scheme checked: a change in another scheme does not block an import.
    check = codebook.check_codebook(project_id, CODEBOOK, scheme_id=second["id"])
    coding.create_dimension(project_id, name="Meanwhile")
    codebook.import_codebook(project_id, CODEBOOK, seen=check.seen, scheme_id=second["id"])

    for call in (
        lambda: codebook.check_codebook(project_id, CODEBOOK, scheme_id="missing"),
        lambda: codebook.import_codebook(project_id, CODEBOOK, seen=check.seen, scheme_id="missing"),
    ):
        with pytest.raises(coding.CodingError) as refused:
            call()
        assert (refused.value.status_code, refused.value.detail) == (404, coding.SCHEME_NOT_IN_PROJECT)
