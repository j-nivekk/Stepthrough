from __future__ import annotations

import csv
import json
import shutil
from collections import Counter
from datetime import datetime, timezone
from collections.abc import Sequence
from pathlib import Path

from .. import __version__
from ..coding import column_names
from ..models import ExportMode
from ..storage import absolute_data_path, asset_url, relative_data_path, run_exports_dir
from ..utils import utc_now
from .pathway import build_pathway, phase_at
from . import page_xml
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


_COMMON_NOTES = {
    "timestamp_ms": "time of the screenshot, in ms from the start of the recording",
    "image_path": "the screenshot, inside this bundle",
    "status, title, notes": "the reviewer's decision and annotations",
    "tags": (
        "the tags given to the step, grouped by dimension name in scheme order (in steps.csv, one tags_… column per "
        "dimension right after notes, with several tags joined by \"; \"); empty means no tag was given (not coded yet, "
        "or none fits)"
    ),
    "coding_scheme": (
        "the project's coding scheme at export time: its dimensions and tags in order, each dimension's optional "
        "short_name (shown before its tags on steps), whether it allows several tags (multiple), and its column "
        "name in steps.csv (tags_…)"
    ),
    "phase": "the phase of the walkthrough the step is in, as the reviewer named it in the pathway; empty outside every phase",
    "step_index": (
        "the step's number, as in the pathway: 0 for the opening screen, which is where the walkthrough starts and no "
        "step of it, then 1, 2 and so on; without the opening screen, from 1"
    ),
    "path_step, detour": (
        "the step's number along the main way through the pathway, leaving out optional detours (trips off the main "
        "way that come back to it, see pathway.json): 13, or 13a, 13b and so on for the steps of a detour taken after "
        "step 13, where detour is true"
    ),
    "returns_to_step_id": (
        "the reviewer's say that after this step the user went back to an earlier screen: the first step of that "
        "screen; empty without one. When no step shows the return, pathway.json has it as a move that no step arrives "
        "at (origin researcher), and the next step leaves from that screen"
    ),
    "origin": (
        "detected: found by the analysis; manual: added by hand by the reviewer, so it has no change, "
        "timing or label"
    ),
    "ocr_text": (
        "text read from the screenshot (OCR), its lines from top to bottom, in one piece; null when it was not read or "
        "there is none. text_state says which"
    ),
    "text_state": (
        "read; waiting: still to be read when this was exported; failed: could not be read; earlier: read by a version "
        "before 1.5.0, which could give a screen the text of an earlier one that looked much like it; null: not read"
    ),
    "text_lines": (
        "since 1.5.0: the lines of ocr_text with where they are, x, y, width, height in pixels of the screenshot, and "
        "how sure the engine was (score, 0 to 1); null when it was not read"
    ),
    "text_page_xml": (
        "since 1.5.0: the same lines as PAGE XML (2013-07-15), for Transkribus, eScriptorium, OCR-D or Loghi: one file "
        "per screenshot in images/page, named after it, so images can be opened there as it is; null when it was not read"
    ),
    "score_breakdown.changed_regions": (
        "up to 6 changed areas as boxes (x, y, width, height) in pixels of the recording "
        "(recording.width x recording.height)"
    ),
    "revisit_group_id, similar_to_step_id": "steps showing a screen seen earlier share a revisit group",
}

_ENGINE_NOTES = {
    "stable_v3": {
        "step": "a screen that stayed still for at least resolved_settings.min_dwell_ms",
        "scene_score": "share of the screen that changed into this step (share of a 24 x 24 grid of regions); 1 for the opening screen",
        "transition_type": (
            "how the step was reached: opening_screen, navigation, scroll, feed_card_swap, modal (a menu, dialog or "
            "sheet opened over the screen; before engine 1.2.0 only over a dimmed screen), modal_close (it went away "
            "and the screen under it was still there), content_update, small_ui_change or text_entry (a typing burst "
            "grouped into one step); a description, not used to find steps"
        ),
        "score_breakdown.moved_regions": (
            "since engine 1.2.0: areas whose content moved up or down into this step (dy in pixels of the recording, "
            "negative is up), and the share of their content that moved by as much (agreement)"
        ),
        "score_breakdown.overlay_region": "since engine 1.2.0: where something opened over the screen, or went away",
        "score_breakdown.likeness": (
            "since engine 1.2.0: how much of the step before is still there, 0 to 1, with what many screens of the "
            "recording share counting for less"
        ),
        "change_started_ms": "when the screen started changing away from the previous step",
        "settled_ms": "when this step's screen stopped changing",
        "time_on_screen_ms": "how long this step's screen stayed on screen",
        "grouped_states": "number of stable screens merged into this step (typing burst or merged scroll stops)",
        "score_breakdown.changed_regions.score": "share of the box that changed, 0 to 1",
        "revisit_group_id, similar_to_step_id": (
            "a revisit is the same screen state again: no change larger than the smallest change"
        ),
    },
    "hybrid_v2": {
        "step": "the settled screen after a detected change event",
        "scene_score": "the event's strongest weighted change score, 0 to 1",
        "transition_type": "how the step was reached, estimated from the change signals",
        "change_started_ms, settled_ms": "start and end of the change event",
        "time_on_screen_ms": "time from the end of this change to the start of the next",
        "score_breakdown.changed_regions.score": "how strongly the area changed (mean difference), 0 to 1",
        "revisit_group_id, similar_to_step_id": "a revisit is a screenshot with similar image hashes and OCR text",
    },
    "scene_v1": {
        "step": "a scene cut found by PySceneDetect; the screenshot is taken extract_offset_ms after the cut",
        "scene_score": "the detector's cut score",
    },
}


def _field_notes(engine: str | None) -> dict:
    """What the per-step fields mean for this run's engine, so a bundle can be read without the app."""
    return {**_COMMON_NOTES, **_ENGINE_NOTES.get(engine or "", {})}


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
    folder.mkdir(exist_ok=True)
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
) -> tuple[str, str, int]:
    export_rows = build_export_rows(recording["slug"], candidates, mode)
    tag_columns = column_names(coding_scheme)

    exports_root = run_exports_dir(
        project["slug"],
        project["id"],
        recording["slug"],
        recording["id"],
        run["id"],
    )
    bundle_dir = exports_root / bundle_id
    images_dir = bundle_dir / "images"
    images_dir.mkdir(parents=True, exist_ok=True)

    # The same steps as a pathway: the screens they show and the moves between them; it also says which steps are
    # optional detours from the main way through, and where the reviewer said the user went back.
    pathway = build_pathway(export_rows, candidates, phases=phases)
    way = {step["step_id"]: step for step in pathway["steps"]}
    first_step_of = {screen["id"]: screen["image_step_id"] for screen in pathway["screens"]}

    stored = {candidate["id"]: candidate for candidate in candidates}
    created = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    exported_manifest_rows = []
    for row in export_rows:
        source_path = absolute_data_path(row["image_path"])
        target_path = images_dir / row["export_filename"]
        shutil.copy2(source_path, target_path)
        exported = {key: value for key, value in row.items() if key != "image_url"}  # server-only URL
        exported["score_breakdown"] = _regions_in_recording_pixels(row.get("score_breakdown"), run, recording)
        exported_manifest_rows.append({
            **exported,
            "image_path": f"images/{row['export_filename']}",
            "phase": phase_at(phases, row["timestamp_ms"]),
            "path_step": way[row["step_id"]]["path_step"],
            "detour": way[row["step_id"]]["detour"],
            "returns_to_step_id": first_step_of.get(way[row["step_id"]]["returns_to"]),
            "tags": _step_tags(stored[row["source_candidate_id"]], coding_scheme),
            **_timing_columns(row),
            **_text_columns(stored[row["source_candidate_id"]]),
            "text_page_xml": _write_page_xml(stored[row["source_candidate_id"]], row, images_dir, created),
        })

    manifest = {
        "bundle_id": bundle_id,
        "export_mode": mode,
        "created_at": utc_now(),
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
            "text_recognition": _text_recognition(
                [stored[row["source_candidate_id"]] for row in export_rows],
                any(row["text_page_xml"] for row in exported_manifest_rows),
            ),
        },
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
        "field_notes": _field_notes(run.get("analysis_engine")),
        "steps": exported_manifest_rows,
    }

    with (bundle_dir / "steps.json").open("w", encoding="utf-8") as output:
        json.dump(manifest, output, indent=2)

    with (bundle_dir / "steps.csv").open("w", encoding="utf-8", newline="") as output:
        writer = csv.DictWriter(
            output,
            fieldnames=[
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
                *tag_columns,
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
            ],
            extrasaction="ignore",
        )
        writer.writeheader()
        writer.writerows(
            {
                **row,
                "detour": "true" if row["detour"] else "false",
                **{col: "; ".join(row["tags"][dim["name"]]) for dim, col in zip(coding_scheme, tag_columns)},
            }
            for row in exported_manifest_rows
        )

    for step in pathway["steps"]:
        step["image_path"] = f"images/{step.pop('export_filename')}"
    pathway = {"bundle_id": bundle_id, "created_at": manifest["created_at"], "steps_file": "steps.json", **pathway}
    with (bundle_dir / "pathway.json").open("w", encoding="utf-8") as output:
        json.dump(pathway, output, indent=2)

    archive_path = shutil.make_archive(str(bundle_dir), "zip", root_dir=bundle_dir)
    return relative_data_path(bundle_dir), relative_data_path(Path(archive_path)), len(exported_manifest_rows)
