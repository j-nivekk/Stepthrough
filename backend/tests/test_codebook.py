"""CSV codebook reading, comparison, template and import endpoints."""

from __future__ import annotations

import codecs
import io
import json
import sqlite3
import zipfile

import pytest
from fastapi.testclient import TestClient

from app import account_routes, accounts, codebook, coding, main, repository
from app.services.export_tables import csv_bytes
from app.user_admin import create_account

PASSWORD = "codebook test password"


def _ok(response):
    assert response.status_code in (200, 204), response.text
    return response.json() if response.status_code == 200 else None


def _seed_project_with_steps(client: TestClient, video_factory, *, name: str = "Study", steps: int = 3):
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
        _ok(client.post(f"/runs/{run_id}/candidates/manual", json={"timestamp_ms": 300 + 600 * i}))["id"]
        for i in range(steps)
    ]
    return project_id, recording_id, run_id, step_ids


def _upload_file(content: bytes, filename: str = "codebook.csv") -> dict[str, tuple[str, bytes, str]]:
    return {"file": (filename, content, "text/csv")}


# ── reading the CSV ────────────────────────────────────────────────────────────────────────────────────────────


def test_read_codebook_delimiters_encodings_and_sep_line() -> None:
    # Semicolon delimited
    semi = "dimension;tag;tags_per_step\nPost;Video;one\nPost;Photo;\n".encode("utf-8")
    cb = codebook.read_codebook(semi)
    assert cb.problems == ()
    assert not cb.guessed_encoding
    assert len(cb.dimensions) == 1
    assert cb.dimensions[0].name == "Post"
    assert cb.dimensions[0].multiple is False
    assert [t.name for t in cb.dimensions[0].tags] == ["Video", "Photo"]

    # Tab delimited
    tsv = "dimension\ttag\ttag_description\ngesture\ttap\ta brief touch\n".encode("utf-8")
    cb_tsv = codebook.read_codebook(tsv)
    assert cb_tsv.problems == ()
    assert cb_tsv.dimensions[0].tags[0].description == "a brief touch"

    # Excel sep=; line is skipped and determines delimiter; row numbers stay 1-based from header
    sep_csv = "sep=;\ndimension;tag;tags_per_step\ngesture;tap;bogus\n".encode("utf-8")
    cb_sep = codebook.read_codebook(sep_csv)
    assert len(cb_sep.problems) == 1
    assert cb_sep.problems[0].row == 2
    assert "several" in cb_sep.problems[0].message and "one" in cb_sep.problems[0].message

    # UTF-16 with BOM (LE and BE)
    utf16_le = "dimension,tag\ncafé,crème\n".encode("utf-16-le")
    cb_le = codebook.read_codebook(codecs.BOM_UTF16_LE + utf16_le)
    assert cb_le.problems == ()
    assert not cb_le.guessed_encoding
    assert cb_le.dimensions[0].name == "café"
    assert cb_le.dimensions[0].tags[0].name == "crème"

    utf16_be = "dimension,tag\ncafé,crème\n".encode("utf-16-be")
    cb_be = codebook.read_codebook(codecs.BOM_UTF16_BE + utf16_be)
    assert cb_be.problems == ()
    assert not cb_be.guessed_encoding
    assert cb_be.dimensions[0].tags[0].name == "crème"

    # cp1252 fallback sets guessed_encoding
    cp1252 = "dimension,tag\ncafé,naïve\n".encode("cp1252")
    cb_cp = codebook.read_codebook(cp1252)
    assert cb_cp.problems == ()
    assert cb_cp.guessed_encoding is True
    assert cb_cp.dimensions[0].name == "café"
    assert cb_cp.dimensions[0].tags[0].name == "naïve"


@pytest.mark.parametrize("encoding", ["cp1252", "mac_roman"])
@pytest.mark.parametrize(
    "words",
    [
        ["réagir", "écrire"],
        ["geïnteresseerd", "beëindigd", "één keer"],
        ["für später", "Größe"],
        ["año", "acción"],
        ["smørrebrød"],
        ["it’s an ad", "“quoted”", "from – to"],
        ["École", "Öffnen"],
        ["ÉCOLE"],
    ],
)
def test_the_old_encodings_of_excel_on_windows_and_on_a_mac_are_told_apart(encoding: str, words: list[str]) -> None:
    raw = "dimension,tag\n" + "".join(f"mood,{word}\n" for word in words)
    cb = codebook.read_codebook(raw.encode(encoding))
    assert [tag.name for tag in cb.dimensions[0].tags] == words
    assert cb.guessed_encoding is True


def test_rows_that_a_spreadsheet_kept_in_one_cell_are_split() -> None:
    raw = (
        "dimension,dimension_description,tag,tag_description\r\n"
        "\"mood,\"\"how it feels, in short\"\",happy,\"\r\n"
        "mood,,sad,\r\n"
        "\"a name, with a comma\"\r\n"
    )
    cb = codebook.read_codebook(raw.encode("utf-8"))
    assert cb.problems == ()
    assert cb.dimensions[0].description == "how it feels, in short"
    assert [tag.name for tag in cb.dimensions[0].tags] == ["happy", "sad"]
    assert cb.dimensions[1].name == "a name, with a comma"


def test_read_codebook_file_level_refusals() -> None:
    # Oversized file
    cb_big = codebook.read_codebook(b"a" * (codebook.MAX_CODEBOOK_BYTES + 1))
    assert len(cb_big.problems) == 1 and cb_big.problems[0].row is None

    # Workbooks (.xlsx ZIP and legacy .xls OLE)
    for magic in (b"PK\x03\x04rest", b"\xd0\xcf\x11\xe0rest"):
        cb_wb = codebook.read_codebook(magic)
        assert cb_wb.problems == (
            codebook.Problem(None, "This is a workbook, not a CSV file. Save or export it as CSV first."),
        )

    # Empty and whitespace-only
    for empty in (b"", b"   \r\n  ", b"sep=;\r\n"):
        cb_empty = codebook.read_codebook(empty)
        assert len(cb_empty.problems) == 1 and cb_empty.problems[0].row is None

    # NUL bytes
    cb_nul = codebook.read_codebook(b"dimension,tag\npost,vid\x00eo\n")
    assert len(cb_nul.problems) == 1 and cb_nul.problems[0].row is None

    # Good header with no rows (or only blank rows)
    cb_nodims = codebook.read_codebook(b"dimension,tag\n\n , \n")
    assert cb_nodims.problems == (codebook.Problem(None, "The file has no dimensions."),)


def test_read_codebook_headers_normalisation_ignored_and_duplicates() -> None:
    raw = (
        " Dimension , Short-Name , Dimension Description , tags per step , Column , Steps , Exported-Steps , Tag , Tag-Description , Notes , Extra Col \n"
        "Type of Post,post,Kinds of post,SEVERAL,tags_post,4,2,video,a video,ignore me,ignored too\n"
    ).encode("utf-8")
    cb = codebook.read_codebook(raw)
    assert cb.problems == ()
    assert cb.ignored_columns == ("Notes", "Extra Col")
    dim = cb.dimensions[0]
    assert dim.name == "Type of Post"
    assert dim.short_name == "post"
    assert dim.description == "Kinds of post"
    assert dim.multiple is True
    assert dim.tags == (codebook.CodebookTag(name="video", description="a video"),)

    # Missing required column names which one and mentions the template
    cb_missing = codebook.read_codebook(b"dimension,short_name\npost,p\n")
    assert len(cb_missing.problems) == 1
    assert "tag" in cb_missing.problems[0].message
    assert "template" in cb_missing.problems[0].message

    # Duplicate used header is a problem
    cb_dup = codebook.read_codebook(b"dimension,tag,short_name,short-name\npost,video,a,b\n")
    assert any("short_name" in p.message and p.row == 1 for p in cb_dup.problems)


def test_read_codebook_multiline_cells_and_spreadsheet_row_numbers() -> None:
    # Row 2 has 3 physical lines inside a quoted description; row 3 is empty; row 4 has an error.
    # Spreadsheet row numbers must be 2, 3, 4 (NOT line_num 6).
    raw = (
        'dimension,dimension_description,tag,tag_description\n'
        'gesture,"first line\nsecond line\nthird line",tap,"quick\n  touch"\n'
        ',,,\n'
        'gesture,,bad;tag,\n'
        'gesture,,ok,"unclosed quote\n'
    ).encode("utf-8")
    cb = codebook.read_codebook(raw)
    # Descriptions collapse line breaks and repeated whitespace to a single space
    assert cb.dimensions[0].description == "first line second line third line"
    assert cb.dimensions[0].tags[0].description == "quick touch"
    # Row 4 has semicolon tag, row 5 has unclosed quotation mark
    assert [(p.row, p.message) for p in cb.problems] == [
        (4, "Tag names cannot contain semicolons."),
        (5, "A quotation mark in this row is not closed, or stands in the middle of a cell."),
    ]


def test_read_codebook_row_rules_and_collecting_all_problems() -> None:
    raw = (
        "dimension,short_name,dimension_description,tags_per_step,tag,tag_description\n"
        ",s,,,orphan,\n"  # row 2: empty dimension with none above
        "gesture,g,hand move,several,tap,a tap\n"  # row 3: valid
        ",g,hand move,several,swipe,\n"  # row 4: inherits gesture, matching details
        "post,,posts,,video,\n"  # row 5: another dimension
        "GESTURE,other_short,other desc,one,TAP,\n"  # row 6: non-contiguous gesture, 3 conflicting details + dup tag
        "empty dim,,,,,only desc\n"  # row 7: tag_description without tag
        "only dim,,,,,\n"  # row 8: valid dimension without tags
        "gesture,,,,extra_cell,,nonempty_extra\n"  # row 9: extra non-empty cell
        "gesture,,,,#NAME?,\n"  # row 10: spreadsheet error
        "#REF!,,,,foo,\n"  # row 11: spreadsheet error in dimension
        "gesture,,,maybe,pinch,\n"  # row 12: bad tags_per_step
    ).encode("utf-8")
    cb = codebook.read_codebook(raw)
    by_row: dict[int | None, list[str]] = {}
    for problem in cb.problems:
        by_row.setdefault(problem.row, []).append(problem.message)

    assert 2 in by_row
    assert len(by_row[6]) == 4
    assert by_row[6] == [
        "Another shorthand for “gesture” than in row 3.",
        "Another description of “gesture” than in row 3.",
        "Another tags_per_step for “gesture” than in row 3.",
        "The tag “TAP” is already in “gesture”, in row 3.",
    ]
    assert 7 in by_row
    assert 8 not in by_row
    assert 9 in by_row
    assert any("formula" in m for m in by_row[10])
    assert any("formula" in m for m in by_row[11])
    assert any("several" in m and "one" in m for m in by_row[12])

    # Empty trailing extra cells are not a problem
    trailing_ok = b"dimension,tag\npost,video,,,\n"
    assert codebook.read_codebook(trailing_ok).problems == ()

    # First spelling wins across non-contiguous rows; dimension without tags is preserved
    dim_names = [d.name for d in cb.dimensions]
    assert "gesture" in dim_names
    assert "only dim" in dim_names
    only_dim = next(d for d in cb.dimensions if d.name == "only dim")
    assert only_dim.tags == ()


def test_rows_below_a_dimension_that_cannot_be_read_are_not_wrong_themselves() -> None:
    raw = "dimension,tag\n" + "d" * 61 + ",a\n,b\n,c\nmood,happy\n,sad\n#NAME?,x\n,y\n"
    cb = codebook.read_codebook(raw.encode("utf-8"))
    assert [problem.row for problem in cb.problems] == [2, 7]
    assert [(dim.name, [tag.name for tag in dim.tags]) for dim in cb.dimensions] == [("mood", ["happy", "sad"])]


def test_a_file_that_is_wrong_all_the_way_down_gives_a_short_list() -> None:
    raw = "dimension,tag\n" + "mood,a;b\n" * (codebook.MAX_CODEBOOK_ROWS + 1)
    problems = codebook.read_codebook(raw.encode("utf-8")).problems
    assert len(problems) == codebook.MAX_PROBLEMS_SHOWN + 1
    assert problems[0] == codebook.Problem(None, "This file has more than 20,000 rows.")
    assert problems[1].row == 2
    assert problems[-1].message == "And 19,801 more."


def test_a_file_that_is_far_too_large_is_refused_before_it_is_stored(client: TestClient) -> None:
    project_id = client.post("/projects", json={"name": "Large"}).json()["id"]
    large = b"dimension,tag\n" + b"x" * (codebook.MAX_CODEBOOK_BYTES + 512 * 1024)
    for path in ("import/check", "import"):
        response = client.post(
            f"/projects/{project_id}/coding-scheme/{path}",
            files={"file": ("large.csv", large, "text/csv")},
            data={"seen": "x"},
        )
        assert response.status_code == 413
        assert response.json()["detail"] == codebook.TOO_LARGE


def test_read_codebook_all_spreadsheet_errors_and_limits() -> None:
    for err in ("#NAME?", "#REF!", "#VALUE!", "#N/A", "#DIV/0!", "#NULL!", "#NUM!"):
        cb = codebook.read_codebook(f"dimension,tag\npost,{err}\n".encode("utf-8"))
        assert len(cb.problems) == 1
        assert cb.problems[0].row == 2
        assert "formula" in cb.problems[0].message

    # More than MAX_DIMENSIONS_PER_PROJECT dimensions
    lines = ["dimension,tag"] + [f"dim {i},t" for i in range(coding.MAX_DIMENSIONS_PER_PROJECT + 1)]
    cb_many_dims = codebook.read_codebook("\n".join(lines).encode("utf-8"))
    assert any(p.row is None and str(coding.MAX_DIMENSIONS_PER_PROJECT) in p.message for p in cb_many_dims.problems)

    # More than MAX_TAGS_PER_DIMENSION tags
    lines = ["dimension,tag"] + [f"dim,tag {i}" for i in range(coding.MAX_TAGS_PER_DIMENSION + 1)]
    cb_many_tags = codebook.read_codebook("\n".join(lines).encode("utf-8"))
    assert any(p.row is None and str(coding.MAX_TAGS_PER_DIMENSION) in p.message for p in cb_many_tags.problems)

    # More than MAX_CODEBOOK_ROWS rows
    many_rows = "dimension,tag\n" + ("dim,t\n" * (codebook.MAX_CODEBOOK_ROWS + 1))
    cb_rows = codebook.read_codebook(many_rows.encode("utf-8"))
    assert any(p.row is None and "20,000" in p.message for p in cb_rows.problems)


# ── comparing against a scheme ─────────────────────────────────────────────────────────────────────────────────


def test_compare_rules_and_fingerprint() -> None:
    scheme = {
        "dimensions": [
            {
                "id": "d1",
                "name": "type of post",
                "short_name": None,
                "description": "old   desc\nwith break",
                "multiple": True,
                "column": "tags_type_of_post",
                "tags": [
                    {"id": "t1", "name": "video", "description": None, "step_count": 3},
                    {"id": "t2", "name": "photo", "description": "still picture", "step_count": 2},
                    {"id": "t3", "name": "story", "description": None, "step_count": 4},
                ],
            },
            {
                "id": "d2",
                "name": "gesture",
                "short_name": "gest",
                "description": "hand action",
                "multiple": True,
                "column": "tags_gesture",
                "tags": [
                    {"id": "t4", "name": "tap", "description": None, "step_count": 5},
                ],
            },
        ]
    }
    raw = (
        "dimension,short_name,dimension_description,tags_per_step,tag,tag_description\n"
        "Type of Post,post,old desc with break,one,Video,a playing clip\n"
        "Type of Post,,,,photo,one or more stills\n"
        "Type of Post,,,,advert,sponsored\n"
        "mood,,,,happy,\n"
    ).encode("utf-8")
    parsed = codebook.read_codebook(raw)
    assert parsed.problems == ()

    check = codebook.compare(scheme, {"d1": 2}, parsed, dimension_steps={"d1": 6, "d2": 5})
    assert check.problems == ()
    assert check.dimension_count == 2
    assert check.tag_count == 4

    assert check.new_dimensions == (codebook.NewDimension(name="mood", tags_per_step="several", tags=("happy",)),)
    assert check.new_tags == (codebook.NewTags(dimension="type of post", tags=("advert",)),)
    assert check.filled == (
        codebook.FilledField(dimension="type of post", tag=None, field="short_name", value="post"),
        codebook.FilledField(dimension="type of post", tag="video", field="description", value="a playing clip"),
    )

    diffs_by_key = {d.key: d for d in check.differences}
    assert set(diffs_by_key) == {"d1:name", "d1:tags_per_step", "t1:name", "t2:description"}
    assert diffs_by_key["d1:name"].current == "type of post"
    assert diffs_by_key["d1:name"].from_file == "Type of Post"
    assert diffs_by_key["d1:tags_per_step"].blocked_by_steps == 2
    assert diffs_by_key["d1:tags_per_step"].current == "several"
    assert diffs_by_key["d1:tags_per_step"].from_file == "one"
    assert diffs_by_key["t1:name"].tag == "video"
    assert diffs_by_key["t2:description"].from_file == "one or more stills"

    # Missing: 'story' in type of post (maybe_renamed because advert is new), and 'gesture' once without its tags
    assert check.missing == (
        codebook.MissingItem(dimension="type of post", tag="story", step_count=4, maybe_renamed=True),
        codebook.MissingItem(dimension="gesture", tag=None, step_count=5, maybe_renamed=True),
    )

    # Empty cell in file where project has something: no difference
    sparse = codebook.read_codebook(b"dimension,tag\ngesture,tap\n")
    sparse_check = codebook.compare(scheme, {}, sparse, dimension_steps={"d1": 6, "d2": 5})
    assert sparse_check.differences == ()
    assert sparse_check.filled == ()
    assert sparse_check.missing == (
        codebook.MissingItem(dimension="type of post", tag=None, step_count=6, maybe_renamed=False),
    )

    # Combined limits (project + new > MAX) yield problems and empty lists
    full_scheme = {
        "dimensions": [
            {"id": f"d{i}", "name": f"Dim {i}", "short_name": None, "description": None, "multiple": True, "tags": []}
            for i in range(coding.MAX_DIMENSIONS_PER_PROJECT)
        ]
    }
    over = codebook.read_codebook(b"dimension,tag\nBrand New,x\n")
    over_check = codebook.compare(full_scheme, {}, over)
    assert len(over_check.problems) == 1 and over_check.problems[0].row is None
    assert over_check.new_dimensions == ()
    assert over_check.missing == ()
    assert over_check.ignored_columns == ()

    # Fingerprint ignores step counts, but reacts to whether any step has several tags
    fp_base = codebook.fingerprint(scheme, {"d1": 0})
    scheme_more_steps = json.loads(json.dumps(scheme))
    scheme_more_steps["dimensions"][0]["tags"][0]["step_count"] = 99
    assert codebook.fingerprint(scheme_more_steps, {"d1": 0}) == fp_base
    fp_multi = codebook.fingerprint(scheme, {"d1": 1})
    assert fp_multi != fp_base
    assert codebook.fingerprint(scheme, {"d1": 5}) == fp_multi


# ── endpoints ──────────────────────────────────────────────────────────────────────────────────────────────────


def test_template_and_bom_behaviour(client: TestClient, video_factory) -> None:
    tmpl_resp = client.get("/coding-scheme/template.csv")
    assert tmpl_resp.status_code == 200
    assert tmpl_resp.headers["content-disposition"] == 'attachment; filename="coding-scheme-template.csv"'
    assert tmpl_resp.content.startswith(b"\xef\xbb\xbf")

    parsed = codebook.read_codebook(tmpl_resp.content)
    assert parsed.problems == ()
    assert [d.name for d in parsed.dimensions] == ["type of post", "Did they finish watching?"]
    assert parsed.dimensions[0].short_name == "post"
    assert parsed.dimensions[0].multiple is True
    assert [t.name for t in parsed.dimensions[0].tags] == ["video", "photo", "advert"]
    assert parsed.dimensions[1].short_name == "finished"
    assert parsed.dimensions[1].multiple is False
    assert [t.name for t in parsed.dimensions[1].tags] == ["yes", "no", "unclear"]

    # Import template into an empty project
    project_id, _rec_id, run_id, (step_id,) = _seed_project_with_steps(client, video_factory, name="From template", steps=1)
    check = _ok(client.post(f"/projects/{project_id}/coding-scheme/import/check", files=_upload_file(tmpl_resp.content)))
    assert check["problems"] == []
    assert len(check["new_dimensions"]) == 2
    # Check does not change the project
    assert _ok(client.get(f"/projects/{project_id}/coding-scheme")) == {"id": None, "name": None, "description": None, "dimensions": []}

    imported = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/import",
            files=_upload_file(tmpl_resp.content),
            data={"seen": check["seen"], "use_file": "[]"},
        )
    )
    assert [d["name"] for d in imported["dimensions"]] == ["type of post", "Did they finish watching?"]
    assert imported["dimensions"][0]["short_name"] == "post"
    assert imported["dimensions"][1]["multiple"] is False

    # Download codebook has UTF-8 BOM, whereas export ZIP CSVs do NOT have a BOM
    dl = client.get(f"/projects/{project_id}/coding-scheme.csv")
    assert dl.status_code == 200
    assert dl.content.startswith(b"\xef\xbb\xbf")

    _ok(client.patch(f"/candidates/{step_id}", json={"status": "accepted"}))
    bundle = _ok(client.post(f"/runs/{run_id}/export", json={"mode": "accepted"}))
    zip_resp = client.get(bundle["zip_url"])
    assert zip_resp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(zip_resp.content)) as archive:
        for member in archive.namelist():
            if member.endswith(".csv"):
                assert not archive.read(member).startswith(b"\xef\xbb\xbf"), f"{member} must not have BOM"

    # Helper default stays BOM-free
    assert not csv_bytes(["a"], [["1"]]).startswith(b"\xef\xbb\xbf")
    assert csv_bytes(["a"], [["1"]], bom=True).startswith(b"\xef\xbb\xbf")


def test_round_trip_export_into_empty_and_same_project(client: TestClient) -> None:
    p1 = _ok(client.post("/projects", json={"name": "Source"}))["id"]
    p2 = _ok(client.post("/projects", json={"name": "Target"}))["id"]

    _ok(
        client.post(
            f"/projects/{p1}/coding-scheme/dimensions",
            json={"name": "type of post", "short_name": "post", "description": "Kind of post", "multiple": True},
        )
    )
    s1 = _ok(client.get(f"/projects/{p1}/coding-scheme"))
    d1_id = s1["dimensions"][0]["id"]
    _ok(client.post(f"/projects/{p1}/coding-scheme/dimensions/{d1_id}/tags", json={"name": "video", "description": "plays"}))
    _ok(client.post(f"/projects/{p1}/coding-scheme/dimensions/{d1_id}/tags", json={"name": "photo"}))
    _ok(
        client.post(
            f"/projects/{p1}/coding-scheme/dimensions",
            json={"name": "Empty one", "multiple": False},
        )
    )
    source_scheme = _ok(client.get(f"/projects/{p1}/coding-scheme"))

    exported = client.get(f"/projects/{p1}/coding-scheme.csv")
    assert exported.status_code == 200

    # Import into empty project p2 -> identical scheme apart from ids
    chk2 = _ok(client.post(f"/projects/{p2}/coding-scheme/import/check", files=_upload_file(exported.content)))
    assert chk2["problems"] == []
    target_scheme = _ok(
        client.post(
            f"/projects/{p2}/coding-scheme/import",
            files=_upload_file(exported.content),
            data={"seen": chk2["seen"]},
        )
    )

    def strip_ids(scheme: dict) -> list[dict]:
        return [
            {
                "name": d["name"],
                "short_name": d["short_name"],
                "description": d["description"],
                "multiple": d["multiple"],
                "column": d["column"],
                "tags": [{"name": t["name"], "description": t["description"]} for t in d["tags"]],
            }
            for d in scheme["dimensions"]
        ]

    assert strip_ids(target_scheme) == strip_ids(source_scheme)

    # Check into its own project p1 -> nothing to do
    chk1 = _ok(client.post(f"/projects/{p1}/coding-scheme/import/check", files=_upload_file(exported.content)))
    assert chk1["problems"] == []
    assert chk1["new_dimensions"] == []
    assert chk1["new_tags"] == []
    assert chk1["filled"] == []
    assert chk1["differences"] == []
    assert chk1["missing"] == []


def test_import_keeps_step_tags_handles_409_blocked_choice_and_distinct_counts(client: TestClient, video_factory) -> None:
    project_id, _rec_id, run_id, (s1, s2, s3) = _seed_project_with_steps(client, video_factory, name="Tagging", steps=3)
    scheme = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "gesture", "description": "initial", "multiple": True, "tags": ["tap", "scroll"]},
        )
    )
    dim = scheme["dimensions"][0]
    tap_id = dim["tags"][0]["id"]
    scroll_id = dim["tags"][1]["id"]
    scheme = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "kept", "multiple": True, "tags": ["a", "b"]},
        )
    )
    kept_dim = scheme["dimensions"][1]
    a_id, b_id = kept_dim["tags"][0]["id"], kept_dim["tags"][1]["id"]

    # s1 carries BOTH tap and scroll (so gesture -> one is blocked by 1 step).
    # s1 also carries BOTH a and b in 'kept' (distinct step count for 'kept' is 1, not 2!).
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tap_id, scroll_id, a_id, b_id]}))
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s2], "add": [tap_id]}))

    csv_data = (
        "dimension,dimension_description,tags_per_step,tag,tag_description\n"
        "gesture,updated desc,one,tap,quick touch\n"
        "gesture,,,pinch,two fingers\n"
    ).encode("utf-8")

    check = _ok(client.post(f"/projects/{project_id}/coding-scheme/import/check", files=_upload_file(csv_data)))
    assert check["problems"] == []
    # Distinct step count for missing dimension 'kept' is 1 (s1 carries both a and b)
    kept_missing = next(m for m in check["missing"] if m["dimension"] == "kept" and m["tag"] is None)
    assert kept_missing["step_count"] == 1
    assert not any(m["dimension"] == "kept" and m["tag"] is not None for m in check["missing"])

    # Blocked one-tag choice is reported and refused with 422 if sent in use_file
    tps_diff = next(d for d in check["differences"] if d["key"] == f"{dim['id']}:tags_per_step")
    assert tps_diff["blocked_by_steps"] == 1
    blocked_resp = client.post(
        f"/projects/{project_id}/coding-scheme/import",
        files=_upload_file(csv_data),
        data={"seen": check["seen"], "use_file": json.dumps([tps_diff["key"]])},
    )
    assert blocked_resp.status_code == 422

    # Unknown difference key is refused with 422
    unknown_resp = client.post(
        f"/projects/{project_id}/coding-scheme/import",
        files=_upload_file(csv_data),
        data={"seen": check["seen"], "use_file": json.dumps(["no-such:description"])},
    )
    assert unknown_resp.status_code == 422

    # Tagging s3 with a single tag meanwhile must NOT trigger 409
    _ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s3], "add": [tap_id]}))
    desc_key = f"{dim['id']}:description"
    imported = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/import",
            files=_upload_file(csv_data),
            data={"seen": check["seen"], "use_file": json.dumps([desc_key])},
        )
    )
    assert imported["dimensions"][0]["description"] == "updated desc"
    assert [t["name"] for t in imported["dimensions"][0]["tags"]] == ["tap", "scroll", "pinch"]
    assert imported["dimensions"][0]["tags"][0]["description"] == "quick touch"
    assert [d["name"] for d in imported["dimensions"]] == ["gesture", "kept"]

    # Tags on steps survive the import untouched
    run_after = _ok(client.get(f"/runs/{run_id}"))
    by_id = {c["id"]: c["tags"] for c in run_after["candidates"]}
    assert by_id[s1] == [tap_id, scroll_id, a_id, b_id]
    assert by_id[s2] == [tap_id]
    assert by_id[s3] == [tap_id]

    # Changing the coding scheme meanwhile triggers 409
    fresh_check = _ok(client.post(f"/projects/{project_id}/coding-scheme/import/check", files=_upload_file(csv_data)))
    _ok(client.patch(f"/projects/{project_id}/coding-scheme/dimensions/{dim['id']}", json={"short_name": "g"}))
    stale_resp = client.post(
        f"/projects/{project_id}/coding-scheme/import",
        files=_upload_file(csv_data),
        data={"seen": fresh_check["seen"], "use_file": "[]"},
    )
    assert stale_resp.status_code == 409
    assert stale_resp.json()["detail"] == "The coding scheme changed meanwhile, so nothing was imported."

    # Unblocked tags_per_step change (several -> one -> several) and name casing update both apply when chosen
    other_id = _ok(client.post("/projects", json={"name": "Switches"}))["id"]
    sw_scheme = _ok(
        client.post(
            f"/projects/{other_id}/coding-scheme/dimensions",
            json={"name": "mood", "multiple": True, "tags": ["calm"]},
        )
    )
    mood_id = sw_scheme["dimensions"][0]["id"]
    calm_id = sw_scheme["dimensions"][0]["tags"][0]["id"]
    to_one = b"dimension,tags_per_step,tag\nMood,one,Calm\n"
    chk_one = _ok(client.post(f"/projects/{other_id}/coding-scheme/import/check", files=_upload_file(to_one)))
    assert all(d["blocked_by_steps"] == 0 for d in chk_one["differences"])
    after_one = _ok(
        client.post(
            f"/projects/{other_id}/coding-scheme/import",
            files=_upload_file(to_one),
            data={"seen": chk_one["seen"], "use_file": json.dumps([f"{mood_id}:name", f"{mood_id}:tags_per_step", f"{calm_id}:name"])},
        )
    )
    assert after_one["dimensions"][0]["name"] == "Mood"
    assert after_one["dimensions"][0]["multiple"] is False
    assert after_one["dimensions"][0]["tags"][0]["name"] == "Calm"

    to_several = b"dimension,tags_per_step,tag\nMood,several,Calm\n"
    chk_sev = _ok(client.post(f"/projects/{other_id}/coding-scheme/import/check", files=_upload_file(to_several)))
    after_sev = _ok(
        client.post(
            f"/projects/{other_id}/coding-scheme/import",
            files=_upload_file(to_several),
            data={"seen": chk_sev["seen"], "use_file": json.dumps([f"{mood_id}:tags_per_step"])},
        )
    )
    assert after_sev["dimensions"][0]["multiple"] is True


def test_import_endpoint_access_and_problem_status_codes(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main.app.state, "auth_mode", "password")
    monkeypatch.setattr(accounts, "PASSWORD_ITERATIONS", 1000)
    monkeypatch.setattr(account_routes, "login_limiter", accounts.LoginLimiter())

    create_account("owner", tags=[], password=PASSWORD)
    viewer_account, _ = create_account("viewer", tags=[], password=PASSWORD)
    create_account("outsider", tags=[], password=PASSWORD)

    _ok(client.post("/auth/login", json={"name": "owner", "password": PASSWORD}))
    project_id = _ok(client.post("/projects", json={"name": "Shared"}))["id"]
    repository.set_project_member(project_id, viewer_account["id"], "viewer")

    good = b"dimension,tag\npost,video\n"
    bad = b"dimension,tag\npost,bad;tag\n"

    # Check always returns 200 even with problems; import returns 422 on problems
    bad_chk = client.post(f"/projects/{project_id}/coding-scheme/import/check", files=_upload_file(bad))
    assert bad_chk.status_code == 200
    assert len(bad_chk.json()["problems"]) == 1
    assert bad_chk.json()["new_dimensions"] == []
    assert bad_chk.json()["ignored_columns"] == []

    bad_imp = client.post(
        f"/projects/{project_id}/coding-scheme/import",
        files=_upload_file(bad),
        data={"seen": bad_chk.json()["seen"]},
    )
    assert bad_imp.status_code == 422

    with TestClient(main.app) as viewer, TestClient(main.app) as outsider:
        _ok(viewer.post("/auth/login", json={"name": "viewer", "password": PASSWORD}))
        _ok(outsider.post("/auth/login", json={"name": "outsider", "password": PASSWORD}))

        # Viewer is refused (403) for both check and import, but can still download template
        assert viewer.post(f"/projects/{project_id}/coding-scheme/import/check", files=_upload_file(good)).status_code == 403
        assert (
            viewer.post(
                f"/projects/{project_id}/coding-scheme/import",
                files=_upload_file(good),
                data={"seen": "abc"},
            ).status_code
            == 403
        )
        assert viewer.get("/coding-scheme/template.csv").status_code == 200

        # Outsider gets 404
        assert outsider.post(f"/projects/{project_id}/coding-scheme/import/check", files=_upload_file(good)).status_code == 404
        assert (
            outsider.post(
                f"/projects/{project_id}/coding-scheme/import",
                files=_upload_file(good),
                data={"seen": "abc"},
            ).status_code
            == 404
        )


def test_import_rollback_on_midway_failure(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    project_id = _ok(client.post("/projects", json={"name": "Atomic"}))["id"]
    before = _ok(
        client.post(
            f"/projects/{project_id}/coding-scheme/dimensions",
            json={"name": "existing", "description": "stay", "tags": ["one"]},
        )
    )

    csv_data = (
        "dimension,dimension_description,tag\n"
        "existing,changed,one\n"
        "existing,,two\n"
        "brand new,desc,alpha\n"
    ).encode("utf-8")
    check = codebook.check_codebook(project_id, csv_data)
    assert check.problems == ()

    # Fail when inserting tags for the second (new) dimension, after updates to 'existing' already ran.
    real_immediate = coding._immediate

    class FailingConn:
        def __init__(self, inner: sqlite3.Connection) -> None:
            self._inner = inner
            self._inserts = 0

        def execute(self, sql: str, *args, **kwargs):
            if "INSERT INTO tag_dimensions" in sql:
                self._inserts += 1
                raise sqlite3.OperationalError("simulated disk full")
            return self._inner.execute(sql, *args, **kwargs)

        def executemany(self, sql: str, *args, **kwargs):
            return self._inner.executemany(sql, *args, **kwargs)

        def rollback(self):
            return self._inner.rollback()

    from contextlib import contextmanager

    @contextmanager
    def failing_immediate():
        with real_immediate() as conn:
            yield FailingConn(conn)

    monkeypatch.setattr(coding, "_immediate", failing_immediate)

    with pytest.raises(sqlite3.OperationalError):
        codebook.import_codebook(
            project_id,
            csv_data,
            seen=check.seen,
            use_file=[f"{before['dimensions'][0]['id']}:description"],
        )

    # Restore and verify the scheme is completely unchanged
    monkeypatch.setattr(coding, "_immediate", real_immediate)
    after = _ok(client.get(f"/projects/{project_id}/coding-scheme"))
    assert after == before
