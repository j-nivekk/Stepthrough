from __future__ import annotations

import io
import json
import shutil
import zipfile
from collections import Counter
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path

from .. import __version__
from ..coding import column_names
from ..models import ExportMode, ExportPart
from ..storage import absolute_data_path, asset_url, relative_data_path, run_exports_dir
from ..utils import utc_now
from . import page_xml
from .export_tables import (
    EXPORT_PARTS,
    STEPS_FORMAT,
    coding_scheme_table,
    columns_table,
    csv_bytes,
    field_notes as _field_notes,
    moves_table,
    phases_table,
    readme_text,
    resolve_include,
    screens_table,
    step_tags_table,
    steps_table,
)
from .pathway import build_pathway, phase_at
from .step_text import parse_reading, text_state
from .video import export_filename


def _normalized_score_breakdown(candidate: dict) -> dict | None:
    value = candidate.get("score_breakdown")
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return None
    return value


def _json_value(value: object) -> dict | None:
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError:
            return None
        return parsed if isinstance(parsed, dict) else None
    return value if isinstance(value, dict) else None


def _run_settings(run: dict) -> dict:
    """The settings the run was started with, as stored (engine-specific parts only when present)."""
    settings: dict = {"analysis_engine": run.get("analysis_engine")}
    if run.get("analysis_engine") == "hybrid_v2":
        settings["analysis_preset"] = run.get("analysis_preset")
        settings["advanced"] = _json_value(run.get("analysis_advanced"))
        settings["min_scene_gap_ms"] = run.get("min_scene_gap_ms")
    elif run.get("analysis_engine") == "stable_v3":
        settings["stable"] = _json_value(run.get("analysis_stable"))
    else:
        for key in ("detector_mode", "tolerance", "min_scene_gap_ms", "sample_fps", "allow_high_fps_sampling",
                    "extract_offset_ms"):
            settings[key] = run.get(key)
    return settings


def _regions_in_recording_pixels(breakdown: dict | None, run: dict, recording: dict) -> dict | None:
    """Hybrid v2 measures changed regions on a frame scaled to at most 960 px on its long edge; exports give
    every engine's regions in pixels of the recording. (stable_v3 already stores them that way.)"""
    if not breakdown or run.get("analysis_engine") != "hybrid_v2" or not breakdown.get("changed_regions"):
        return breakdown
    long_edge = max(int(recording.get("width") or 0), int(recording.get("height") or 0))
    max_edge = int((_json_value(run.get("analysis_config")) or {}).get("max_frame_edge") or 960)
    if long_edge <= max_edge:
        return breakdown
    scale = long_edge / max_edge
    regions = [
        {**region, **{key: round(float(region[key]) * scale) for key in ("x", "y", "width", "height")}}
        for region in breakdown["changed_regions"]
    ]
    return {**breakdown, "changed_regions": regions}


def _text_columns(candidate: dict) -> dict:
    """Whether the text of a step was read, and where its lines are on the screenshot."""
    reading = parse_reading(candidate.get("text_reading"))
    names = ("text", "x", "y", "width", "height", "score")
    return {
        "text_state": text_state(candidate),
        "text_lines": [dict(zip(names, line)) for line in reading["lines"]] if reading else None,
    }


def _write_page_xml(candidate: dict, row: dict, images_dir: Path, created: str) -> str | None:
    """The PAGE XML of a step's screenshot, beside it; its path inside the bundle, or None when its text was not read."""
    reading = parse_reading(candidate.get("text_reading"))
    if reading is None:
        return None
    name = page_xml.file_name(row["export_filename"])
    folder = images_dir / page_xml.FOLDER
    folder.mkdir(parents=True, exist_ok=True)
    (folder / name).write_bytes(
        page_xml.page_xml(
            reading,
            row["export_filename"],
            creator=f"Stepthrough {__version__}, text recognition {reading['engine']} (PP-OCRv6, ONNX Runtime)",
            created=created,
            comments=f"{row['title']}, at {row['timestamp_tc']} of the recording. Lines are given as boxes, without baselines.",
        )
    )
    return f"images/{page_xml.FOLDER}/{name}"


def _text_recognition(steps: list[dict], with_page_xml: bool) -> dict | None:
    """What read the text of the exported steps, and how far it got; None when no text was asked for."""
    counts = Counter(text_state(step) for step in steps)
    if not any(counts):
        return None
    readings = [parse_reading(step.get("text_reading")) for step in steps]
    return {
        "engines": sorted({reading["engine"] for reading in readings if reading}),
        "steps_read": counts["read"],
        "steps_waiting": counts["waiting"],
        "steps_failed": counts["failed"],
        "steps_read_by_an_earlier_version": counts["earlier"],
        "steps_not_read": counts[None],
        "page_xml": f"images/{page_xml.FOLDER}" if with_page_xml else None,
    }


def _timing_columns(row: dict) -> dict:
    """Flat timing columns for spreadsheets: when the change began and settled, and how long it stayed."""
    breakdown = row.get("score_breakdown") or {}
    return {
        "transition_type": breakdown.get("transition_type"),
        "change_started_ms": breakdown.get("event_start_ms"),
        "settled_ms": breakdown.get("event_end_ms"),
        "time_on_screen_ms": breakdown.get("dwell_after_ms"),
        "grouped_states": breakdown.get("grouped_states"),
    }


def _origin(candidate: dict) -> str:
    """Whether the analysis found the step or the reviewer added it by hand."""
    return "manual" if candidate.get("candidate_origin") == "manual" else "detected"


def _first_number(steps: list[dict], candidates: list[dict]) -> int:
    """The number of the first of ``steps``: 0 when it shows the screen the recording starts on, else 1.

    A step is a change of the screen. Nothing led to the opening screen, so it is where the steps start and not one of
    them; the first step is the change that leaves it. Without the opening screen (turned off, or rejected), the first
    step was reached by a change like any other, so the numbers of the others are the same either way. A step added by
    hand before the detected opening screen shows it too.
    """
    opening = next(
        (
            candidate
            for candidate in candidates
            if (_normalized_score_breakdown(candidate) or {}).get("transition_type") == "opening_screen"
        ),
        None,
    )
    return 0 if steps and opening and steps[0]["timestamp_ms"] <= opening["timestamp_ms"] else 1


def build_accepted_steps(recording_slug: str, candidates: list[dict]) -> list[dict]:
    accepted = [candidate for candidate in candidates if candidate["status"] == "accepted"]
    accepted_steps: list[dict] = []
    candidate_to_step: dict[str, str] = {}
    group_to_step: dict[str, str] = {}

    for step_index, candidate in enumerate(accepted, start=_first_number(accepted, candidates)):
        step_id = f"step-{step_index:03d}"
        revisit_group_id = candidate.get("revisit_group_id")
        similar_to_step_id = None
        similar_candidate_id = candidate.get("similar_to_candidate_id")
        if similar_candidate_id and similar_candidate_id in candidate_to_step:
            similar_to_step_id = candidate_to_step[similar_candidate_id]
        elif revisit_group_id and revisit_group_id in group_to_step:
            similar_to_step_id = group_to_step[revisit_group_id]

        title = (candidate.get("title") or "").strip() or (f"Step {step_index}" if step_index else "Opening screen")
        step = {
            "step_id": step_id,
            "step_index": step_index,
            "timestamp_ms": candidate["timestamp_ms"],
            "timestamp_tc": candidate["timestamp_tc"],
            "image_path": candidate["image_path"],
            "image_url": asset_url(candidate["image_path"]),
            "status": candidate["status"],
            "origin": _origin(candidate),
            "title": title,
            "notes": candidate.get("notes"),
            "scene_score": candidate["scene_score"],
            "score_breakdown": _normalized_score_breakdown(candidate),
            "ocr_text": candidate.get("ocr_text"),
            "revisit_group_id": revisit_group_id,
            "similar_to_step_id": similar_to_step_id,
            "source_candidate_id": candidate["id"],
            "export_filename": export_filename(recording_slug, step_index, candidate["timestamp_ms"]),
        }
        accepted_steps.append(step)
        candidate_to_step[candidate["id"]] = step_id
        if revisit_group_id:
            group_to_step[revisit_group_id] = step_id

    return accepted_steps


def build_all_candidate_rows(recording_slug: str, candidates: list[dict]) -> list[dict]:
    ordered_candidates = sorted(candidates, key=lambda candidate: (candidate["detector_index"], candidate["timestamp_ms"]))
    export_rows: list[dict] = []

    for row_index, candidate in enumerate(ordered_candidates, start=_first_number(ordered_candidates, candidates)):
        export_rows.append(
            {
                "step_id": f"candidate-{row_index:03d}",
                "step_index": row_index,
                "timestamp_ms": candidate["timestamp_ms"],
                "timestamp_tc": candidate["timestamp_tc"],
                "image_path": candidate["image_path"],
                "image_url": asset_url(candidate["image_path"]),
                "status": candidate["status"],
                "origin": _origin(candidate),
                "title": (candidate.get("title") or "").strip() or (f"Candidate {row_index}" if row_index else "Opening screen"),
                "notes": candidate.get("notes"),
                "scene_score": candidate["scene_score"],
                "score_breakdown": _normalized_score_breakdown(candidate),
                "ocr_text": candidate.get("ocr_text"),
                "revisit_group_id": candidate.get("revisit_group_id"),
                "similar_to_step_id": None,
                "similar_to_source_candidate_id": candidate.get("similar_to_candidate_id"),
                "source_candidate_id": candidate["id"],
                "export_filename": export_filename(recording_slug, row_index, candidate["timestamp_ms"]),
            }
        )

    return export_rows


def build_export_rows(recording_slug: str, candidates: list[dict], mode: ExportMode) -> list[dict]:
    if mode == "all":
        export_rows = build_all_candidate_rows(recording_slug, candidates)
        if not export_rows:
            raise ValueError("No screenshot candidates are available to export.")
        return export_rows

    accepted_steps = build_accepted_steps(recording_slug, candidates)
    if not accepted_steps:
        raise ValueError("Mark at least one screenshot as accepted before exporting.")
    return accepted_steps


def _step_tags(candidate: dict, coding_scheme: Sequence[dict]) -> dict[str, list[str]]:
    """The tags given to one step, keyed by dimension name with both dimensions and tags in scheme order."""
    applied = set(candidate.get("tags") or ())
    return {
        dim["name"]: [tag["name"] for tag in dim.get("tags", ()) if tag["id"] in applied]
        for dim in coding_scheme
    }


def _exported_step_tag_counts(export_rows: Sequence[dict], stored: dict[str, dict]) -> Counter[str]:
    counts: Counter[str] = Counter()
    for row in export_rows:
        candidate = stored[row["source_candidate_id"]]
        for tag_id in set(candidate.get("tags") or ()):
            counts[tag_id] += 1
    return counts


def create_export_bundle(
    *,
    bundle_id: str,
    project: dict,
    recording: dict,
    run: dict,
    candidates: list[dict],
    mode: ExportMode = "accepted",
    phases: Sequence[tuple[int, str]] = (),
    coding_scheme: Sequence[dict] = (),
    coding_scheme_name: str | None = None,
    include: Sequence[ExportPart] | None = None,
) -> tuple[str, str, int]:
    """Write a run's export into its folder and zip it; returns the folder, the zip and the number of steps.

    ``coding_scheme`` is the dimensions (with their tags) of the run's own scheme and ``coding_scheme_name`` its name:
    tags the steps have in other schemes of the project are left out."""
    export_rows = build_export_rows(recording["slug"], candidates, mode)
    tag_columns = column_names(coding_scheme)
    included, left_out = resolve_include(include)
    include_codebook = "codebook" in included
    include_pathway = "pathway" in included
    include_images = "images" in included
    include_text = "text" in included
    include_json = "json" in included

    exports_root = run_exports_dir(
        project["slug"],
        project["id"],
        recording["slug"],
        recording["id"],
        run["id"],
    )
    bundle_dir = exports_root / bundle_id
    bundle_dir.mkdir(parents=True, exist_ok=True)
    images_dir = bundle_dir / "images"
    if include_images:
        images_dir.mkdir(parents=True, exist_ok=True)

    # Built once and reused for steps.csv, pathway tables and pathway.json.
    pathway = build_pathway(export_rows, candidates, phases=phases)
    way = {step["step_id"]: step for step in pathway["steps"]}
    first_step_of = {screen["id"]: screen["image_step_id"] for screen in pathway["screens"]}

    stored = {candidate["id"]: candidate for candidate in candidates}
    created_at = utc_now()
    created_xml = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    exported_manifest_rows = []
    for row in export_rows:
        if include_images:
            source_path = absolute_data_path(row["image_path"])
            target_path = images_dir / row["export_filename"]
            shutil.copy2(source_path, target_path)
        exported = {key: value for key, value in row.items() if key != "image_url"}  # server-only URL
        exported["score_breakdown"] = _regions_in_recording_pixels(row.get("score_breakdown"), run, recording)
        if not include_text:
            exported["ocr_text"] = None
        candidate = stored[row["source_candidate_id"]]
        text_cols = _text_columns(candidate) if include_text else {"text_state": None, "text_lines": None}
        page_xml_path = _write_page_xml(candidate, row, images_dir, created_xml) if include_text else None
        exported_manifest_rows.append({
            **exported,
            "image_path": f"images/{row['export_filename']}" if include_images else None,
            "phase": phase_at(phases, row["timestamp_ms"]),
            "path_step": way[row["step_id"]]["path_step"],
            "detour": way[row["step_id"]]["detour"],
            "returns_to_step_id": first_step_of.get(way[row["step_id"]]["returns_to"]),
            "tags": _step_tags(candidate, coding_scheme),
            **_timing_columns(row),
            **text_cols,
            "text_page_xml": page_xml_path,
            "screen_id": way[row["step_id"]]["screen_id"],
            "visit": way[row["step_id"]]["visit"],
        })

    has_page_xml = any(row["text_page_xml"] for row in exported_manifest_rows)

    csv_headers: list[tuple[str, list[str]]] = []
    readme_files: list[tuple[str, str]] = []

    steps_header, steps_rows = steps_table(exported_manifest_rows, coding_scheme, tag_columns, recording, run)
    (bundle_dir / "steps.csv").write_bytes(csv_bytes(steps_header, steps_rows))
    csv_headers.append(("steps.csv", steps_header))
    readme_files.append(("steps.csv", "one row per step, ready for spreadsheets and scripts"))

    if coding_scheme:
        step_tags_header, step_tags_rows = step_tags_table(
            exported_manifest_rows, coding_scheme, tag_columns, coding_scheme_name or "", recording, run
        )
        (bundle_dir / "step_tags.csv").write_bytes(csv_bytes(step_tags_header, step_tags_rows))
        csv_headers.append(("step_tags.csv", step_tags_header))
        readme_files.append(("step_tags.csv", "one row per step and tag, to stack with other runs"))

    if include_codebook and coding_scheme:
        scheme_header, scheme_rows = coding_scheme_table(
            coding_scheme,
            counts_by_tag_id=_exported_step_tag_counts(export_rows, stored),
            count_column="exported_steps",
        )
        (bundle_dir / "coding_scheme.csv").write_bytes(csv_bytes(scheme_header, scheme_rows))
        csv_headers.append(("coding_scheme.csv", scheme_header))
        readme_files.append(("coding_scheme.csv", "dimensions, tags, descriptions and step counts"))

    if include_pathway:
        screens_header, screens_rows = screens_table(pathway, recording, run)
        (bundle_dir / "screens.csv").write_bytes(csv_bytes(screens_header, screens_rows))
        csv_headers.append(("screens.csv", screens_header))
        readme_files.append(("screens.csv", "one row per visit to a screen in the pathway"))

        moves_header, moves_rows = moves_table(pathway, recording, run)
        (bundle_dir / "moves.csv").write_bytes(csv_bytes(moves_header, moves_rows))
        csv_headers.append(("moves.csv", moves_header))
        readme_files.append(("moves.csv", "every move between screens, in time order"))

        phases_header, phases_rows = phases_table(pathway, recording, run)
        (bundle_dir / "phases.csv").write_bytes(csv_bytes(phases_header, phases_rows))
        csv_headers.append(("phases.csv", phases_header))
        readme_files.append(("phases.csv", "named phases of the walkthrough"))

    columns_header, columns_rows = columns_table(
        csv_headers,
        engine=run.get("analysis_engine"),
        tag_dimensions_by_column=dict(zip(tag_columns, coding_scheme)),
        left_out=left_out,
    )
    (bundle_dir / "columns.csv").write_bytes(csv_bytes(columns_header, columns_rows))
    readme_files.insert(1, ("columns.csv", "meaning of every column in the CSV files"))

    if include_images:
        readme_files.append(("images/", "one PNG screenshot per step"))
    if include_text and has_page_xml:
        readme_files.append((f"images/{page_xml.FOLDER}/", "PAGE XML text recognition per screenshot"))

    if include_json:
        manifest = {
            "format": STEPS_FORMAT,
            "made_with": f"Stepthrough {__version__}",
            "left_out": left_out,
            "bundle_id": bundle_id,
            "export_mode": mode,
            "created_at": created_at,
            "project": {
                "id": project["id"],
                "name": project["name"],
                "slug": project["slug"],
            },
            "recording": {
                "id": recording["id"],
                "filename": recording["filename"],
                "slug": recording["slug"],
                "duration_ms": recording["duration_ms"],
                "width": recording.get("width"),
                "height": recording.get("height"),
                "fps": recording.get("fps"),
            },
            "run": {
                "id": run["id"],
                "number": run.get("run_number"),
                "name": run.get("name"),
                "analysis_engine": run.get("analysis_engine"),
                "engine_version": (_json_value(run.get("analysis_config")) or {}).get("engine_version"),
                "settings": _run_settings(run),
                "resolved_settings": _json_value(run.get("analysis_config")),
                "text_recognition": (
                    _text_recognition(
                        [stored[row["source_candidate_id"]] for row in export_rows],
                        has_page_xml,
                    )
                    if include_text
                    else None
                ),
            },
            "coding_scheme_name": coding_scheme_name,
            "coding_scheme": [
                {
                    "name": dim["name"],
                    "short_name": dim.get("short_name"),
                    "description": dim.get("description"),
                    "multiple": bool(dim.get("multiple", True)),
                    "column": col,
                    "tags": [
                        {"name": tag["name"], "description": tag.get("description")}
                        for tag in dim.get("tags", ())
                    ],
                }
                for dim, col in zip(coding_scheme, tag_columns)
            ],
            "field_notes": _field_notes(run.get("analysis_engine"), left_out=left_out),
            "steps": exported_manifest_rows,
        }
        with (bundle_dir / "steps.json").open("w", encoding="utf-8") as output:
            json.dump(manifest, output, indent=2)
        readme_files.append(("steps.json", "all steps, settings, coding scheme and field notes"))

        for step in pathway["steps"]:
            filename = step.pop("export_filename")
            step["image_path"] = f"images/{filename}" if include_images else None
        pathway_doc = {"bundle_id": bundle_id, "created_at": created_at, "steps_file": "steps.json", **pathway}
        with (bundle_dir / "pathway.json").open("w", encoding="utf-8") as output:
            json.dump(pathway_doc, output, indent=2)
        readme_files.append(("pathway.json", "screens, visits, moves and phases as JSON"))

    (bundle_dir / "README.txt").write_text(
        readme_text(
            created_at=created_at,
            project=project,
            recording=recording,
            run=run,
            mode=mode,
            step_count=len(exported_manifest_rows),
            files=readme_files,
            left_out=left_out,
            coding_scheme=coding_scheme_name,
        ),
        encoding="utf-8",
    )

    archive_path = shutil.make_archive(str(bundle_dir), "zip", root_dir=bundle_dir)
    return relative_data_path(bundle_dir), relative_data_path(Path(archive_path)), len(exported_manifest_rows)


def create_pathway_tables_zip(
    *,
    project: dict,
    recording: dict,
    run: dict,
    candidates: list[dict],
    mode: ExportMode = "accepted",
    phases: Sequence[tuple[int, str]] = (),
) -> bytes:
    """In-memory zip of ``screens.csv``, ``moves.csv``, ``phases.csv``, ``columns.csv`` and ``README.txt``."""
    export_rows = build_export_rows(recording["slug"], candidates, mode)
    pathway = build_pathway(export_rows, candidates, phases=phases)
    created_at = utc_now()

    screens_header, screens_rows = screens_table(pathway, recording, run)
    moves_header, moves_rows = moves_table(pathway, recording, run)
    phases_header, phases_rows = phases_table(pathway, recording, run)
    columns_header, columns_rows = columns_table(
        [
            ("screens.csv", screens_header),
            ("moves.csv", moves_header),
            ("phases.csv", phases_header),
        ],
        engine=run.get("analysis_engine"),
    )
    readme = readme_text(
        created_at=created_at,
        project=project,
        recording=recording,
        run=run,
        mode=mode,
        step_count=len(export_rows),
        files=[
            ("screens.csv", "one row per visit to a screen in the pathway"),
            ("moves.csv", "every move between screens, in time order"),
            ("phases.csv", "named phases of the walkthrough"),
            ("columns.csv", "meaning of every column in the CSV files"),
        ],
        left_out=[part for part in EXPORT_PARTS if part != "pathway"],
        heading=f"Stepthrough {__version__} pathway tables",
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("screens.csv", csv_bytes(screens_header, screens_rows))
        archive.writestr("moves.csv", csv_bytes(moves_header, moves_rows))
        archive.writestr("phases.csv", csv_bytes(phases_header, phases_rows))
        archive.writestr("columns.csv", csv_bytes(columns_header, columns_rows))
        archive.writestr("README.txt", readme.encode("utf-8"))
    return buf.getvalue()
