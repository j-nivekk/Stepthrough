"""Reading, checking and importing CSV codebooks for a coding scheme of a project.

A codebook is a CSV file with one row per tag (or one row for a dimension with no tags), in the shape
exported by ``GET /projects/{id}/coding-scheme.csv`` or the starter template. Importing is strictly
additive and updating: it never deletes dimensions or tags, never takes tags off steps, and always
runs inside one ``BEGIN IMMEDIATE`` transaction after the user has reviewed the check.
"""

from __future__ import annotations

import codecs
import csv
import hashlib
import io
import json
import re
import sqlite3
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal
from uuid import uuid4

from . import coding
from .database import connect
from .services.export_tables import csv_bytes
from .utils import utc_now

MAX_CODEBOOK_BYTES = 5 * 1024 * 1024
TOO_LARGE = f"This file is larger than the {MAX_CODEBOOK_BYTES // (1024 * 1024)} MB limit for a codebook."
MAX_CODEBOOK_ROWS = 20_000
# A file that is wrong all the way down would otherwise send tens of thousands of lines to the browser.
MAX_PROBLEMS_SHOWN = 200

_WORKBOOK_SIGNATURES = (b"PK\x03\x04", b"\xd0\xcf\x11\xe0")
_SPREADSHEET_ERRORS = frozenset({"#NAME?", "#REF!", "#VALUE!", "#N/A", "#DIV/0!", "#NULL!", "#NUM!"})
_DELIMITERS = (",", ";", "\t")
_REQUIRED_HEADERS = ("dimension", "tag")
_USED_HEADERS = frozenset(
    {"dimension", "short_name", "dimension_description", "tags_per_step", "tag", "tag_description"}
)
_SILENTLY_IGNORED_HEADERS = frozenset({"column", "steps", "exported_steps"})
_HEADER_SEP_RE = re.compile(r"[\s-]+")

DifferenceField = Literal["name", "short_name", "description", "tags_per_step"]
FilledFieldName = Literal["short_name", "description"]


@dataclass(frozen=True)
class Problem:
    """One problem found while reading or checking a codebook; ``row`` is the 1-based spreadsheet row."""

    row: int | None
    message: str


@dataclass(frozen=True)
class CodebookTag:
    name: str
    description: str | None = None


@dataclass(frozen=True)
class CodebookDimension:
    name: str
    short_name: str | None = None
    description: str | None = None
    multiple: bool | None = None
    tags: tuple[CodebookTag, ...] = ()


@dataclass(frozen=True)
class Codebook:
    dimensions: tuple[CodebookDimension, ...] = ()
    problems: tuple[Problem, ...] = ()
    guessed_encoding: bool = False
    ignored_columns: tuple[str, ...] = ()


@dataclass(frozen=True)
class NewDimension:
    name: str
    tags_per_step: Literal["several", "one"]
    tags: tuple[str, ...] = ()


@dataclass(frozen=True)
class NewTags:
    dimension: str
    tags: tuple[str, ...] = ()


@dataclass(frozen=True)
class FilledField:
    dimension: str
    tag: str | None
    field: FilledFieldName
    value: str


@dataclass(frozen=True)
class Difference:
    key: str
    dimension: str
    tag: str | None
    field: DifferenceField
    current: str
    from_file: str
    blocked_by_steps: int = 0


@dataclass(frozen=True)
class MissingItem:
    dimension: str
    tag: str | None
    step_count: int
    maybe_renamed: bool


@dataclass(frozen=True)
class Check:
    dimension_count: int
    tag_count: int
    problems: tuple[Problem, ...] = ()
    guessed_encoding: bool = False
    ignored_columns: tuple[str, ...] = ()
    seen: str = ""
    new_dimensions: tuple[NewDimension, ...] = ()
    new_tags: tuple[NewTags, ...] = ()
    filled: tuple[FilledField, ...] = ()
    differences: tuple[Difference, ...] = ()
    missing: tuple[MissingItem, ...] = ()


@dataclass
class _DimensionBuilder:
    name: str
    short_name: str | None = None
    short_name_row: int | None = None
    description: str | None = None
    description_row: int | None = None
    multiple: bool | None = None
    multiple_row: int | None = None
    tags: list[CodebookTag] = field(default_factory=list)
    tag_rows: dict[str, int] = field(default_factory=dict)


def _collapse(raw: str | None) -> str | None:
    if raw is None:
        return None
    text = " ".join(raw.split())
    return text or None


def _normalise_header(raw: str) -> str:
    return _HEADER_SEP_RE.sub("_", raw.strip().lower())


_WESTERN_LETTERS = frozenset("áàâäãåæçéèêëíìîïñóòôöõøœúùûüßÿ")


def _reads_well(text: str) -> int:
    """How much the accents and quotation marks of ``text`` look as if they were read right.

    Read in the wrong encoding, an accented letter becomes a capital, a symbol or a dash in the middle of a word.
    """
    score = 0
    for match in re.finditer(r"[^\x00-\x7f]", text):
        char = match.group()
        before = text[match.start() - 1 : match.start()]
        in_word = before.isalpha() and text[match.end() : match.end() + 1].isalpha()
        if char in _WESTERN_LETTERS or (char == "’" and in_word):
            score += 1
        elif char.lower() in _WESTERN_LETTERS or char in "’‘“”–—…€":
            score += -1 if in_word and not before.isupper() else 1
        else:
            score -= 1
    return score


def _decode_bytes(data: bytes) -> tuple[str, bool]:
    """Decode uploaded bytes as UTF-16 (with BOM) or UTF-8 (with or without BOM), or else guess.

    Excel saves its plain "CSV" in the old encoding of the computer: cp1252 on Windows, Mac Roman on a Mac. The bytes
    do not say which, and a name read wrongly would look like a new tag.
    """
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        try:
            return data.decode("utf-16"), False
        except UnicodeDecodeError:
            return data.decode("utf-16", errors="replace"), True
    try:
        return data.decode("utf-8-sig"), False
    except UnicodeDecodeError:
        windows, mac = data.decode("cp1252", errors="replace"), data.decode("mac_roman")
        return (mac if _reads_well(mac) > _reads_well(windows) else windows), True


def _strip_sep_line(text: str) -> tuple[str, str | None]:
    """Strip an Excel ``sep=;`` header directive if present, returning ``(remaining_text, delimiter)``."""
    match = re.match(r"^([^\r\n]*)(?:\r\n|\n|\r)?", text)
    if not match:
        return text, None
    first_line = match.group(1)
    unquoted = first_line[1:-1] if len(first_line) >= 2 and first_line[0] == '"' and first_line[-1] == '"' else first_line
    if len(unquoted) == 5 and unquoted[:4].lower() == "sep=":
        sep = unquoted[4]
        if sep not in {'"', "\r", "\n"}:
            return text[match.end() :], sep
    return text, None


def _choose_delimiter(text: str) -> str:
    """Pick whichever of comma, semicolon or tab gives a header with both ``dimension`` and ``tag``."""
    best_delim = ","
    best_score = (-1, -1)
    for delim in _DELIMITERS:
        try:
            row = next(csv.reader(io.StringIO(text, newline=""), delimiter=delim, strict=True), None)
        except csv.Error:
            continue
        if row is None:
            continue
        names = {_normalise_header(cell) for cell in row}
        has_required = sum(1 for req in _REQUIRED_HEADERS if req in names)
        if has_required == len(_REQUIRED_HEADERS):
            return delim
        score = (has_required, len(row))
        if score > best_score:
            best_score = score
            best_delim = delim
    return best_delim


def _csv_problem(exc: csv.Error) -> str:
    """What is wrong with a row the CSV reader cannot read, in plain words."""
    if "field larger" in str(exc):
        return "A cell in this row is too long. Is a quotation mark not closed?"
    return "A quotation mark in this row is not closed, or stands in the middle of a cell."


def _split_whole_row(row: list[str], delimiter: str, width: int) -> list[str]:
    """The cells of a row that a spreadsheet kept in one cell.

    Where a comma is the decimal sign, Excel may open a CSV with everything in its first column, and puts each row with
    a quotation mark in quotation marks as a whole when it saves it.
    """
    if len(row) != 1 or width < 2 or delimiter not in row[0]:
        return row
    try:
        cells = next(csv.reader([row[0]], delimiter=delimiter, strict=True), row)
    except csv.Error:
        return row
    return cells if len(cells) == width else row


def _is_spreadsheet_error(raw: str) -> bool:
    return raw.strip().upper() in _SPREADSHEET_ERRORS


def _parse_tags_per_step(raw: str) -> bool | None:
    value = " ".join(raw.split()).lower()
    if not value:
        return None
    if value == "several":
        return True
    if value == "one":
        return False
    raise ValueError(value)


def read_codebook(data: bytes) -> Codebook:
    """Parse CSV bytes into a ``Codebook``, collecting every problem found instead of stopping at the first."""
    if len(data) > MAX_CODEBOOK_BYTES:
        return Codebook(problems=(Problem(None, TOO_LARGE),))

    if data.startswith(_WORKBOOK_SIGNATURES):
        return Codebook(
            problems=(Problem(None, "This is a workbook, not a CSV file. Save or export it as CSV first."),)
        )

    if not data:
        return Codebook(problems=(Problem(None, "This file is empty."),))

    text, guessed_encoding = _decode_bytes(data)

    if "\x00" in text:
        return Codebook(
            problems=(Problem(None, "This file contains null characters and does not look like a CSV file."),),
            guessed_encoding=guessed_encoding,
        )

    if not text.strip():
        return Codebook(problems=(Problem(None, "This file is empty."),), guessed_encoding=guessed_encoding)

    text, explicit_sep = _strip_sep_line(text)
    if not text.strip():
        return Codebook(problems=(Problem(None, "This file is empty."),), guessed_encoding=guessed_encoding)

    delimiter = explicit_sep if explicit_sep is not None else _choose_delimiter(text)
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)

    try:
        header_row = next(reader)
    except StopIteration:
        return Codebook(problems=(Problem(None, "This file is empty."),), guessed_encoding=guessed_encoding)
    except csv.Error as exc:
        return Codebook(problems=(Problem(1, _csv_problem(exc)),), guessed_encoding=guessed_encoding)

    problems: list[Problem] = []
    col_index: dict[str, int] = {}
    ignored_columns: list[str] = []
    seen_ignored: set[str] = set()
    header_width = 0

    for idx, raw_name in enumerate(header_row):
        trimmed = raw_name.strip()
        if trimmed:
            header_width = idx + 1
        norm = _normalise_header(raw_name)
        if not norm:
            continue
        if norm in _USED_HEADERS:
            if norm in col_index:
                problems.append(Problem(1, f"The column “{norm}” appears more than once."))
            else:
                col_index[norm] = idx
        elif norm in _SILENTLY_IGNORED_HEADERS:
            continue
        else:
            if trimmed not in seen_ignored:
                seen_ignored.add(trimmed)
                ignored_columns.append(trimmed)

    missing_required = [name for name in _REQUIRED_HEADERS if name not in col_index]
    if missing_required:
        if len(missing_required) == 2:
            which = "the “dimension” and “tag” columns"
        else:
            which = f"the “{missing_required[0]}” column"
        problems.append(
            Problem(1, f"Missing {which}. Download the template to see the right columns.")
        )
        return Codebook(
            problems=tuple(problems),
            guessed_encoding=guessed_encoding,
            ignored_columns=tuple(ignored_columns),
        )

    def cell_at(row: list[str], name: str) -> str:
        idx = col_index.get(name)
        if idx is None or idx >= len(row):
            return ""
        return row[idx]

    builders: dict[str, _DimensionBuilder] = {}
    current_dim_key: str | None = None
    # Whether the dimension above could not be read: the rows that belong to it are not wrong themselves.
    below_unread_dim = False
    record_num = 1
    data_rows = 0
    had_non_empty_row = False
    stopped_early = False

    while True:
        record_num += 1
        try:
            row = next(reader)
        except StopIteration:
            break
        except csv.Error as exc:
            problems.append(Problem(record_num, _csv_problem(exc)))
            stopped_early = True
            break

        row = _split_whole_row(row, delimiter, len(header_row))
        data_rows += 1
        if data_rows > MAX_CODEBOOK_ROWS:
            problems.append(Problem(None, f"This file has more than {MAX_CODEBOOK_ROWS:,} rows."))
            stopped_early = True
            break

        if all(not cell.strip() for cell in row):
            continue
        had_non_empty_row = True

        if len(row) > header_width and any(cell.strip() for cell in row[header_width:]):
            problems.append(Problem(record_num, "This row has extra cells beyond the header columns."))

        raw_dim = cell_at(row, "dimension")
        raw_short = cell_at(row, "short_name")
        raw_dim_desc = cell_at(row, "dimension_description")
        raw_tps = cell_at(row, "tags_per_step")
        raw_tag = cell_at(row, "tag")
        raw_tag_desc = cell_at(row, "tag_description")

        # Resolve the dimension for this row.
        dim_builder: _DimensionBuilder | None = None
        if raw_dim.strip():
            if _is_spreadsheet_error(raw_dim):
                problems.append(
                    Problem(
                        record_num,
                        f"“{raw_dim.strip()}” is a spreadsheet error: a spreadsheet read the name as a formula.",
                    )
                )
                current_dim_key = None
                below_unread_dim = True
            else:
                try:
                    dim_name = coding.clean_dimension_name(raw_dim)
                except coding.CodingError as exc:
                    problems.append(Problem(record_num, exc.detail))
                    current_dim_key = None
                    below_unread_dim = True
                else:
                    dim_key = dim_name.casefold()
                    dim_builder = builders.get(dim_key)
                    if dim_builder is None:
                        dim_builder = _DimensionBuilder(name=dim_name)
                        builders[dim_key] = dim_builder
                    current_dim_key = dim_key
                    below_unread_dim = False
        elif current_dim_key is not None:
            dim_builder = builders[current_dim_key]
        elif not below_unread_dim:
            problems.append(Problem(record_num, "There is no dimension in this row or in the rows above."))

        # Validate dimension details even if dimension failed, so all cell errors on the row are collected.
        cleaned_short: str | None = None
        if raw_short.strip():
            if _is_spreadsheet_error(raw_short):
                problems.append(
                    Problem(
                        record_num,
                        f"“{raw_short.strip()}” is a spreadsheet error: a spreadsheet read the name as a formula.",
                    )
                )
            else:
                try:
                    cleaned_short = coding.clean_short_name(raw_short)
                except coding.CodingError as exc:
                    problems.append(Problem(record_num, exc.detail))

        cleaned_dim_desc: str | None = None
        if raw_dim_desc.strip():
            if _is_spreadsheet_error(raw_dim_desc):
                problems.append(
                    Problem(
                        record_num,
                        f"“{raw_dim_desc.strip()}” is a spreadsheet error: a spreadsheet read the name as a formula.",
                    )
                )
            else:
                try:
                    cleaned_dim_desc = coding.clean_description(_collapse(raw_dim_desc))
                except coding.CodingError as exc:
                    problems.append(Problem(record_num, exc.detail))

        parsed_multiple: bool | None = None
        if raw_tps.strip():
            if _is_spreadsheet_error(raw_tps):
                problems.append(
                    Problem(
                        record_num,
                        f"“{raw_tps.strip()}” is a spreadsheet error: a spreadsheet read the name as a formula.",
                    )
                )
            else:
                try:
                    parsed_multiple = _parse_tags_per_step(raw_tps)
                except ValueError:
                    problems.append(
                        Problem(
                            record_num,
                            f"“{raw_tps.strip()}” is not valid for tags_per_step; use “several” or “one”.",
                        )
                    )

        if dim_builder is not None:
            if cleaned_short is not None:
                if dim_builder.short_name is None:
                    dim_builder.short_name = cleaned_short
                    dim_builder.short_name_row = record_num
                elif dim_builder.short_name != cleaned_short:
                    problems.append(
                        Problem(
                            record_num,
                            f"Another shorthand for “{dim_builder.name}” than in row {dim_builder.short_name_row}.",
                        )
                    )
            if cleaned_dim_desc is not None:
                if dim_builder.description is None:
                    dim_builder.description = cleaned_dim_desc
                    dim_builder.description_row = record_num
                elif dim_builder.description != cleaned_dim_desc:
                    problems.append(
                        Problem(
                            record_num,
                            f"Another description of “{dim_builder.name}” than in row {dim_builder.description_row}.",
                        )
                    )
            if parsed_multiple is not None:
                if dim_builder.multiple is None:
                    dim_builder.multiple = parsed_multiple
                    dim_builder.multiple_row = record_num
                elif dim_builder.multiple != parsed_multiple:
                    problems.append(
                        Problem(
                            record_num,
                            f"Another tags_per_step for “{dim_builder.name}” than in row {dim_builder.multiple_row}.",
                        )
                    )

        # Validate tag and tag description.
        cleaned_tag_desc: str | None = None
        if raw_tag_desc.strip():
            if _is_spreadsheet_error(raw_tag_desc):
                problems.append(
                    Problem(
                        record_num,
                        f"“{raw_tag_desc.strip()}” is a spreadsheet error: a spreadsheet read the name as a formula.",
                    )
                )
            else:
                try:
                    cleaned_tag_desc = coding.clean_description(_collapse(raw_tag_desc))
                except coding.CodingError as exc:
                    problems.append(Problem(record_num, exc.detail))

        if not raw_tag.strip():
            if raw_tag_desc.strip():
                problems.append(Problem(record_num, "There is a tag description without a tag name."))
            continue

        if _is_spreadsheet_error(raw_tag):
            problems.append(
                Problem(
                    record_num,
                    f"“{raw_tag.strip()}” is a spreadsheet error: a spreadsheet read the name as a formula.",
                )
            )
            continue

        try:
            tag_name = coding.clean_tag_name(raw_tag)
        except coding.CodingError as exc:
            problems.append(Problem(record_num, exc.detail))
            continue

        if dim_builder is not None:
            tag_key = tag_name.casefold()
            if tag_key in dim_builder.tag_rows:
                first_row = dim_builder.tag_rows[tag_key]
                problems.append(
                    Problem(
                        record_num,
                        f"The tag “{tag_name}” is already in “{dim_builder.name}”, in row {first_row}.",
                    )
                )
            else:
                dim_builder.tag_rows[tag_key] = record_num
                dim_builder.tags.append(CodebookTag(name=tag_name, description=cleaned_tag_desc))

    dimensions = tuple(
        CodebookDimension(
            name=builder.name,
            short_name=builder.short_name,
            description=builder.description,
            multiple=builder.multiple,
            tags=tuple(builder.tags),
        )
        for builder in builders.values()
    )

    if not had_non_empty_row and not stopped_early:
        problems.append(Problem(None, "The file has no dimensions."))

    if len(dimensions) > coding.MAX_DIMENSIONS_PER_SCHEME:
        problems.append(
            Problem(
                None,
                f"The file has {len(dimensions)} dimensions, more than the limit of {coding.MAX_DIMENSIONS_PER_SCHEME}.",
            )
        )
    for dim in dimensions:
        if len(dim.tags) > coding.MAX_TAGS_PER_DIMENSION:
            problems.append(
                Problem(
                    None,
                    f"“{dim.name}” has {len(dim.tags)} tags, more than the limit of {coding.MAX_TAGS_PER_DIMENSION}.",
                )
            )

    # What is wrong with the file as a whole comes first, so that it is never among what is left out.
    problems.sort(key=lambda problem: problem.row is not None)
    if len(problems) > MAX_PROBLEMS_SHOWN:
        more = len(problems) - MAX_PROBLEMS_SHOWN
        problems = [*problems[:MAX_PROBLEMS_SHOWN], Problem(None, f"And {more:,} more.")]

    return Codebook(
        dimensions=dimensions,
        problems=tuple(problems),
        guessed_encoding=guessed_encoding,
        ignored_columns=tuple(ignored_columns),
    )


def fingerprint(scheme: Mapping[str, Any], several_steps: Mapping[str, int]) -> str:
    """SHA-256 fingerprint of what a comparison rests on: structure, texts, order, and whether any step carries
    several tags of each dimension (not the step counts themselves, so tagging meanwhile does not block an import)."""
    snapshot = [
        {
            "id": dim["id"],
            "name": dim["name"],
            "short_name": dim.get("short_name"),
            "description": dim.get("description"),
            "multiple": bool(dim.get("multiple", True)),
            "has_several": several_steps.get(dim["id"], 0) > 0,
            "tags": [
                {
                    "id": tag["id"],
                    "name": tag["name"],
                    "description": tag.get("description"),
                }
                for tag in dim["tags"]
            ],
        }
        for dim in scheme["dimensions"]
    ]
    encoded = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def compare(
    scheme: Mapping[str, Any],
    several_steps: Mapping[str, int],
    codebook: Codebook,
    *,
    dimension_steps: Mapping[str, int] | None = None,
) -> Check:
    """Compare a parsed ``Codebook`` against an existing coding ``scheme`` without touching the database."""
    seen = fingerprint(scheme, several_steps)
    dim_count = len(codebook.dimensions)
    tag_count = sum(len(dim.tags) for dim in codebook.dimensions)

    if codebook.problems:
        return Check(
            dimension_count=dim_count,
            tag_count=tag_count,
            problems=codebook.problems,
            guessed_encoding=codebook.guessed_encoding,
            seen=seen,
        )

    existing_dims = scheme["dimensions"]
    existing_by_key = {dim["name"].casefold(): dim for dim in existing_dims}

    new_dimensions: list[NewDimension] = []
    new_tags: list[NewTags] = []
    filled: list[FilledField] = []
    differences: list[Difference] = []
    matched_dim_ids: set[str] = set()
    matched_tag_ids_by_dim: dict[str, set[str]] = {}
    new_tag_counts_by_dim_id: dict[str, int] = {}

    for file_dim in codebook.dimensions:
        dim_key = file_dim.name.casefold()
        existing_dim = existing_by_key.get(dim_key)
        if existing_dim is None:
            tps: Literal["several", "one"] = "one" if file_dim.multiple is False else "several"
            new_dimensions.append(
                NewDimension(
                    name=file_dim.name,
                    tags_per_step=tps,
                    tags=tuple(tag.name for tag in file_dim.tags),
                )
            )
            continue

        dim_id = existing_dim["id"]
        matched_dim_ids.add(dim_id)
        dim_name = existing_dim["name"]

        if file_dim.name != dim_name:
            differences.append(
                Difference(
                    key=f"{dim_id}:name",
                    dimension=dim_name,
                    tag=None,
                    field="name",
                    current=dim_name,
                    from_file=file_dim.name,
                )
            )

        if file_dim.short_name is not None:
            current_short = _collapse(existing_dim.get("short_name"))
            if current_short is None:
                filled.append(FilledField(dimension=dim_name, tag=None, field="short_name", value=file_dim.short_name))
            elif current_short != file_dim.short_name:
                differences.append(
                    Difference(
                        key=f"{dim_id}:short_name",
                        dimension=dim_name,
                        tag=None,
                        field="short_name",
                        current=current_short,
                        from_file=file_dim.short_name,
                    )
                )

        if file_dim.description is not None:
            current_desc = _collapse(existing_dim.get("description"))
            if current_desc is None:
                filled.append(FilledField(dimension=dim_name, tag=None, field="description", value=file_dim.description))
            elif current_desc != file_dim.description:
                differences.append(
                    Difference(
                        key=f"{dim_id}:description",
                        dimension=dim_name,
                        tag=None,
                        field="description",
                        current=current_desc,
                        from_file=file_dim.description,
                    )
                )

        if file_dim.multiple is not None:
            current_multiple = bool(existing_dim.get("multiple", True))
            if file_dim.multiple != current_multiple:
                blocked = several_steps.get(dim_id, 0) if (current_multiple and not file_dim.multiple) else 0
                differences.append(
                    Difference(
                        key=f"{dim_id}:tags_per_step",
                        dimension=dim_name,
                        tag=None,
                        field="tags_per_step",
                        current="several" if current_multiple else "one",
                        from_file="several" if file_dim.multiple else "one",
                        blocked_by_steps=blocked,
                    )
                )

        existing_tags_by_key = {tag["name"].casefold(): tag for tag in existing_dim["tags"]}
        matched_tags = matched_tag_ids_by_dim.setdefault(dim_id, set())
        added_tag_names: list[str] = []

        for file_tag in file_dim.tags:
            tag_key = file_tag.name.casefold()
            existing_tag = existing_tags_by_key.get(tag_key)
            if existing_tag is None:
                added_tag_names.append(file_tag.name)
                continue

            tag_id = existing_tag["id"]
            matched_tags.add(tag_id)
            tag_name = existing_tag["name"]

            if file_tag.name != tag_name:
                differences.append(
                    Difference(
                        key=f"{tag_id}:name",
                        dimension=dim_name,
                        tag=tag_name,
                        field="name",
                        current=tag_name,
                        from_file=file_tag.name,
                    )
                )

            if file_tag.description is not None:
                current_tag_desc = _collapse(existing_tag.get("description"))
                if current_tag_desc is None:
                    filled.append(
                        FilledField(dimension=dim_name, tag=tag_name, field="description", value=file_tag.description)
                    )
                elif current_tag_desc != file_tag.description:
                    differences.append(
                        Difference(
                            key=f"{tag_id}:description",
                            dimension=dim_name,
                            tag=tag_name,
                            field="description",
                            current=current_tag_desc,
                            from_file=file_tag.description,
                        )
                    )

        if added_tag_names:
            new_tags.append(NewTags(dimension=dim_name, tags=tuple(added_tag_names)))
            new_tag_counts_by_dim_id[dim_id] = len(added_tag_names)

    limit_problems: list[Problem] = []
    total_dims = len(existing_dims) + len(new_dimensions)
    if total_dims > coding.MAX_DIMENSIONS_PER_SCHEME:
        limit_problems.append(
            Problem(
                None,
                f"Importing this file would give the coding scheme {total_dims} dimensions, "
                f"more than the limit of {coding.MAX_DIMENSIONS_PER_SCHEME}.",
            )
        )
    for existing_dim in existing_dims:
        added_count = new_tag_counts_by_dim_id.get(existing_dim["id"], 0)
        if added_count:
            total_tags = len(existing_dim["tags"]) + added_count
            if total_tags > coding.MAX_TAGS_PER_DIMENSION:
                limit_problems.append(
                    Problem(
                        None,
                        f"Importing this file would give “{existing_dim['name']}” {total_tags} tags, "
                        f"more than the limit of {coding.MAX_TAGS_PER_DIMENSION}.",
                    )
                )

    if limit_problems:
        return Check(
            dimension_count=dim_count,
            tag_count=tag_count,
            problems=tuple(limit_problems),
            guessed_encoding=codebook.guessed_encoding,
            seen=seen,
        )

    missing: list[MissingItem] = []
    has_new_dim = bool(new_dimensions)
    for existing_dim in existing_dims:
        dim_id = existing_dim["id"]
        if dim_id not in matched_dim_ids:
            if dimension_steps is not None:
                dim_step_count = dimension_steps.get(dim_id, 0)
            elif "step_count" in existing_dim:
                dim_step_count = int(existing_dim["step_count"])
            else:
                dim_step_count = sum(int(tag.get("step_count", 0)) for tag in existing_dim["tags"])
            missing.append(
                MissingItem(
                    dimension=existing_dim["name"],
                    tag=None,
                    step_count=dim_step_count,
                    maybe_renamed=has_new_dim,
                )
            )
            continue

        matched_tags = matched_tag_ids_by_dim.get(dim_id, set())
        has_new_tag_here = dim_id in new_tag_counts_by_dim_id
        for existing_tag in existing_dim["tags"]:
            if existing_tag["id"] not in matched_tags:
                missing.append(
                    MissingItem(
                        dimension=existing_dim["name"],
                        tag=existing_tag["name"],
                        step_count=int(existing_tag.get("step_count", 0)),
                        maybe_renamed=has_new_tag_here,
                    )
                )

    return Check(
        dimension_count=dim_count,
        tag_count=tag_count,
        problems=(),
        guessed_encoding=codebook.guessed_encoding,
        ignored_columns=codebook.ignored_columns,
        seen=seen,
        new_dimensions=tuple(new_dimensions),
        new_tags=tuple(new_tags),
        filled=tuple(filled),
        differences=tuple(differences),
        missing=tuple(missing),
    )


def _step_counts_by_dimension(
    conn: sqlite3.Connection, project_id: str, scheme_id: str | None = None
) -> tuple[dict[str, int], dict[str, int]]:
    """Return ``(several_steps, dimension_steps)`` for every dimension of a coding scheme of ``project_id`` (with
    None its first) in one query.

    ``several_steps`` counts steps carrying more than one tag of a dimension; ``dimension_steps`` counts distinct
    steps carrying at least one tag of that dimension.
    """
    if scheme_id is None:
        scheme_id = coding.first_scheme_id(conn, project_id)
        if scheme_id is None:
            return {}, {}
    rows = conn.execute(
        """
        SELECT dimension_id,
               COUNT(*) AS distinct_steps,
               SUM(CASE WHEN tag_count > 1 THEN 1 ELSE 0 END) AS multi_steps
        FROM (
            SELECT t.dimension_id, st.step_id, COUNT(*) AS tag_count
            FROM step_tags st
            JOIN tags t ON t.id = st.tag_id
            JOIN tag_dimensions d ON d.id = t.dimension_id
            WHERE d.scheme_id = ?
            GROUP BY t.dimension_id, st.step_id
        )
        GROUP BY dimension_id
        """,
        (scheme_id,),
    ).fetchall()
    several_steps: dict[str, int] = {}
    dimension_steps: dict[str, int] = {}
    for row in rows:
        dim_id = row["dimension_id"]
        dimension_steps[dim_id] = int(row["distinct_steps"])
        if row["multi_steps"]:
            several_steps[dim_id] = int(row["multi_steps"])
    return several_steps, dimension_steps


def check_codebook(project_id: str, data: bytes, *, scheme_id: str | None = None) -> Check:
    """Read and compare a CSV codebook against a coding scheme of ``project_id`` (with None its first) without
    changing anything. A scheme that is not in the project raises ``CodingError`` (404)."""
    codebook = read_codebook(data)
    with connect() as conn:
        scheme_id = coding._scheme_in_project(conn, project_id, scheme_id)
        scheme = coding._read_scheme(conn, project_id, scheme_id)
        several_steps, dimension_steps = _step_counts_by_dimension(conn, project_id, scheme_id)
    return compare(scheme, several_steps, codebook, dimension_steps=dimension_steps)


def import_codebook(
    project_id: str,
    data: bytes,
    *,
    seen: str,
    use_file: Sequence[str] = (),
    scheme_id: str | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    """Import a CSV codebook into a coding scheme of ``project_id`` (with None its first, made when the project has
    none) in one ``BEGIN IMMEDIATE`` transaction.

    Refuses with 422 on file or limit problems, unknown keys or blocked switches, with 409 when the
    coding scheme changed since the check, and with 404 for a scheme not in the project. Any failure leaves the
    scheme untouched.
    """
    codebook = read_codebook(data)
    if codebook.problems:
        raise coding.CodingError(422, codebook.problems[0].message)

    chosen = set(use_file)
    now = utc_now()

    with coding._immediate() as conn:
        scheme_id = coding._scheme_in_project(conn, project_id, scheme_id)
        scheme = coding._read_scheme(conn, project_id, scheme_id)
        several_steps, dimension_steps = _step_counts_by_dimension(conn, project_id, scheme_id)
        if seen != fingerprint(scheme, several_steps):
            raise coding.CodingError(409, "The coding scheme changed meanwhile, so nothing was imported.")

        check = compare(scheme, several_steps, codebook, dimension_steps=dimension_steps)
        if check.problems:
            raise coding.CodingError(422, check.problems[0].message)

        diffs_by_key = {diff.key: diff for diff in check.differences}
        for key in chosen:
            diff = diffs_by_key.get(key)
            if diff is None:
                raise coding.CodingError(422, f"Unknown choice: {key}.")
            if diff.blocked_by_steps > 0:
                raise coding.CodingError(
                    422,
                    f"Cannot allow only one tag in “{diff.dimension}”: steps carry several of its tags.",
                )

        if scheme_id is None:
            scheme_id = coding.ensure_scheme(conn, project_id, now)
        existing_dims = scheme["dimensions"]
        existing_by_key = {dim["name"].casefold(): dim for dim in existing_dims}
        next_dim_pos = len(existing_dims)

        for file_dim in codebook.dimensions:
            dim_key = file_dim.name.casefold()
            existing_dim = existing_by_key.get(dim_key)
            if existing_dim is None:
                dim_id = uuid4().hex
                multiple = True if file_dim.multiple is None else file_dim.multiple
                conn.execute(
                    """
                    INSERT INTO tag_dimensions
                        (id, project_id, scheme_id, name, short_name, description, multiple, position, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        dim_id,
                        project_id,
                        scheme_id,
                        file_dim.name,
                        file_dim.short_name,
                        file_dim.description,
                        int(bool(multiple)),
                        next_dim_pos,
                        now,
                    ),
                )
                next_dim_pos += 1
                if file_dim.tags:
                    conn.executemany(
                        """
                        INSERT INTO tags (id, dimension_id, name, description, position, created_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        [
                            (uuid4().hex, dim_id, tag.name, tag.description, index, now)
                            for index, tag in enumerate(file_dim.tags)
                        ],
                    )
                continue

            dim_id = existing_dim["id"]
            dim_updates: dict[str, Any] = {}
            if f"{dim_id}:name" in chosen:
                dim_updates["name"] = file_dim.name
            if file_dim.short_name is not None:
                current_short = _collapse(existing_dim.get("short_name"))
                if current_short is None or f"{dim_id}:short_name" in chosen:
                    dim_updates["short_name"] = file_dim.short_name
            if file_dim.description is not None:
                current_desc = _collapse(existing_dim.get("description"))
                if current_desc is None or f"{dim_id}:description" in chosen:
                    dim_updates["description"] = file_dim.description
            if file_dim.multiple is not None and f"{dim_id}:tags_per_step" in chosen:
                dim_updates["multiple"] = int(bool(file_dim.multiple))

            if dim_updates:
                assignments = ", ".join(f"{col} = :{col}" for col in dim_updates)
                conn.execute(
                    f"UPDATE tag_dimensions SET {assignments} WHERE id = :id",
                    {**dim_updates, "id": dim_id},
                )

            existing_tags_by_key = {tag["name"].casefold(): tag for tag in existing_dim["tags"]}
            next_tag_pos = len(existing_dim["tags"])
            new_tag_rows: list[tuple[str, str, str, str | None, int, str]] = []

            for file_tag in file_dim.tags:
                tag_key = file_tag.name.casefold()
                existing_tag = existing_tags_by_key.get(tag_key)
                if existing_tag is None:
                    new_tag_rows.append((uuid4().hex, dim_id, file_tag.name, file_tag.description, next_tag_pos, now))
                    next_tag_pos += 1
                    continue

                tag_id = existing_tag["id"]
                tag_updates: dict[str, Any] = {}
                if f"{tag_id}:name" in chosen:
                    tag_updates["name"] = file_tag.name
                if file_tag.description is not None:
                    current_tag_desc = _collapse(existing_tag.get("description"))
                    if current_tag_desc is None or f"{tag_id}:description" in chosen:
                        tag_updates["description"] = file_tag.description

                if tag_updates:
                    assignments = ", ".join(f"{col} = :{col}" for col in tag_updates)
                    conn.execute(
                        f"UPDATE tags SET {assignments} WHERE id = :id",
                        {**tag_updates, "id": tag_id},
                    )

            if new_tag_rows:
                conn.executemany(
                    """
                    INSERT INTO tags (id, dimension_id, name, description, position, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    new_tag_rows,
                )

        coding._touch_scheme(conn, scheme_id, user_id, now)
        return coding._read_scheme(conn, project_id, scheme_id)


def template_csv() -> bytes:
    """Starter CSV codebook with UTF-8 BOM so spreadsheets show accents and example rows cleanly."""
    header = ["dimension", "short_name", "dimension_description", "tags_per_step", "tag", "tag_description"]
    rows = [
        ["type of post", "post", "what kind of post is on the screen", "several", "video", "a video that plays in the feed"],
        ["type of post", "", "", "", "photo", "one or more still pictures"],
        ["type of post", "", "", "", "advert", "marked as an advert or as sponsored"],
        ["Did they finish watching?", "finished", "whether the video was played to its end", "one", "yes", ""],
        ["Did they finish watching?", "", "", "", "no", ""],
        ["Did they finish watching?", "", "", "", "unclear", "the recording stops before the end"],
    ]
    return csv_bytes(header, rows, bom=True)
