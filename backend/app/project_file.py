"""A whole project as one file: to keep it, take it to another server, or bring it back after it was deleted.

The file is a zip with the videos as they were uploaded, every run's screenshots, and ``project.json``, which says
what the rest is: each recording with its runs, and each run with its settings, its steps (the decisions on them,
titles, notes, screen and pop-up choices, rows) and its phases. The exports of runs, the log of each analysis and
who changed what last stay behind; the working copy of each video is made again after an import. Runs still
analysing are left out (``left_out`` says which).

Importing a file adds its recordings, with their runs and steps, to a project, all with new ids, so the same file
can be brought in twice, or on another server, without clashing.

A project's coding schemes go with it, each with its dimensions and tags, and each run says which one it uses. The
file is of the oldest format that holds them, so that older servers still read it: format 1 for a project without a
scheme (or with one that has no dimensions), format 2 for one scheme and format 3 for several. An import matches
schemes by name, case ignored: the dimensions and tags of a scheme join those of the same names in the project's
scheme of that name, and a scheme the project has no name for is added at the end of its list. The one scheme of a
format 2 file is called what the file says, or Coding scheme in a file from before 1.5.12, as the 1.5.12 upgrade calls a
project's first scheme.

Files from earlier versions keep opening. ``FORMAT_VERSION`` goes up whenever ``project.json`` changes in a way an
older reader would get wrong, and ``UPGRADES`` then gets a step that brings a file of the version before up to the
new one: a file of any earlier version passes through every later step on its way in. Fields a version does not
have yet are left at the database's defaults. A file from a newer version than this server reads is refused with a
word to update the server, rather than half read. ``tests/project_files`` keeps a file from each version, and the
tests check that every one of them still opens.

Every file in the zip is listed in ``project.json`` with its size and SHA-256, so a damaged or incomplete file is
noticed before anything of it is kept.
"""

from __future__ import annotations

import hashlib
import io
import json
import logging
import re
import shutil
import sqlite3
import time
import zipfile
import zlib
from collections import Counter
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import IO, Any
from uuid import uuid4

from . import __version__, coding
from .config import DATA_ROOT
from .database import connect
from .repository import ACTIVE_RUN_STATUSES, list_recordings
from .services.step_text import parse_reading
from .services.video import VideoToolError, probe_video, recording_slug_from_filename
from .storage import absolute_data_path, recording_dir, recording_source_path, relative_data_path, run_frames_dir
from .utils import sanitize_filename, utc_now

FORMAT = "stepthrough-project"
FORMAT_VERSION = 3
MANIFEST = "project.json"
SUFFIX = ".stepthrough.zip"
CHUNK = 1024 * 1024
# Room left on the server's disk after an import, so that analyses still have space to work in.
DISK_MARGIN = 512 * 1024 * 1024

# What is kept of each, as the database has it. A field added later goes here too; a file without it gets the
# database's default.
RECORDING_FIELDS = ("filename", "duration_ms", "width", "height", "fps", "created_at")
RUN_FIELDS = (
    "status", "phase", "analysis_engine", "analysis_preset", "analysis_advanced", "analysis_stable", "analysis_config",
    "detector_mode", "tolerance", "min_scene_gap_ms", "sample_fps", "allow_high_fps_sampling", "extract_offset_ms",
    "progress", "message", "created_at", "started_at", "completed_at", "updated_at", "run_number", "name",
    "modified_at",
)
STEP_FIELDS = (
    "id", "detector_index", "candidate_origin", "timestamp_ms", "timestamp_tc", "scene_score", "status", "title",
    "notes", "image_hash", "perceptual_hash", "histogram_signature", "ocr_text", "revisit_group_id",
    "similar_to_candidate_id", "similarity_distance", "score_breakdown", "screen_link", "screen_kind", "pathway_row",
    "returns_to", "same_screen_as", "same_screen_reason", "created_at", "updated_at", "text_state", "text_reading",
)

def _upgrade_1_to_2(manifest: dict[str, Any]) -> dict[str, Any]:
    """Version 1 had no coding scheme; version 2 adds the scheme and each step's tag ids."""
    upgraded = {**manifest, "coding_scheme": []}
    recordings = manifest.get("recordings")
    if isinstance(recordings, list):
        upgraded["recordings"] = [
            {
                **recording,
                "runs": [
                    {
                        **run,
                        "steps": [
                            ({**step, "tags": []} if isinstance(step, dict) else step)
                            for step in (run.get("steps") or [])
                        ],
                    }
                    if isinstance(run, dict) and isinstance(run.get("steps"), list)
                    else run
                    for run in (recording.get("runs") or [])
                ],
            }
            if isinstance(recording, dict) and isinstance(recording.get("runs"), list)
            else recording
            for recording in recordings
        ]
    return upgraded


# The one scheme of a version 2 file, as version 3 names it on the runs.
_V2_SCHEME_ID = "coding-scheme"


def _upgrade_2_to_3(manifest: dict[str, Any]) -> dict[str, Any]:
    """Version 2 had one coding scheme, the list of its dimensions, which every run used; version 3 has a list of
    schemes with their names, and each run names its own. The scheme of a version 2 file has the name and
    description the file gives it (written from 1.5.12 on, and passed over by earlier servers), else Coding scheme.
    A version 2 file without dimensions has no scheme."""
    dimensions = manifest.get("coding_scheme")
    upgraded = {
        key: value
        for key, value in manifest.items()
        if key not in ("coding_scheme", "coding_scheme_name", "coding_scheme_description")
    }
    scheme_id: str | None = None
    if isinstance(dimensions, list) and not dimensions:
        upgraded["coding_schemes"] = []
    else:
        name = manifest.get("coding_scheme_name")
        scheme_id = _V2_SCHEME_ID
        upgraded["coding_schemes"] = [
            {
                "id": scheme_id,
                "name": coding.DEFAULT_SCHEME_NAME if name is None else name,
                "description": manifest.get("coding_scheme_description"),
                "dimensions": dimensions,  # left as it is for the reading to judge
            }
        ]
    recordings = manifest.get("recordings")
    if isinstance(recordings, list):
        upgraded["recordings"] = [
            {
                **recording,
                "runs": [
                    ({**run, "coding_scheme": scheme_id} if isinstance(run, dict) else run)
                    for run in recording["runs"]
                ],
            }
            if isinstance(recording, dict) and isinstance(recording.get("runs"), list)
            else recording
            for recording in recordings
        ]
    return upgraded


# Steps that bring a project.json of one version up to the next: UPGRADES[1] turns a version 1 file into version 2,
# and so on.
UPGRADES: dict[int, Callable[[dict[str, Any]], dict[str, Any]]] = {1: _upgrade_1_to_2, 2: _upgrade_2_to_3}


class ProjectFileError(Exception):
    """What is wrong with a project file, in words for the person who brought it."""


def file_name(project: dict[str, Any]) -> str:
    return f"{project['slug']}{SUFFIX}"


# ── writing ───────────────────────────────────────────────────────────────────────────────────────────────────


class _Pipe(io.RawIOBase):
    """Where the zip is written: whatever it holds is handed on to the download, a piece at a time."""

    def __init__(self) -> None:
        super().__init__()
        self._buffer = bytearray()

    def writable(self) -> bool:
        return True

    def write(self, data: Any) -> int:
        self._buffer += data
        return len(data)

    def take(self) -> bytes:
        data = bytes(self._buffer)
        self._buffer.clear()
        return data


def _rows(sql: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
    with connect() as conn:
        return [dict(row) for row in conn.execute(sql, params).fetchall()]


def _dimensions_entry(dimensions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """A scheme's dimensions with their tags, as project.json has them."""
    return [
        {
            "id": dim["id"],
            "name": dim["name"],
            **({"short_name": dim["short_name"]} if dim.get("short_name") else {}),
            "description": dim["description"],
            "multiple": bool(dim["multiple"]),
            "tags": [{"id": tag["id"], "name": tag["name"], "description": tag["description"]} for tag in dim["tags"]],
        }
        for dim in dimensions
    ]


def _plan(project: dict[str, Any]) -> tuple[dict[str, Any], list[tuple[str, Path]]]:
    """What project.json says (without the list of files) and which files go in the zip, under which names.

    The file is of the oldest format that holds the project's coding schemes (see the top of this module). Each step
    carries its tags in them, in scheme order: in format 3 also its tags in a scheme its run no longer uses, which
    stay out of sight after an import as they do here."""
    schemes = coding.get_schemes(project["id"])
    several = len(schemes) > 1
    has_scheme = several or (len(schemes) == 1 and bool(schemes[0]["dimensions"]))
    written = schemes if has_scheme else []
    written_ids = {scheme["id"] for scheme in written}
    # Only tags of the schemes read above may appear on steps; a tag added and applied while the file is being
    # planned would otherwise refer to an unknown id and fail import as damaged.
    tag_order = {
        tag_id: index
        for index, tag_id in enumerate(
            tag["id"] for scheme in written for dim in scheme["dimensions"] for tag in dim["tags"]
        )
    }
    manifest: dict[str, Any] = {
        "format": FORMAT,
        # Format 3 only for several schemes, format 1 without one, so that older servers can still read the rest.
        "format_version": 3 if several else 2 if has_scheme else 1,
        "made_with": f"Stepthrough {__version__}",
        "made_at": utc_now(),
        "project": {"name": project["name"], "created_at": project["created_at"]},
        "recordings": [],
        "left_out": [],
    }
    if several:
        manifest["coding_schemes"] = [
            {
                "id": scheme["id"],
                "name": scheme["name"],
                "description": scheme["description"],
                "dimensions": _dimensions_entry(scheme["dimensions"]),
            }
            for scheme in schemes
        ]
    elif has_scheme:
        # Servers before 1.5.12 pass over the name and the description, and read the rest as they always have.
        manifest["coding_scheme_name"] = schemes[0]["name"]
        manifest["coding_scheme_description"] = schemes[0]["description"]
        manifest["coding_scheme"] = _dimensions_entry(schemes[0]["dimensions"])
    files: list[tuple[str, Path]] = []
    run_count = 0
    for number, recording in enumerate(sorted(list_recordings(project["id"]), key=lambda row: row["created_at"]), start=1):
        video = absolute_data_path(recording["source_path"])
        if not video.is_file():
            manifest["left_out"].append(f"{recording['filename']}: its video is missing on the server")
            continue
        video_name = f"videos/{number}/{video.name}"
        files.append((video_name, video))
        runs = []
        for run in _rows("SELECT * FROM detection_runs WHERE recording_id = ? ORDER BY created_at", (recording["id"],)):
            label = f"{recording['filename']}, run {run.get('run_number') or '?'}"
            if run["status"] in ACTIVE_RUN_STATUSES:
                manifest["left_out"].append(f"{label}: it was still analysing")
                continue
            run_count += 1
            tags_by_step: dict[str, list[str]] = {}
            if has_scheme:
                for tag_row in _rows(
                    """
                    SELECT st.step_id, st.tag_id
                    FROM step_tags st
                    JOIN candidate_frames c ON c.id = st.step_id
                    WHERE c.run_id = ?
                    """,
                    (run["id"],),
                ):
                    if tag_row["tag_id"] in tag_order:
                        tags_by_step.setdefault(tag_row["step_id"], []).append(tag_row["tag_id"])
                for tag_ids in tags_by_step.values():
                    tag_ids.sort(key=tag_order.__getitem__)
            steps = []
            for step in _rows("SELECT * FROM candidate_frames WHERE run_id = ? ORDER BY detector_index", (run["id"],)):
                image = absolute_data_path(step["image_path"]) if step.get("image_path") else None
                image_name = None
                if image is not None and image.is_file():
                    image_name = f"frames/{run_count}/{image.name}"
                    files.append((image_name, image))
                if step.get("text_state") == "waiting":  # for where it is taken, this is one whose text is not read
                    step["text_state"] = "read" if step.get("text_reading") else None
                step_entry = {**{field: step.get(field) for field in STEP_FIELDS}, "image": image_name}
                if has_scheme:
                    step_entry["tags"] = tags_by_step.get(step["id"], [])
                steps.append(step_entry)
            phases = _rows("SELECT start_ms, name FROM run_phases WHERE run_id = ? ORDER BY start_ms", (run["id"],))
            run_entry = {field: run.get(field) for field in RUN_FIELDS}
            if several:
                in_file = run.get("coding_scheme_id") in written_ids
                run_entry["coding_scheme"] = run["coding_scheme_id"] if in_file else None
            runs.append(
                {
                    **run_entry,
                    "phases": [[phase["start_ms"], phase["name"]] for phase in phases],
                    "steps": steps,
                }
            )
        manifest["recordings"].append({**{field: recording.get(field) for field in RECORDING_FIELDS}, "video": video_name, "runs": runs})
    return manifest, files


def estimated_size(project: dict[str, Any]) -> int:
    """About how large the project file of ``project`` will be, in bytes: its files as they are, project.json, and
    the zip's own records (the files are stored, not compressed, so this is close)."""
    manifest, files = _plan(project)
    sizes = 0
    for _name, source in files:
        try:
            sizes += source.stat().st_size
        except OSError:
            pass
    # project.json goes in compressed, and without its list of files yet, which adds about 100 bytes a file
    listing = len(zlib.compress(json.dumps(manifest, ensure_ascii=False, indent=1).encode())) + 100 * len(files)
    return sizes + listing + 200 * (len(files) + 1)


def stream(project: dict[str, Any]) -> Iterator[bytes]:
    """The project file, a piece at a time, as it is made: the download starts at once, and nothing is kept on the
    server. The videos and screenshots go in as they are (they are compressed already); project.json, with each
    file's size and checksum, comes last."""
    manifest, files = _plan(project)
    pipe = _Pipe()
    now = time.localtime()[:6]
    listed: dict[str, dict[str, Any]] = {}
    with zipfile.ZipFile(pipe, "w", allowZip64=True) as archive:
        for name, source in files:
            info = zipfile.ZipInfo(name, date_time=now)
            info.compress_type = zipfile.ZIP_STORED
            info.file_size = source.stat().st_size
            digest = hashlib.sha256()
            size = 0
            with source.open("rb") as reader, archive.open(info, "w") as writer:
                while chunk := reader.read(CHUNK):
                    digest.update(chunk)
                    size += len(chunk)
                    writer.write(chunk)
                    if data := pipe.take():
                        yield data
            listed[name] = {"size": size, "sha256": digest.hexdigest()}
            if data := pipe.take():
                yield data
        manifest["files"] = listed
        info = zipfile.ZipInfo(MANIFEST, date_time=now)
        info.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(info, json.dumps(manifest, ensure_ascii=False, indent=1))
    if data := pipe.take():
        yield data


# ── reading ───────────────────────────────────────────────────────────────────────────────────────────────────


DAMAGED = "The project file is damaged or incomplete. Download it again from where it was made."


def read_manifest(archive: zipfile.ZipFile) -> dict[str, Any]:
    """project.json, brought up to this version; refused when it is not a project file, or one from a newer version."""
    try:
        raw = archive.read(MANIFEST)
    except KeyError:
        names = set(archive.namelist())
        if {"steps.json", "manifest.json"} & names or (
            "columns.csv" in names and bool({"steps.csv", "screens.csv"} & names)
        ):
            raise ProjectFileError(
                "This is the export of one run (its steps and screenshots, to work with elsewhere), not a project file. "
                "A project file is made with download, on the list of projects."
            ) from None
        raise ProjectFileError("This zip file is not a Stepthrough project file.") from None
    except (zipfile.BadZipFile, OSError):
        raise ProjectFileError(DAMAGED) from None
    try:
        manifest = json.loads(raw)
    except ValueError:
        raise ProjectFileError(DAMAGED) from None
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT:
        raise ProjectFileError("This zip file is not a Stepthrough project file.")
    version = manifest.get("format_version")
    if not isinstance(version, int) or version < 1:
        raise ProjectFileError(DAMAGED)
    if version > FORMAT_VERSION:
        made_with = manifest.get("made_with") or "a newer Stepthrough"
        raise ProjectFileError(
            f"This project file was made with {made_with}, which is newer than this server (Stepthrough {__version__}). "
            "Update the server first, or import it on one that is up to date."
        )
    while version < FORMAT_VERSION:
        manifest = UPGRADES[version](manifest)
        version += 1
        manifest["format_version"] = version
    return manifest


def project_name(source: IO[bytes]) -> str:
    """The name of the project in a file, for a new project made from it; refused as an import would be."""
    try:
        with zipfile.ZipFile(source) as archive:
            manifest = read_manifest(archive)
    except (zipfile.BadZipFile, OSError):
        raise ProjectFileError("This is not a Stepthrough project file: it should be a .zip file, made with download.") from None
    finally:
        source.seek(0)
    project = manifest.get("project") if isinstance(manifest.get("project"), dict) else {}
    name = " ".join(str(project.get("name") or "").split())[:120]
    return name or "imported project"


def _listed(manifest: dict[str, Any], archive: zipfile.ZipFile, name: Any) -> tuple[zipfile.ZipInfo, dict[str, Any]]:
    files = manifest.get("files")
    if not isinstance(name, str) or not isinstance(files, dict) or not isinstance(files.get(name), dict):
        raise ProjectFileError(DAMAGED)
    try:
        return archive.getinfo(name), files[name]
    except KeyError:
        raise ProjectFileError(DAMAGED) from None


def _unpack(archive: zipfile.ZipFile, info: zipfile.ZipInfo, listed: dict[str, Any], destination: Path) -> None:
    """One file out of the zip, checked against its size and checksum on the way."""
    size = listed.get("size")
    digest = hashlib.sha256()
    written = 0
    destination.parent.mkdir(parents=True, exist_ok=True)
    try:
        with archive.open(info) as reader, destination.open("wb") as writer:
            while chunk := reader.read(CHUNK):
                written += len(chunk)
                if not isinstance(size, int) or written > size:
                    raise ProjectFileError(DAMAGED)
                digest.update(chunk)
                writer.write(chunk)
    except (zipfile.BadZipFile, EOFError, zipfile.LargeZipFile):
        raise ProjectFileError(DAMAGED) from None
    if written != size or digest.hexdigest() != listed.get("sha256"):
        raise ProjectFileError(DAMAGED)


_SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")


def _frame_name(name: str, taken: set[str]) -> str:
    base = _SAFE_NAME.sub("-", Path(name).name).strip(".-") or "step.png"
    candidate, number = base, 1
    while candidate in taken:
        number += 1
        candidate = f"{Path(base).stem}-{number}{Path(base).suffix}"
    taken.add(candidate)
    return candidate


def _insert(conn: sqlite3.Connection, table: str, row: dict[str, Any], columns: set[str]) -> None:
    keys = [key for key in row if key in columns]
    conn.execute(
        f"INSERT INTO {table} ({', '.join(keys)}) VALUES ({', '.join('?' for _ in keys)})",
        [row[key] for key in keys],
    )


def _table_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}


def needed_room(archive: zipfile.ZipFile) -> int:
    """How much the files of a project file take once unpacked."""
    return sum(info.file_size for info in archive.infolist() if info.filename != MANIFEST)


def _parse_coding_schemes(manifest: dict[str, Any]) -> tuple[list[dict[str, Any]], set[str]]:
    """Validate and clean the coding schemes of an upgraded project.json, returning ``(schemes, tag_ids)``."""
    raw_schemes = manifest.get("coding_schemes")
    if not isinstance(raw_schemes, list) or len(raw_schemes) > coding.MAX_SCHEMES_PER_PROJECT:
        raise ProjectFileError(DAMAGED)
    schemes: list[dict[str, Any]] = []
    seen_scheme_ids: set[str] = set()
    seen_scheme_names: set[str] = set()
    seen_dim_ids: set[str] = set()
    seen_tag_ids: set[str] = set()
    for raw in raw_schemes:
        if not isinstance(raw, dict):
            raise ProjectFileError(DAMAGED)
        scheme_id = raw.get("id")
        raw_name = raw.get("name")
        raw_desc = raw.get("description")
        if (
            not isinstance(scheme_id, str)
            or not scheme_id
            or scheme_id in seen_scheme_ids
            or not isinstance(raw_name, str)
            or (raw_desc is not None and not isinstance(raw_desc, str))
        ):
            raise ProjectFileError(DAMAGED)
        try:
            name = coding.clean_scheme_name(raw_name)
            description = coding.clean_description(raw_desc)
        except coding.CodingError:
            raise ProjectFileError(DAMAGED) from None
        if name.casefold() in seen_scheme_names:
            raise ProjectFileError(DAMAGED)
        seen_scheme_ids.add(scheme_id)
        seen_scheme_names.add(name.casefold())
        schemes.append(
            {
                "id": scheme_id,
                "name": name,
                "description": description,
                "dimensions": _parse_dimensions(raw.get("dimensions"), seen_dim_ids, seen_tag_ids),
            }
        )
    return schemes, seen_tag_ids


def _parse_dimensions(raw_scheme: Any, seen_dim_ids: set[str], seen_tag_ids: set[str]) -> list[dict[str, Any]]:
    """Validate and clean the dimensions of one coding scheme; ids are unique in the whole file."""
    if not isinstance(raw_scheme, list) or len(raw_scheme) > coding.MAX_DIMENSIONS_PER_SCHEME:
        raise ProjectFileError(DAMAGED)

    dimensions: list[dict[str, Any]] = []
    seen_dim_names: set[str] = set()

    for raw_dim in raw_scheme:
        if not isinstance(raw_dim, dict):
            raise ProjectFileError(DAMAGED)
        dim_id = raw_dim.get("id")
        raw_name = raw_dim.get("name")
        raw_short = raw_dim.get("short_name")
        raw_desc = raw_dim.get("description")
        multiple = raw_dim.get("multiple")
        raw_tags = raw_dim.get("tags")
        if (
            not isinstance(dim_id, str)
            or not dim_id
            or dim_id in seen_dim_ids
            or not isinstance(raw_name, str)
            or (raw_short is not None and not isinstance(raw_short, str))
            or (raw_desc is not None and not isinstance(raw_desc, str))
            or not isinstance(multiple, bool)
            or not isinstance(raw_tags, list)
            or len(raw_tags) > coding.MAX_TAGS_PER_DIMENSION
        ):
            raise ProjectFileError(DAMAGED)
        try:
            dim_name = coding.clean_dimension_name(raw_name)
            dim_short = coding.clean_short_name(raw_short)
            dim_desc = coding.clean_description(raw_desc)
        except coding.CodingError:
            raise ProjectFileError(DAMAGED) from None
        dim_key = dim_name.casefold()
        if dim_key in seen_dim_names:
            raise ProjectFileError(DAMAGED)
        seen_dim_ids.add(dim_id)
        seen_dim_names.add(dim_key)

        tags: list[dict[str, Any]] = []
        seen_tag_names: set[str] = set()
        for raw_tag in raw_tags:
            if not isinstance(raw_tag, dict):
                raise ProjectFileError(DAMAGED)
            tag_id = raw_tag.get("id")
            raw_tag_name = raw_tag.get("name")
            raw_tag_desc = raw_tag.get("description")
            if (
                not isinstance(tag_id, str)
                or not tag_id
                or tag_id in seen_tag_ids
                or not isinstance(raw_tag_name, str)
                or (raw_tag_desc is not None and not isinstance(raw_tag_desc, str))
            ):
                raise ProjectFileError(DAMAGED)
            try:
                tag_name = coding.clean_tag_name(raw_tag_name)
                tag_desc = coding.clean_description(raw_tag_desc)
            except coding.CodingError:
                raise ProjectFileError(DAMAGED) from None
            tag_key = tag_name.casefold()
            if tag_key in seen_tag_names:
                raise ProjectFileError(DAMAGED)
            seen_tag_ids.add(tag_id)
            seen_tag_names.add(tag_key)
            tags.append({"id": tag_id, "name": tag_name, "description": tag_desc})

        dimensions.append(
            {
                "id": dim_id,
                "name": dim_name,
                "short_name": dim_short,
                "description": dim_desc,
                "multiple": multiple,
                "tags": tags,
            }
        )
    return dimensions


def _validate_runs(recordings: list[Any], valid_tag_ids: set[str], scheme_ids: set[str]) -> None:
    """Every run names one of the file's coding schemes, or none, and every step carries a list of unique tag ids
    that exist in them."""
    for recording in recordings:
        if not isinstance(recording, dict):
            raise ProjectFileError(DAMAGED)
        runs = recording.get("runs")
        if runs is None:
            continue
        if not isinstance(runs, list):
            raise ProjectFileError(DAMAGED)
        for run in runs:
            if not isinstance(run, dict):
                raise ProjectFileError(DAMAGED)
            scheme_id = run.get("coding_scheme")
            if scheme_id is not None and (not isinstance(scheme_id, str) or scheme_id not in scheme_ids):
                raise ProjectFileError(DAMAGED)
            steps = run.get("steps")
            if steps is None:
                continue
            if not isinstance(steps, list):
                raise ProjectFileError(DAMAGED)
            for step in steps:
                if not isinstance(step, dict):
                    raise ProjectFileError(DAMAGED)
                step_tags = step.get("tags")
                if not isinstance(step_tags, list):
                    raise ProjectFileError(DAMAGED)
                seen: set[str] = set()
                for tag_id in step_tags:
                    if not isinstance(tag_id, str) or tag_id not in valid_tag_ids or tag_id in seen:
                        raise ProjectFileError(DAMAGED)
                    seen.add(tag_id)


def _merge_coding_scheme(
    conn: sqlite3.Connection,
    project_id: str,
    scheme: dict[str, Any],
    now: str,
) -> tuple[str, dict[str, str], dict[str, str]]:
    """Match an imported coding scheme into the scheme of ``project_id`` of the same name (added when it has none),
    and its dimensions and tags into those of the same names there, case ignored, adding new ones after them.

    Returns ``(scheme_id, file_tag_to_target_tag, target_tag_to_target_dim)``. Existing names and descriptions stay.
    """
    try:
        scheme_id = coding.scheme_named(conn, project_id, scheme["name"], scheme["description"], now)
    except coding.CodingError:
        raise ProjectFileError(
            f"Importing this project file would exceed the limit of {coding.MAX_SCHEMES_PER_PROJECT} coding schemes "
            "in a project."
        ) from None
    dimensions = scheme["dimensions"]
    existing_dims = conn.execute(
        "SELECT id, name, multiple FROM tag_dimensions WHERE scheme_id = ? ORDER BY position ASC, created_at ASC, id ASC",
        (scheme_id,),
    ).fetchall()
    dims_by_name = {row["name"].casefold(): dict(row) for row in existing_dims}
    next_dim_pos = len(existing_dims)

    tags_by_dim: dict[str, dict[str, dict[str, Any]]] = {}
    next_tag_pos: dict[str, int] = {}
    for row in existing_dims:
        dim_tags = conn.execute(
            "SELECT id, name FROM tags WHERE dimension_id = ? ORDER BY position ASC, created_at ASC, id ASC",
            (row["id"],),
        ).fetchall()
        tags_by_dim[row["id"]] = {tag["name"].casefold(): dict(tag) for tag in dim_tags}
        next_tag_pos[row["id"]] = len(dim_tags)

    file_tag_to_target: dict[str, str] = {}
    target_tag_to_dim: dict[str, str] = {}

    for dim in dimensions:
        dim_key = dim["name"].casefold()
        if dim_key in dims_by_name:
            target_dim_id = dims_by_name[dim_key]["id"]
        else:
            if next_dim_pos >= coding.MAX_DIMENSIONS_PER_SCHEME:
                raise ProjectFileError(
                    f"Importing this project file would exceed the limit of {coding.MAX_DIMENSIONS_PER_SCHEME} "
                    f"dimensions in the coding scheme “{scheme['name']}”."
                )
            target_dim_id = uuid4().hex
            conn.execute(
                """
                INSERT INTO tag_dimensions (
                    id, project_id, scheme_id, name, short_name, description, multiple, position, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    target_dim_id,
                    project_id,
                    scheme_id,
                    dim["name"],
                    dim["short_name"],
                    dim["description"],
                    int(bool(dim["multiple"])),
                    next_dim_pos,
                    now,
                ),
            )
            dims_by_name[dim_key] = {"id": target_dim_id, "name": dim["name"], "multiple": int(bool(dim["multiple"]))}
            tags_by_dim[target_dim_id] = {}
            next_tag_pos[target_dim_id] = 0
            next_dim_pos += 1

        for tag in dim["tags"]:
            tag_key = tag["name"].casefold()
            if tag_key in tags_by_dim[target_dim_id]:
                target_tag_id = tags_by_dim[target_dim_id][tag_key]["id"]
            else:
                if next_tag_pos[target_dim_id] >= coding.MAX_TAGS_PER_DIMENSION:
                    raise ProjectFileError(
                        f"Importing this project file would exceed the limit of {coding.MAX_TAGS_PER_DIMENSION} tags in “{dim['name']}”."
                    )
                target_tag_id = uuid4().hex
                conn.execute(
                    """
                    INSERT INTO tags (id, dimension_id, name, description, position, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        target_tag_id,
                        target_dim_id,
                        tag["name"],
                        tag["description"],
                        next_tag_pos[target_dim_id],
                        now,
                    ),
                )
                tags_by_dim[target_dim_id][tag_key] = {"id": target_tag_id, "name": tag["name"]}
                next_tag_pos[target_dim_id] += 1
            file_tag_to_target[tag["id"]] = target_tag_id
            target_tag_to_dim[target_tag_id] = target_dim_id

    return scheme_id, file_tag_to_target, target_tag_to_dim


def import_into(
    source: IO[bytes],
    project: dict[str, Any],
    *,
    max_video_bytes: int | None = None,
    max_total_bytes: int | None = None,
    room_bytes: int | None = None,
    too_full: Callable[[int], str] | None = None,
) -> list[str]:
    """Bring the recordings of a project file, with their runs, steps, tags and phases, into ``project``. Each of the
    file's coding schemes joins the project's scheme of the same name, or is added, and each run brought in uses
    the scheme it has in the file (the project's first when it has none there). Returns the new recordings' ids.
    ``max_video_bytes`` is the largest video this account may upload, ``max_total_bytes``
    the largest project file the server takes in, and ``room_bytes`` how much the account may still keep
    (``too_full`` says so, given what the file needs). Nothing stays behind when it fails."""
    try:
        archive = zipfile.ZipFile(source)
    except (zipfile.BadZipFile, OSError):
        raise ProjectFileError("This is not a Stepthrough project file: it should be a .zip file, made with download.") from None
    made: list[Path] = []
    try:
        with archive:
            manifest = read_manifest(archive)
            recordings = manifest.get("recordings")
            if not isinstance(recordings, list):
                raise ProjectFileError(DAMAGED)
            if not recordings:
                raise ProjectFileError("This project file has no videos in it, so there is nothing to bring in.")

            # Everything that can be known before unpacking is checked first.
            schemes, valid_tag_ids = _parse_coding_schemes(manifest)
            _validate_runs(recordings, valid_tag_ids, {scheme["id"] for scheme in schemes})

            needed = needed_room(archive)
            for recording in recordings:
                if not isinstance(recording, dict):
                    raise ProjectFileError(DAMAGED)
                info, _ = _listed(manifest, archive, recording.get("video"))
                if max_video_bytes is not None and info.file_size > max_video_bytes:
                    raise ProjectFileError(
                        f"The video {recording.get('filename') or info.filename} is larger than the "
                        f"{max_video_bytes // (1024 * 1024)} MB upload limit of this account."
                    )
            if max_total_bytes is not None and needed > max_total_bytes:
                raise ProjectFileError(
                    f"This project file is larger than the {max_total_bytes // (1024 * 1024)} MB this server takes in at once."
                )
            if room_bytes is not None and needed > room_bytes:
                raise ProjectFileError(too_full(needed) if too_full else "There is not enough room left for this project file.")
            if needed > shutil.disk_usage(DATA_ROOT).free - DISK_MARGIN:
                raise ProjectFileError("There is not enough room left on the server for this project file.")

            rows: list[tuple[str, dict[str, Any]]] = []
            step_tags: list[tuple[str, list[str]]] = []
            recording_ids: list[str] = []
            now = utc_now()
            for recording in recordings:
                rows_of_recording, tags_of_recording = _unpack_recording(archive, manifest, recording, project, made, now)
                recording_ids.append(rows_of_recording[0][1]["id"])
                rows.extend(rows_of_recording)
                step_tags.extend(tags_of_recording)

            with connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                columns = {table: _table_columns(conn, table) for table in {table for table, _ in rows}}
                try:
                    scheme_to_target: dict[str, str] = {}
                    file_tag_to_target: dict[str, str] = {}
                    target_tag_to_dim: dict[str, str] = {}
                    for scheme in schemes:
                        target_scheme_id, tags_to_target, tags_to_dim = _merge_coding_scheme(
                            conn, project["id"], scheme, now
                        )
                        scheme_to_target[scheme["id"]] = target_scheme_id
                        file_tag_to_target.update(tags_to_target)
                        target_tag_to_dim.update(tags_to_dim)
                    first_scheme_id = coding.first_scheme_id(conn, project["id"])
                    for table, row in rows:
                        if table == "detection_runs":
                            file_scheme_id = row.pop(_FILE_SCHEME)
                            row["coding_scheme_id"] = scheme_to_target.get(file_scheme_id, first_scheme_id)
                        _insert(conn, table, row, columns[table])
                    dims_to_widen: set[str] = set()
                    tag_rows: list[tuple[str, str, None, str]] = []
                    for new_step_id, file_tag_ids in step_tags:
                        if not file_tag_ids:
                            continue
                        target_tag_ids = [file_tag_to_target[tag_id] for tag_id in file_tag_ids]
                        for dim_id, count in Counter(target_tag_to_dim[tag_id] for tag_id in target_tag_ids).items():
                            if count > 1:
                                dims_to_widen.add(dim_id)
                        tag_rows.extend((new_step_id, tag_id, None, now) for tag_id in target_tag_ids)
                    if tag_rows:
                        conn.executemany(
                            "INSERT INTO step_tags (step_id, tag_id, tagged_by, tagged_at) VALUES (?, ?, ?, ?)",
                            tag_rows,
                        )
                    if dims_to_widen:
                        conn.executemany(
                            "UPDATE tag_dimensions SET multiple = 1 WHERE id = ? AND multiple = 0",
                            [(dim_id,) for dim_id in dims_to_widen],
                        )
                except ProjectFileError:
                    conn.rollback()
                    raise
                except sqlite3.Error:
                    conn.rollback()
                    raise ProjectFileError(DAMAGED) from None
            return recording_ids
    except BaseException:
        for path in made:
            shutil.rmtree(path, ignore_errors=True)
        raise


# Where a run's row keeps its scheme id in the file until the scheme it joins is known.
_FILE_SCHEME = "file_coding_scheme"


def _unpack_recording(
    archive: zipfile.ZipFile,
    manifest: dict[str, Any],
    recording: dict[str, Any],
    project: dict[str, Any],
    made: list[Path],
    now: str,
) -> tuple[list[tuple[str, dict[str, Any]]], list[tuple[str, list[str]]]]:
    """Unpack one recording's video and screenshots into place, and return the rows to store for it (its own first)
    alongside each new step's file tag ids."""
    info, listed = _listed(manifest, archive, recording.get("video"))
    recording_id = uuid4().hex
    filename = sanitize_filename(str(recording.get("filename") or Path(info.filename).name))
    slug = recording_slug_from_filename(filename)
    made.append(recording_dir(project["slug"], project["id"], slug, recording_id))
    video = recording_source_path(project["slug"], project["id"], slug, recording_id, filename)
    _unpack(archive, info, listed, video)
    try:
        metadata = probe_video(video)
    except VideoToolError as error:
        # the reason names the folder on the server, so it is for the log only
        logging.getLogger("stepthrough").warning("A video in a project file cannot be read: %s", error)
        raise ProjectFileError(f"The video {filename} in the project file cannot be read.") from None
    rows: list[tuple[str, dict[str, Any]]] = [
        (
            "recordings",
            {
                "id": recording_id,
                "project_id": project["id"],
                "filename": filename,
                "slug": slug,
                "source_path": relative_data_path(video),
                "duration_ms": metadata.duration_ms,
                "width": metadata.width,
                "height": metadata.height,
                "fps": metadata.fps,
                "created_at": now,
            },
        )
    ]
    step_tags: list[tuple[str, list[str]]] = []
    runs = recording.get("runs") or []
    if not isinstance(runs, list):
        raise ProjectFileError(DAMAGED)
    numbers = [run.get("run_number") for run in runs if isinstance(run, dict) and isinstance(run.get("run_number"), int)]
    next_number = max(numbers, default=0) + 1
    for run in runs:
        if not isinstance(run, dict) or not isinstance(run.get("steps", []), list):
            raise ProjectFileError(DAMAGED)
        run_id = uuid4().hex
        row = {field: run.get(field) for field in RUN_FIELDS if field in run}
        if not isinstance(row.get("run_number"), int):
            row["run_number"], next_number = next_number, next_number + 1
        if row.get("status") in ACTIVE_RUN_STATUSES:
            # not written by Stepthrough, which leaves running analyses out, but it cannot go on here
            row.update(status="cancelled", phase="cancelled", message="Ended before the project file was made")
        steps = run.get("steps") or []
        row.update(id=run_id, recording_id=recording_id, candidate_count=len(steps))
        row[_FILE_SCHEME] = run.get("coding_scheme")
        rows.append(("detection_runs", row))

        frames = run_frames_dir(project["slug"], project["id"], slug, recording_id, run_id)
        if not all(isinstance(step, dict) for step in steps):
            raise ProjectFileError(DAMAGED)
        new_ids = [uuid4().hex for _ in steps]
        # the file's ids only say which step another one points at (its screen, one it goes back to or looks like)
        ids = {step["id"]: new_id for step, new_id in zip(steps, new_ids) if isinstance(step.get("id"), str)}
        taken: set[str] = set()
        for step, new_id in zip(steps, new_ids):
            image_path = ""
            if step.get("image") is not None:
                image_info, image_listed = _listed(manifest, archive, step["image"])
                image = frames / _frame_name(image_info.filename, taken)
                _unpack(archive, image_info, image_listed, image)
                image_path = relative_data_path(image)
            screen_link = step.get("screen_link")
            read = step.get("text_state") == "read" and parse_reading(step.get("text_reading")) is not None
            rows.append(
                (
                    "candidate_frames",
                    {
                        **{field: step.get(field) for field in STEP_FIELDS if field in step},
                        "text_state": "read" if read else "failed" if step.get("text_state") == "failed" else None,
                        "text_reading": step["text_reading"] if read else None,
                        "id": new_id,
                        "run_id": run_id,
                        "recording_id": recording_id,
                        "image_path": image_path,
                        "similar_to_candidate_id": ids.get(step.get("similar_to_candidate_id")),
                        "screen_link": screen_link if screen_link in (None, "new") else ids.get(screen_link),
                        "returns_to": ids.get(step.get("returns_to")),
                        "same_screen_as": ids.get(step.get("same_screen_as")),
                    },
                )
            )
            step_tags.append((new_id, list(step.get("tags") or ())))
        for phase in run.get("phases") or []:
            if not (isinstance(phase, list) and len(phase) == 2 and isinstance(phase[0], int) and isinstance(phase[1], str)):
                raise ProjectFileError(DAMAGED)
            rows.append(("run_phases", {"run_id": run_id, "start_ms": phase[0], "name": phase[1]}))
    return rows, step_tags
