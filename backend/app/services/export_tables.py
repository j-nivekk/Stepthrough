"""Tabular CSV builders, column meanings and README for Stepthrough exports."""

from __future__ import annotations

import csv
import io
from collections.abc import Collection, Mapping, Sequence
from datetime import datetime, timezone
from typing import Any

from .. import __version__
from ..coding import column_names
from ..models import ExportMode, ExportPart
from . import pathway as pathway_service

STEPS_FORMAT = "stepthrough.steps/1"
EXPORT_PARTS: tuple[ExportPart, ...] = ("codebook", "pathway", "images", "text", "json")
RUN_COLUMNS: tuple[str, ...] = ("recording", "recording_id", "run_id", "run_number", "run_name")
LEFT_OUT_PREFIX = "left out of this export; otherwise: "

_PART_OF_STEPS_FIELD: dict[str, ExportPart] = {
    "image_path": "images",
    "ocr_text": "text",
    "text_state": "text",
    "text_lines": "text",
    "text_page_xml": "text",
}

_PART_LABELS: dict[ExportPart, str] = {
    "codebook": "codebook",
    "pathway": "pathway tables",
    "images": "screenshots",
    "text": "text",
    "json": "json",
}

_COMMON_NOTES: dict[str, str] = {
    "timestamp_ms": "time of the screenshot, in ms from the start of the recording",
    "image_path": "the screenshot, inside this bundle",
    "status, title, notes": "the reviewer's decision and annotations",
    "tags": (
        "the tags given to the step, grouped by dimension name in scheme order (in steps.csv, one tags_… column per "
        "dimension right after notes, with several tags joined by \"; \"); empty means no tag was given (not coded yet, "
        "or none fits)"
    ),
    "coding_scheme": (
        "the run's coding scheme at export time: its dimensions and tags in order, each dimension's optional "
        "short_name (shown before its tags on steps), whether it allows several tags (multiple), and its column "
        "name in steps.csv (tags_…); tags the steps have in other schemes of the project are left out"
    ),
    "coding_scheme_name": "name of the run's coding scheme; null when the project has none",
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

_ENGINE_NOTES: dict[str, dict[str, str]] = {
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

# Shared meanings for the run-identity columns repeated on every per-run table.
RUN_COLUMN_NOTES: dict[str, str] = {
    "recording": "file name of the recording this run belongs to",
    "recording_id": "identifier of the recording",
    "run_id": "identifier of the analysis run (use when combining exports of several runs)",
    "run_number": "number of the run among the runs of its recording",
    "run_name": "name given to the run, or empty when unnamed",
}

# Meanings for steps.csv columns not already covered by _COMMON_NOTES / _ENGINE_NOTES / pathway.FIELD_NOTES.
_STEPS_EXTRA_NOTES: dict[str, str] = {
    "step_id": "identifier of this step in this export (changes when other steps are accepted or rejected)",
    "timestamp_tc": "time of the screenshot as HH:MM:SS.mmm from the start of the recording",
    "status": "the reviewer's decision on this step: accepted, rejected or pending",
    "title": "the title given to the step, or a fallback title such as Step 1 or Opening screen",
    "notes": "free-text notes written by the reviewer for this step",
    "similar_to_source_candidate_id": (
        "in all-steps exports, the source_candidate_id of the earlier step this one revisits; empty otherwise"
    ),
    "source_candidate_id": "stable identifier of this step within this run; stays the same across exports of the run",
    "export_filename": "the file name of this step's screenshot, in images/ when the screenshots are included",
    "screen_id": "identifier of the screen in the pathway (joins to screens.csv together with visit)",
    "visit": "which visit to screen_id this step belongs to, counted from 1 (joins to screens.csv together with screen_id)",
}

# Fallback meanings for engine-specific columns when an older engine (such as scene_v1) does not set them.
_STEPS_ENGINE_FALLBACKS: dict[str, str] = {
    "scene_score": "change score given to the step by the analysis engine",
    "transition_type": "how the step was reached; empty where the analysis engine did not classify transitions",
    "change_started_ms": "when the change into this step started, in ms; empty where the analysis engine did not measure it",
    "settled_ms": "when the screen stopped changing into this step, in ms; empty where the analysis engine did not measure it",
    "time_on_screen_ms": "how long this step's screen stayed on screen, in ms; empty where the analysis engine did not measure it",
    "grouped_states": "number of stable screens merged into this step; empty where the analysis engine did not merge states",
}

# Steps columns whose single-source meaning lives in pathway.FIELD_NOTES.
_STEPS_PATHWAY_REFS: dict[str, str] = {
    "path_step": "steps.path_step",
    "detour": "steps.detour",
}

_CODING_SCHEME_NOTES: dict[str, str] = {
    "dimension": "name of the coding dimension, in scheme order",
    "short_name": "optional shorthand shown before this dimension's tags on steps",
    "dimension_description": "optional description of the coding dimension",
    "tags_per_step": "whether a step may carry one tag (one) or several tags (several) in this dimension",
    "column": "column name for this dimension in steps.csv",
    "tag": "name of the tag, in scheme order; empty when the dimension has no tags",
    "tag_description": "optional description of the tag",
    "exported_steps": "number of steps in this export that carry this tag; empty when the dimension has no tags",
    "steps": "number of steps across the whole project that carry this tag; empty when the dimension has no tags",
}

_SCREENS_NOTES: dict[str, str] = {
    "screen_id": "identifier of the screen in the pathway, in order of first visit",
    "screen_index": "number of the screen in the pathway, starting from 1",
    "title": pathway_service.FIELD_NOTES["screens.title"],
    "kind": pathway_service.FIELD_NOTES["screens.kind"],
    "visit": "which visit to this screen this row represents, counted from 1",
    "arrived_ms": "time of the first step of this visit, in ms from the start of the recording",
    "time_on_screen_ms": pathway_service.FIELD_NOTES["time_on_screen_ms"],
    "step_count": "number of exported steps in this visit",
    "first_step_id": "step_id of the first step of this visit",
    "last_step_id": "step_id of the last step of this visit",
    "reached_from": pathway_service.FIELD_NOTES["screens.reached_from"],
    "main": pathway_service.FIELD_NOTES["screens.main"],
}

_MOVES_NOTES: dict[str, str] = {
    "from_screen": "screen_id the move leaves from",
    "from_title": "title of from_screen",
    "to_screen": "screen_id the move arrives at",
    "to_title": "title of to_screen",
    "kind": pathway_service.FIELD_NOTES["transitions.kind"],
    "from_step_id": "step_id of the last step before this move",
    "step_id": "step_id of the step this move arrives at; empty for a return added by the reviewer",
    "step_index": "step_index of the step this move arrives at; empty for a return added by the reviewer",
    "at_ms": "time of the step this move arrives at, in ms from the start of the recording; empty for a return added by the reviewer",
    "transition_type": "how the arriving step was reached, as classified by the engine; empty for manual steps or reviewer returns",
    "origin": "recorded for a move shown by a step, or researcher for a return added by the reviewer with no arriving step",
}

_PHASES_NOTES: dict[str, str] = {
    "name": "name of the walkthrough phase, as set by the reviewer",
    "first_step_id": "step_id of the first step in this phase stretch",
    "last_step_id": "step_id of the last step in this phase stretch",
    "first_step_index": "step_index of the first step in this phase stretch",
    "last_step_index": "step_index of the last step in this phase stretch",
    "step_count": "number of steps taken in this phase stretch (the opening screen, step 0, is not counted)",
    "screen_count": pathway_service.FIELD_NOTES["phases.screen_count"],
    "main_step_count": "number of steps taken in this phase stretch outside optional detours",
    "main_screen_count": "number of different screens in this phase stretch outside optional detours",
    "start_ms": "time of the first step of this phase stretch, in ms from the start of the recording",
    "end_ms": "time of the step after this phase stretch, or end of the last step's time on screen; empty when unknown",
    "duration_ms": pathway_service.FIELD_NOTES["phases.duration_ms"],
}

_STEP_TAGS_NOTES: dict[str, str] = {
    "step_id": "the step, as step_id in steps.csv of this export",
    "step_index": "the step's number, as step_index in steps.csv",
    "coding_scheme": "name of the run's coding scheme, so that step_tags.csv files of runs with different schemes can be stacked",
    "dimension": "name of the dimension the tag belongs to",
    "column": "the column of this dimension in steps.csv (tags_…)",
    "tag": "name of the tag; a step with several tags has a row for each, in scheme order",
}

_TABLE_NOTES: dict[str, dict[str, str]] = {
    "step_tags.csv": _STEP_TAGS_NOTES,
    "coding_scheme.csv": _CODING_SCHEME_NOTES,
    "screens.csv": _SCREENS_NOTES,
    "moves.csv": _MOVES_NOTES,
    "phases.csv": _PHASES_NOTES,
}


def field_notes(engine: str | None, *, left_out: Collection[ExportPart] = ()) -> dict[str, str]:
    """What the per-step fields mean for this run's engine, so a bundle can be read without the app."""
    notes = {**_COMMON_NOTES, **_ENGINE_NOTES.get(engine or "", {})}
    if not left_out:
        return notes
    omitted = set(left_out)
    return {
        key: (f"{LEFT_OUT_PREFIX}{meaning}" if _PART_OF_STEPS_FIELD.get(key) in omitted else meaning)
        for key, meaning in notes.items()
    }


def resolve_include(include: Sequence[ExportPart] | None) -> tuple[frozenset[ExportPart], list[ExportPart]]:
    """Return ``(included_set, left_out_list)`` in table order. ``None`` means all parts."""
    if include is None:
        return frozenset(EXPORT_PARTS), []
    chosen = frozenset(include)
    left_out = [part for part in EXPORT_PARTS if part not in chosen]
    return chosen, left_out


def _cell(value: Any) -> Any:
    return "" if value is None else value


def _run_values(recording: Mapping[str, Any], run: Mapping[str, Any]) -> list[Any]:
    return [
        recording["filename"],
        recording["id"],
        run["id"],
        _cell(run.get("run_number")),
        run.get("name") or "",
    ]


def steps_table(
    manifest_rows: Sequence[Mapping[str, Any]],
    coding_scheme: Sequence[Mapping[str, Any]],
    tag_columns: Sequence[str],
    recording: Mapping[str, Any],
    run: Mapping[str, Any],
) -> tuple[list[str], list[list[Any]]]:
    """The main per-step table (``steps.csv``): existing columns in their exact order, then pathway & run columns."""
    header = [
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
        "screen_id",
        "visit",
        *RUN_COLUMNS,
    ]
    run_vals = _run_values(recording, run)
    rows: list[list[Any]] = []
    for row in manifest_rows:
        tag_vals = ["; ".join(row["tags"][dim["name"]]) for dim in coding_scheme]
        rows.append(
            [
                _cell(row.get("step_id")),
                _cell(row.get("step_index")),
                _cell(row.get("path_step")),
                "true" if row.get("detour") else "false",
                _cell(row.get("returns_to_step_id")),
                _cell(row.get("timestamp_ms")),
                _cell(row.get("timestamp_tc")),
                _cell(row.get("image_path")),
                _cell(row.get("status")),
                _cell(row.get("origin")),
                _cell(row.get("phase")),
                _cell(row.get("title")),
                _cell(row.get("notes")),
                *tag_vals,
                _cell(row.get("scene_score")),
                _cell(row.get("transition_type")),
                _cell(row.get("change_started_ms")),
                _cell(row.get("settled_ms")),
                _cell(row.get("time_on_screen_ms")),
                _cell(row.get("grouped_states")),
                _cell(row.get("ocr_text")),
                _cell(row.get("text_state")),
                _cell(row.get("revisit_group_id")),
                _cell(row.get("similar_to_step_id")),
                _cell(row.get("similar_to_source_candidate_id")),
                _cell(row.get("source_candidate_id")),
                _cell(row.get("export_filename")),
                _cell(row.get("screen_id")),
                _cell(row.get("visit")),
                *run_vals,
            ]
        )
    return header, rows


def step_tags_table(
    manifest_rows: Sequence[Mapping[str, Any]],
    coding_scheme: Sequence[Mapping[str, Any]],
    tag_columns: Sequence[str],
    scheme_name: str,
    recording: Mapping[str, Any],
    run: Mapping[str, Any],
) -> tuple[list[str], list[list[Any]]]:
    """``step_tags.csv``: one row per step and tag, in step order and then scheme order, with the scheme's name on every
    row, so that the files of runs with different schemes stack into one long table (which steps.csv files cannot)."""
    header = ["step_id", "step_index", "coding_scheme", "dimension", "column", "tag", *RUN_COLUMNS]
    run_vals = _run_values(recording, run)
    rows: list[list[Any]] = []
    for row in manifest_rows:
        for dim, col in zip(coding_scheme, tag_columns):
            for tag in row["tags"][dim["name"]]:
                rows.append(
                    [_cell(row.get("step_id")), _cell(row.get("step_index")), scheme_name, dim["name"], col, tag, *run_vals]
                )
    return header, rows


def coding_scheme_table(
    coding_scheme: Sequence[Mapping[str, Any]],
    *,
    counts_by_tag_id: Mapping[str, int] | None = None,
    count_column: str = "exported_steps",
) -> tuple[list[str], list[list[Any]]]:
    """One row per tag in scheme order; a dimension without tags gets one row with empty tag columns."""
    header = [
        "dimension",
        "short_name",
        "dimension_description",
        "tags_per_step",
        "column",
        "tag",
        "tag_description",
        count_column,
    ]
    cols = column_names(coding_scheme)
    rows: list[list[Any]] = []
    for dim, col in zip(coding_scheme, cols):
        tags_per_step = "several" if bool(dim.get("multiple", True)) else "one"
        dim_prefix = [
            dim["name"],
            dim.get("short_name") or "",
            dim.get("description") or "",
            tags_per_step,
            col,
        ]
        tags = dim.get("tags") or ()
        if not tags:
            rows.append([*dim_prefix, "", "", ""])
            continue
        for tag in tags:
            count = counts_by_tag_id.get(tag["id"], 0) if counts_by_tag_id is not None else tag.get("step_count", 0)
            rows.append([*dim_prefix, tag["name"], tag.get("description") or "", count])
    return header, rows


def screens_table(
    pathway: Mapping[str, Any],
    recording: Mapping[str, Any],
    run: Mapping[str, Any],
) -> tuple[list[str], list[list[Any]]]:
    """One row per visit to a screen in ``pathway``."""
    header = [
        "screen_id",
        "screen_index",
        "title",
        "kind",
        "visit",
        "arrived_ms",
        "time_on_screen_ms",
        "step_count",
        "first_step_id",
        "last_step_id",
        "reached_from",
        "main",
        *RUN_COLUMNS,
    ]
    run_vals = _run_values(recording, run)
    rows: list[list[Any]] = []
    for screen in pathway["screens"]:
        for visit in screen["visits"]:
            step_ids = visit["step_ids"]
            rows.append(
                [
                    screen["id"],
                    screen["index"],
                    screen["title"],
                    screen["kind"],
                    visit["visit"],
                    visit["arrived_ms"],
                    _cell(visit.get("time_on_screen_ms")),
                    len(step_ids),
                    step_ids[0] if step_ids else "",
                    step_ids[-1] if step_ids else "",
                    _cell(screen.get("reached_from")),
                    "true" if screen.get("main") else "false",
                    *run_vals,
                ]
            )
    return header, rows


def moves_table(
    pathway: Mapping[str, Any],
    recording: Mapping[str, Any],
    run: Mapping[str, Any],
) -> tuple[list[str], list[list[Any]]]:
    """One row per move (pass) between screens, in time order; reviewer returns sit right after the step they left."""
    header = [
        "from_screen",
        "from_title",
        "to_screen",
        "to_title",
        "kind",
        "from_step_id",
        "step_id",
        "step_index",
        "at_ms",
        "transition_type",
        "origin",
        *RUN_COLUMNS,
    ]
    run_vals = _run_values(recording, run)
    screen_titles = {screen["id"]: screen["title"] for screen in pathway["screens"]}
    step_pos = {step["step_id"]: index for index, step in enumerate(pathway["steps"])}

    entries: list[tuple[tuple[int, int, int, int], list[Any]]] = []
    for transition in pathway["transitions"]:
        from_screen = transition["from_screen"]
        to_screen = transition["to_screen"]
        from_title = screen_titles.get(from_screen, "")
        to_title = screen_titles.get(to_screen, "")
        kind = transition["kind"]
        for made in transition["passes"]:
            from_step_id = made["from_step_id"]
            origin = made.get("origin") or "recorded"
            at_ms = made.get("at_ms")
            step_index = made.get("step_index")
            sort_key = (
                step_pos.get(from_step_id, -1),
                0 if origin == "researcher" else 1,
                at_ms if at_ms is not None else -1,
                step_index if step_index is not None else -1,
            )
            entries.append(
                (
                    sort_key,
                    [
                        from_screen,
                        from_title,
                        to_screen,
                        to_title,
                        kind,
                        from_step_id,
                        _cell(made.get("step_id")),
                        _cell(step_index),
                        _cell(at_ms),
                        _cell(made.get("transition_type")),
                        origin,
                        *run_vals,
                    ],
                )
            )
    entries.sort(key=lambda item: item[0])
    return header, [row for _key, row in entries]


def phases_table(
    pathway: Mapping[str, Any],
    recording: Mapping[str, Any],
    run: Mapping[str, Any],
) -> tuple[list[str], list[list[Any]]]:
    """One row per named phase stretch in ``pathway`` (scalar fields only), then the run columns."""
    scalar_fields = (
        "name",
        "first_step_id",
        "last_step_id",
        "first_step_index",
        "last_step_index",
        "step_count",
        "screen_count",
        "main_step_count",
        "main_screen_count",
        "start_ms",
        "end_ms",
        "duration_ms",
    )
    header = [*scalar_fields, *RUN_COLUMNS]
    run_vals = _run_values(recording, run)
    rows = [
        [*(_cell(phase.get(field)) for field in scalar_fields), *run_vals]
        for phase in pathway.get("phases", ())
    ]
    return header, rows


def _tag_column_meaning(dimension: Mapping[str, Any]) -> str:
    how = "several tags joined by '; '" if bool(dimension.get("multiple", True)) else "at most one tag"
    base = f'tags in dimension "{dimension["name"]}" ({how}); empty when no tag was given'
    description = (dimension.get("description") or "").strip()
    return f"{base}. {description}" if description else base


def _lookup_note(notes: Mapping[str, str], column: str) -> str | None:
    if column in notes:
        return notes[column]
    for key, meaning in notes.items():
        if ", " in key and column in [part.strip() for part in key.split(",")]:
            return meaning
    return None


def column_meaning(
    filename: str,
    column: str,
    *,
    engine: str | None = None,
    tag_dimensions_by_column: Mapping[str, Mapping[str, Any]] = {},
    left_out: Collection[ExportPart] = (),
) -> str:
    """Single-source meaning of ``column`` in ``filename``; raises ``KeyError`` if undocumented."""
    if column in RUN_COLUMN_NOTES and filename in {"steps.csv", "step_tags.csv", "screens.csv", "moves.csv", "phases.csv"}:
        return RUN_COLUMN_NOTES[column]

    if filename == "steps.csv":
        if column in tag_dimensions_by_column:
            return _tag_column_meaning(tag_dimensions_by_column[column])
        if column in _STEPS_PATHWAY_REFS:
            return pathway_service.FIELD_NOTES[_STEPS_PATHWAY_REFS[column]]
        if column in _STEPS_EXTRA_NOTES:
            return _STEPS_EXTRA_NOTES[column]
        note = _lookup_note(field_notes(engine, left_out=left_out), column)
        if note is not None:
            return note
        if column in _STEPS_ENGINE_FALLBACKS:
            return _STEPS_ENGINE_FALLBACKS[column]
        raise KeyError(f"Missing column meaning for {filename}.{column}")

    table_notes = _TABLE_NOTES.get(filename)
    if table_notes is not None and column in table_notes:
        return table_notes[column]
    raise KeyError(f"Missing column meaning for {filename}.{column}")


def columns_table(
    tables: Sequence[tuple[str, Sequence[str]]],
    *,
    engine: str | None = None,
    tag_dimensions_by_column: Mapping[str, Mapping[str, Any]] = {},
    left_out: Collection[ExportPart] = (),
) -> tuple[list[str], list[list[str]]]:
    """``columns.csv``: ``file, column, meaning`` for every column of every CSV table in this zip, in order."""
    header = ["file", "column", "meaning"]
    rows = [
        [
            filename,
            column,
            column_meaning(
                filename,
                column,
                engine=engine,
                tag_dimensions_by_column=tag_dimensions_by_column,
                left_out=left_out,
            ),
        ]
        for filename, columns in tables
        for column in columns
    ]
    return header, rows


def csv_bytes(header: Sequence[str], rows: Sequence[Sequence[Any]], *, bom: bool = False) -> bytes:
    """Serialize a table as UTF-8 CSV, comma-delimited; prepend a UTF-8 BOM when ``bom`` is true for Excel."""
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(header)
    writer.writerows(rows)
    return buffer.getvalue().encode("utf-8-sig" if bom else "utf-8")


def _one_line(value: str) -> str:
    return " ".join(value.replace("\r", " ").replace("\n", " ").split())


def readme_text(
    *,
    created_at: str,
    project: Mapping[str, Any],
    recording: Mapping[str, Any],
    run: Mapping[str, Any],
    mode: ExportMode,
    step_count: int,
    files: Sequence[tuple[str, str]],
    left_out: Sequence[ExportPart] = (),
    heading: str | None = None,
    coding_scheme: str | None = None,
) -> str:
    """Compact UTF-8 README (at most 25 lines), with no server paths and no account names."""
    try:
        when = datetime.fromisoformat(created_at).astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    except ValueError:
        when = _one_line(created_at)

    run_number = run.get("run_number")
    run_name = _one_line(str(run.get("name") or ""))
    if run_number is not None and run_name:
        run_label = f"#{run_number} ({run_name})"
    elif run_number is not None:
        run_label = f"#{run_number}"
    else:
        run_label = run_name or "unnamed"

    noun = "step" if step_count == 1 else "steps"
    steps_label = f"{step_count} accepted {noun}" if mode == "accepted" else f"{step_count} {noun} (all candidates)"

    lines = [
        heading or f"Stepthrough {__version__} export",
        f"Created: {when}",
        f"Project: {_one_line(str(project.get('name') or ''))}",
        f"Recording: {_one_line(str(recording.get('filename') or ''))}",
        f"Run: {run_label}",
        *([f"Coding scheme: {_one_line(coding_scheme)}"] if coding_scheme else []),
        f"Steps: {steps_label}",
        "",
        "Files:",
        *(f"- {name}: {summary}" for name, summary in files),
        "",
        f"Left out: {', '.join(_PART_LABELS[part] for part in left_out) if left_out else 'none'}",
    ]
    return "\n".join(lines) + "\n"
