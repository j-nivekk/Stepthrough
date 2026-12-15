"""Build the Zenodo source archive of a Stepthrough release from its git tag.

The archive holds exactly the files of the tag under one `Stepthrough-<version>/` folder, plus ARCHIVE_INFO.json
(what it is and how it was checked) and SHA256SUMS (a checksum for every other file). Dates and file order are
fixed, so building it again from the same tag and options gives the same bytes.

    python3 tools/zenodo/make_archive.py --tag v1.5.5 --validation validation.json
    python3 tools/zenodo/make_archive.py --tag v1.5.5 --validation validation.json --doi 10.5281/zenodo.NNNNNNNN

deposit.py uses it to build the archive with the DOI Zenodo reserved for the new version. Only the standard library
is needed.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import io
import json
import re
import subprocess
import zipfile
from dataclasses import dataclass
from pathlib import Path

REPOSITORY_URL = "https://github.com/j-nivekk/Stepthrough"
CONCEPT_DOI = "10.5281/zenodo.24159849"  # all versions; resolves to the newest record
TAG_PATTERN = re.compile(r"^v(\d+\.\d+\.\d+)$")
EXCLUDED = (
    "Recordings, research data, databases, accounts, credentials, local configuration, installed "
    "dependencies, build output, OCR model weights and Git history."
)


@dataclass(frozen=True)
class Archive:
    path: Path
    name: str
    size: int
    sha256: str
    md5: str
    file_count: int


def version_of(tag: str) -> str:
    match = TAG_PATTERN.match(tag)
    if not match:
        raise SystemExit(f"{tag!r} is not a release tag such as v1.5.5")
    return match.group(1)


def default_repo() -> Path:
    return Path(__file__).resolve().parents[2]


def _git(repo: Path, *args: str) -> bytes:
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True).stdout


def build_archive(
    repo: Path,
    tag: str,
    out_dir: Path,
    *,
    prepared_on: dt.date,
    validation: dict,
    doi: str | None = None,
) -> Archive:
    """Write stepthrough-<version>-source.zip and its .sha256 sidecar to out_dir."""
    version = version_of(tag)
    stamp = (prepared_on.year, prepared_on.month, prepared_on.day, 0, 0, 0)
    commit = _git(repo, "rev-list", "-n", "1", tag).decode().strip()
    entries = []  # (path, mode, content)
    for line in _git(repo, "ls-tree", "-r", "-z", tag).split(b"\0"):
        if not line:
            continue
        meta, path = line.split(b"\t", 1)
        mode, kind, blob = meta.split()
        if kind != b"blob" or mode == b"120000":
            raise SystemExit(f"unexpected entry in {tag}: {line!r}")
        entries.append((path.decode(), int(mode, 8), _git(repo, "cat-file", "blob", blob.decode())))

    info = {
        "format": "stepthrough.source-archive/1",
        "software": "Stepthrough",
        "version": version,
        "prepared_on": prepared_on.isoformat(),
        "repository": REPOSITORY_URL,
        **({"doi": doi} if doi else {}),
        "concept_doi": CONCEPT_DOI,
        "git_tag": tag,
        "git_commit": commit,
        "contains_uncommitted_changes": False,
        "provenance": (
            f"Exactly the files of the release tag {tag} (commit {commit[:7]}), as published on GitHub. "
            "SHA256SUMS identifies and verifies them."
        ),
        "packaging_files": ["ARCHIVE_INFO.json", "SHA256SUMS"],
        "source_file_count": len(entries),
        "integrity_manifest": "SHA256SUMS",
        "validation_before_packaging": validation,
        "excluded": EXCLUDED,
    }
    entries.append(("ARCHIVE_INFO.json", 0o100644, (json.dumps(info, indent=2, ensure_ascii=False) + "\n").encode()))
    entries.sort(key=lambda entry: entry[0].encode())
    sums = "".join(f"{hashlib.sha256(content).hexdigest()}  {path}\n" for path, _mode, content in entries)
    entries.append(("SHA256SUMS", 0o100644, sums.encode()))
    entries.sort(key=lambda entry: entry[0].encode())

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path, mode, content in entries:
            item = zipfile.ZipInfo(f"Stepthrough-{version}/{path}", date_time=stamp)
            item.create_system = 3  # Unix, so the modes below are read
            item.external_attr = (mode & 0xFFFF) << 16
            item.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(item, content)

    data = buffer.getvalue()
    name = f"stepthrough-{version}-source.zip"
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / name
    path.write_bytes(data)
    digest = hashlib.sha256(data).hexdigest()
    (out_dir / f"{name}.sha256").write_text(f"{digest}  {name}\n")
    return Archive(path, name, len(data), digest, hashlib.md5(data).hexdigest(), len(entries))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--tag", required=True, help="the release tag, such as v1.5.5")
    parser.add_argument("--validation", required=True, type=Path, help="JSON file with how the release was checked")
    parser.add_argument("--doi", help="the DOI Zenodo reserved for this version")
    parser.add_argument("--prepared-on", type=dt.date.fromisoformat, default=dt.datetime.now(dt.timezone.utc).date())
    parser.add_argument("--repo", type=Path, default=default_repo())
    parser.add_argument("--out", type=Path, default=Path.cwd())
    options = parser.parse_args()

    validation = json.loads(options.validation.read_text())
    archive = build_archive(
        options.repo, options.tag, options.out,
        prepared_on=options.prepared_on, validation=validation, doi=options.doi,
    )
    print(f"{archive.name}: {archive.file_count} files, {archive.size:,} bytes, sha256 {archive.sha256}")


if __name__ == "__main__":
    main()
