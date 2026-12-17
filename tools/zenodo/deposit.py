"""Archive a Stepthrough release on Zenodo, as a new version of its existing record.

    python3 tools/zenodo/deposit.py --tag v1.5.5              # a draft to check and publish on zenodo.org
    python3 tools/zenodo/deposit.py --tag v1.5.5 --publish    # publish it too (cannot be undone)
    python3 tools/zenodo/deposit.py --tag v1.5.5 --dry-run    # build the archive and the note, change nothing

Run by .github/workflows/zenodo.yml; see tools/zenodo/README.md. The steps:

1. Check that the tag's release build passed on GitHub and read the test results from its log, or from the log of
   main's build of the same commit when the release build relied on that one.
2. Carry on with the record's open draft, or start a new version of the newest record, and reserve its DOI.
3. Build the source archive with that DOI (make_archive.py), and give the draft the version, today's date and a
   version note from the release notes' first sentence.
4. Swap the previous version's files for the archive and check Zenodo received exactly its bytes.
5. Publish only with --publish: a published version cannot be withdrawn or have its files changed.

The token comes from ZENODO_TOKEN (or ZENODO_SANDBOX_TOKEN with --target sandbox) and needs the scopes deposit:write
and deposit:actions. Only the standard library is needed.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import html
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))
from make_archive import Archive, build_archive, default_repo, version_of  # noqa: E402

USER_AGENT = "stepthrough-zenodo-deposit/1 (+https://github.com/j-nivekk/Stepthrough)"
TARGETS = {
    # name: (API base, record whose versions continue; the all-versions record of 10.5281/zenodo.24159849)
    "zenodo": ("https://zenodo.org/api", "24159849"),
    "sandbox": ("https://sandbox.zenodo.org/api", None),  # its record comes from ZENODO_SANDBOX_RECORD
}
RELEASE_WORKFLOW = "docker.yml"
RELEASE_TEST_JOB = "Test the image"
DEPOSIT_NOTE = (
    "This deposit preserves the exact tagged source, lockfiles, tests, synthetic evaluation generators, Docker build "
    "files and documentation. See README_IF_DOWNLOADED_FROM_ZENODO.md for instructions for this archived version."
)


class Stop(SystemExit):
    """Something the person running it has to sort out first; nothing further was changed."""


# --- HTTP ---------------------------------------------------------------------------------------------------------


class ApiError(RuntimeError):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: D102
        return None


def _read_error(error: urllib.error.HTTPError) -> str:
    try:
        payload = json.loads(error.read() or b"{}")
    except ValueError:
        return error.reason or ""
    message = payload.get("message") or error.reason or ""
    details = "; ".join(
        f"{item.get('field', '')}: {item.get('message', item)}" if isinstance(item, dict) else str(item)
        for item in payload.get("errors") or []
    )
    return f"{message} ({details})" if details else str(message)


class Api:
    """A JSON API with a bearer token. Messages never include the token."""

    def __init__(self, base: str, token: str | None):
        self.base = base.rstrip("/")
        self.token = token

    def url(self, path_or_url: str) -> str:
        return path_or_url if "://" in path_or_url else f"{self.base}/{path_or_url.lstrip('/')}"

    def call(self, method: str, path_or_url: str, *, body=None, data: bytes | None = None,
             content_type: str | None = None, redirect: bool = True):
        url = self.url(path_or_url)
        headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if body is not None:
            data = json.dumps(body).encode()
            content_type = "application/json"
        if content_type:
            headers["Content-Type"] = content_type
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        opener = urllib.request.build_opener() if redirect else urllib.request.build_opener(_NoRedirect)
        try:
            with opener.open(request, timeout=300) as response:
                raw = response.read()
        except urllib.error.HTTPError as error:
            if not redirect and error.code in (301, 302, 303, 307, 308):
                return {"location": error.headers.get("Location")}
            path = urllib.parse.urlsplit(url).path
            raise ApiError(f"{method} {path}: {error.code} {_read_error(error)}") from None
        except urllib.error.URLError as error:
            raise ApiError(f"{method} {url}: {error.reason}") from None
        if not raw:
            return None
        try:
            return json.loads(raw)
        except ValueError:
            return raw.decode("utf-8", "replace")


# --- GitHub: the release build and the release notes ---------------------------------------------------------------


def pick_release_run(runs: list[dict], commit: str) -> dict | None:
    """The newest successful run of the release workflow for this commit."""
    passed = [run for run in runs if run.get("head_sha") == commit and run.get("conclusion") == "success"]
    return max(passed, key=lambda run: run.get("run_started_at") or run.get("created_at") or "", default=None)


def parse_test_log(text: str) -> dict:
    """Test results in the log of the release build's test job (timestamps and build-step prefixes are ignored)."""
    found: dict = {}
    backend = re.findall(r"\b(\d+) passed(?:, (\d+) skipped)?[^\n]* in [\d.]+s", text)
    if backend:
        passed, skipped = backend[-1]
        found["backend_docker"] = {"passed": int(passed), "skipped": int(skipped or 0)}
    frontend = re.findall(r"# pass (\d+)\s*\n[^\n]*# fail (\d+)", text)
    if frontend and frontend[-1][1] == "0":
        found["frontend_tests"] = {"passed": int(frontend[-1][0])}
    if re.search(r"^.*\ball checks passed\s*$", text, re.M):
        found["smoke_test"] = "passed"
    return found


def validation_from(run_url: str, log_results: dict, tag: str, tests_url: str | None = None) -> dict:
    """``tests_url``: the build that ran the tests, when that was not the release build itself."""
    validation = dict(log_results)
    validation["release_build"] = run_url
    if tests_url:
        validation["tests"] = tests_url
    checks = ["the publication of the multi-architecture release images"]
    if "smoke_test" in log_results:
        checks.insert(0, "the authenticated smoke test with text recognition against the runtime image as deployed")
    if "frontend_tests" in log_results:
        count = log_results["frontend_tests"]["passed"]
        checks.insert(0, f"the frontend tests and production build inside the image build ({count} passed)")
    if "backend_docker" in log_results:
        b = log_results["backend_docker"]
        checks.insert(0, f"the backend tests inside the Docker test image ({b['passed']} passed, {b['skipped']} skipped)")
    listed = checks[0] if len(checks) == 1 else ", ".join(checks[:-1]) + ("," if len(checks) > 2 else "") + " and " + checks[-1]
    records = "workflows record" if tests_url else "workflow records"
    validation["notes"] = f"The linked {records}, for {tag}, {listed}."
    return validation


class GitHub:
    def __init__(self, repository: str, token: str | None):
        self.repository = repository
        self.api = Api("https://api.github.com", token)

    def release_body(self, tag: str) -> str:
        try:
            return (self.api.call("GET", f"repos/{self.repository}/releases/tags/{tag}") or {}).get("body") or ""
        except ApiError:
            return ""

    def _builds(self, branch: str, commit: str) -> dict | None:
        runs = self.api.call(
            "GET",
            f"repos/{self.repository}/actions/workflows/{RELEASE_WORKFLOW}/runs?"
            + urllib.parse.urlencode({"branch": branch, "event": "push", "head_sha": commit, "per_page": 30}),
        )
        return pick_release_run(runs.get("workflow_runs", []), commit)

    def _test_results(self, run: dict) -> dict | None:
        """What the test job of this run found; None if it did not run there."""
        jobs = self.api.call("GET", f"repos/{self.repository}/actions/runs/{run['id']}/jobs").get("jobs", [])
        job = next((job for job in jobs if job.get("name") == RELEASE_TEST_JOB), None)
        if not job or job.get("conclusion") == "skipped":
            return None
        try:  # the counts are welcome, not required: the run's success is what counts
            link = self.api.call("GET", f"repos/{self.repository}/actions/jobs/{job['id']}/logs", redirect=False)
            location = link.get("location") if isinstance(link, dict) else None
            if location:  # a short-lived link to storage elsewhere, which must not get the token
                log = Api("", None).call("GET", location)
                return parse_test_log(log if isinstance(log, str) else "")
        except ApiError as error:
            print(f"could not read the test results from the log of {run['html_url']}: {error}")
        return {}

    def validation(self, tag: str, commit: str) -> dict:
        run = self._builds(tag, commit)
        if not run:
            raise Stop(f"no passing release build ({RELEASE_WORKFLOW}) for {tag} at {commit[:7]}: wait for it, or fix it")
        results = self._test_results(run)
        if results is not None:
            return validation_from(run["html_url"], results, tag)
        # The release build does not repeat the tests that main's build of the same commit passed (docker.yml).
        tested = self._builds("main", commit)
        results = self._test_results(tested) if tested else None
        if results is None:
            return validation_from(run["html_url"], {}, tag)
        return validation_from(run["html_url"], results, tag, tested["html_url"])


# --- The version note ------------------------------------------------------------------------------------------------


def _plain(markdown: str) -> str:
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", markdown)
    text = re.sub(r"(\*\*|__|`)(.+?)\1", r"\2", text)
    text = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"\1", text)
    return re.sub(r"\s+", " ", text).strip()


def version_note(version: str, release_body: str, override: str | None = None) -> str:
    """The description of the new version: the release notes' opening sentence and what the deposit holds."""
    if override and override.strip():
        return f"<p>{html.escape(override.strip(), quote=False)}</p>"
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", release_body.replace("\r\n", "\n")) if p.strip()]
    opening = next((p for p in paragraphs if not p.startswith(("#", "<", "-", "*", ">"))), "")
    opening = _plain(opening)
    if opening.startswith(f"Stepthrough {version} "):
        opening = f"Version {version} " + opening[len(f"Stepthrough {version} "):]
    elif opening:
        opening = f"Version {version}: {opening}"
    else:
        opening = f"Version {version} of Stepthrough."
    if not opening.endswith((".", "!", "?")):
        opening += "."
    return f"<p>{html.escape(opening, quote=False)} {DEPOSIT_NOTE}</p>"


# --- Zenodo -----------------------------------------------------------------------------------------------------------


@dataclass
class Result:
    draft_id: int
    url: str
    doi: str | None
    published: bool
    archive: Archive


def _when(value) -> dt.datetime | None:
    try:
        when = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return when if when.tzinfo else when.replace(tzinfo=dt.timezone.utc)


def deposit(api: Api, *, record: str, version: str, build: Callable[[str | None], Archive], note: str,
            today: dt.date, publish: bool, say: Callable[[str], None] = print,
            now: dt.datetime | None = None) -> Result:
    latest = api.call("GET", f"records/{record}/versions/latest")
    latest_id = latest["id"]
    latest_version = (latest.get("metadata") or {}).get("version")
    if latest_version == version:
        raise Stop(f"version {version} is already published on Zenodo (record {latest_id}); nothing to do")
    say(f"newest published version: {latest_version} (record {latest_id})")

    # Zenodo opens no second draft while one is open (it refuses rather than hand it back), so look for it first.
    concept = str(latest.get("conceptrecid") or record)
    try:
        drafts = api.call("GET", "deposit/depositions?" + urllib.parse.urlencode({"status": "draft", "size": 100}))
    except ApiError as error:
        say(f"could not list the open drafts ({error}); opening a new version")
        drafts = []
    open_draft = next(
        (d for d in drafts or [] if str(d.get("conceptrecid")) == concept and not d.get("submitted")
         and d.get("id") != latest_id),
        None,
    )
    if open_draft:
        draft = api.call("GET", f"deposit/depositions/{open_draft['id']}")
        say(f"carrying on with the draft already open ({draft['id']})")
    else:
        opened = api.call("POST", f"deposit/depositions/{latest_id}/actions/newversion")
        draft = api.call("GET", opened["links"]["latest_draft"])
    draft_id = draft["id"]
    if draft_id == latest_id or draft.get("submitted"):
        raise Stop(f"Zenodo did not open a new draft (got {draft_id}); look at the record on Zenodo")
    draft_version = (draft.get("metadata") or {}).get("version")
    if draft_version is None:
        # Zenodo opens a new version with its version and date empty; one left like that for long was opened by hand
        opened_on = _when(draft.get("created"))
        if opened_on and (now or dt.datetime.now(dt.timezone.utc)) - opened_on > dt.timedelta(hours=24):
            raise Stop(
                f"a draft without a version, opened on Zenodo on {opened_on:%Y-%m-%d} ({draft_id}), is in the way: "
                "finish or discard it first"
            )
    elif draft_version not in (latest_version, version):
        raise Stop(
            f"a draft for version {draft_version} is already open on Zenodo ({draft_id}): publish or discard it first"
        )
    say(f"draft {draft_id} for version {version}")

    # not the previous version's DOI, nor the list of versions, which Zenodo keeps itself
    metadata = {key: value for key, value in (draft.get("metadata") or {}).items() if key not in ("doi", "relations")}
    reserved = metadata.get("prereserve_doi")
    metadata.update(
        version=version,
        publication_date=today.isoformat(),
        description=note,
        prereserve_doi=reserved if isinstance(reserved, dict) and reserved.get("doi") else True,
    )
    draft = api.call("PUT", f"deposit/depositions/{draft_id}", body={"metadata": metadata})
    doi = ((draft.get("metadata") or {}).get("prereserve_doi") or {}).get("doi")
    say(f"reserved DOI: {doi}" if doi else "Zenodo reserved no DOI: the archive goes without one")

    archive = build(doi)
    for old in api.call("GET", f"deposit/depositions/{draft_id}/files") or []:
        api.call("DELETE", f"deposit/depositions/{draft_id}/files/{old['id']}")
        say(f"removed {old.get('filename') or old.get('key')}")
    uploaded = api.call(
        "PUT", f"{draft['links']['bucket']}/{urllib.parse.quote(archive.name)}",
        data=archive.path.read_bytes(), content_type="application/octet-stream",
    )
    if uploaded.get("checksum") != f"md5:{archive.md5}" or uploaded.get("size") != archive.size:
        raise ApiError(
            f"Zenodo holds {uploaded.get('size')} bytes with {uploaded.get('checksum')} for {archive.name}, "
            f"not {archive.size} with md5:{archive.md5}: upload again before publishing"
        )
    say(f"uploaded {archive.name} ({archive.size:,} bytes, md5 {archive.md5})")

    url = draft["links"].get("latest_draft_html") or draft["links"].get("html") or ""
    if publish:
        draft = api.call("POST", f"deposit/depositions/{draft_id}/actions/publish")
        doi = draft.get("doi") or doi
        url = (draft.get("links") or {}).get("record_html") or (draft.get("links") or {}).get("html") or url
        say(f"published {doi}")
    return Result(draft_id, url, doi, publish, archive)


# --- Running it ------------------------------------------------------------------------------------------------------


def _summary(lines: list[str]) -> None:
    print("\n".join(lines))
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as handle:
            handle.write("\n".join(lines) + "\n")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--tag", required=True, help="the release tag, such as v1.5.5")
    parser.add_argument("--target", choices=sorted(TARGETS), default="zenodo")
    parser.add_argument("--record", help="the Zenodo record whose versions continue (default: Stepthrough's)")
    parser.add_argument("--note", help="the version note, instead of the release notes' first sentence")
    parser.add_argument("--publish", action="store_true", help="publish the new version (cannot be undone)")
    parser.add_argument("--dry-run", action="store_true", help="build the archive and the note, change nothing")
    parser.add_argument("--out", type=Path, help="where the archive goes (default: a temporary folder)")
    parser.add_argument("--repo", type=Path, default=default_repo())
    options = parser.parse_args(argv)

    version = version_of(options.tag)
    try:
        commit = subprocess.run(
            ["git", "-C", str(options.repo), "rev-list", "-n", "1", options.tag],
            check=True, capture_output=True, text=True,
        ).stdout.strip()
    except subprocess.CalledProcessError:
        raise Stop(f"no tag {options.tag} here: fetch the tags first") from None
    github = GitHub(os.environ.get("GITHUB_REPOSITORY", "j-nivekk/Stepthrough"), os.environ.get("GITHUB_TOKEN"))
    validation = github.validation(options.tag, commit)
    note = version_note(version, github.release_body(options.tag), options.note)
    today = dt.datetime.now(dt.timezone.utc).date()
    out = options.out or Path(os.environ.get("RUNNER_TEMP") or tempfile.mkdtemp()) / "zenodo"
    print(f"{options.tag} at {commit[:7]}; release build {validation['release_build']}")

    def build(doi: str | None) -> Archive:
        archive = build_archive(options.repo, options.tag, out, prepared_on=today, validation=validation, doi=doi)
        print(f"built {archive.name}: {archive.file_count} files, {archive.size:,} bytes, sha256 {archive.sha256}")
        return archive

    if options.dry_run:
        archive = build(None)
        _summary([f"### Zenodo dry run for {options.tag}", "", f"Archive: `{archive.path}`", "", "Version note:", "",
                  note, "", "Validation:", "", "```json", json.dumps(validation, indent=2), "```"])
        return

    base, default_record = TARGETS[options.target]
    record = options.record or default_record or os.environ.get("ZENODO_SANDBOX_RECORD")
    token = os.environ.get("ZENODO_SANDBOX_TOKEN" if options.target == "sandbox" else "ZENODO_TOKEN")
    if not record:
        raise Stop("which sandbox record? set ZENODO_SANDBOX_RECORD or pass --record")
    if not token:
        raise Stop(f"no token: set {'ZENODO_SANDBOX_TOKEN' if options.target == 'sandbox' else 'ZENODO_TOKEN'}")

    result = deposit(Api(base, token), record=record, version=version, build=build, note=note, today=today,
                     publish=options.publish)
    state = "Published" if result.published else "Draft ready, not published"
    _summary([
        f"### {state}: Stepthrough {version} on {urllib.parse.urlsplit(base).netloc}",
        "",
        f"- {'Record' if result.published else 'Draft'}: {result.url}",
        f"- DOI: `{result.doi or 'none reserved'}`",
        f"- File: `{result.archive.name}`, {result.archive.size:,} bytes, sha256 `{result.archive.sha256}`, "
        f"md5 `{result.archive.md5}`",
        "",
        "Check the draft on Zenodo (version, date, note, file) and press Publish there. Until then it can be "
        "discarded, and its DOI is not registered." if not result.published else "",
    ])


if __name__ == "__main__":
    try:
        main()
    except ApiError as error:
        raise SystemExit(f"Zenodo or GitHub refused: {error}") from None
