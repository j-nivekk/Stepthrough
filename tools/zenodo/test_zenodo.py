"""Tests for the Zenodo tools, against a fake Zenodo that follows its documented deposit API. No network needed.

    python3 -m unittest discover -s tools/zenodo -p 'test_*.py' -v
"""

from __future__ import annotations

import datetime as dt
import hashlib
import io
import json
import re
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.parse
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import deposit as dep  # noqa: E402
from make_archive import build_archive  # noqa: E402

TOKEN = "test-token"
TODAY = dt.date(2026, 12, 12)
NOW = dt.datetime(2026, 12, 12, 1, 0, tzinfo=dt.timezone.utc)
JUST_NOW = "2026-12-12T00:59:30.123456+00:00"


class FakeZenodo:
    """Just enough of zenodo.org/api: records, new versions, drafts, files, bucket uploads and publishing."""

    def __init__(self, latest_version="1.5.2", open_draft=None, bad_checksum=False, other_drafts=False,
                 can_list=True):
        self.records = {100: {"version": "1.5.0"}, 200: {"version": latest_version}}
        self.latest = 200
        self.drafts: dict[int, dict] = {}
        self.calls: list[tuple[str, str]] = []
        self.bad_checksum = bad_checksum
        self.can_list = can_list
        # a draft of another record of the same account, which must be left alone
        self.foreign = {"id": 900, "conceptrecid": "999", "submitted": False} if other_drafts else None
        if open_draft:  # (version or None, when it was opened)
            self._open_draft(*open_draft)
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _send(self, status, payload=None, headers=None):
                body = b"" if payload is None else json.dumps(payload).encode()
                self.send_response(status)
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _handle(self):
                length = int(self.headers.get("Content-Length") or 0)
                data = self.rfile.read(length) if length else b""
                fake.calls.append((self.command, self.path))
                if self.headers.get("Authorization") != f"Bearer {TOKEN}":
                    return self._send(401, {"message": "no token"})
                status, payload, headers = fake.route(self.command, self.path, data, self.headers)
                return self._send(status, payload, headers)

            do_GET = do_POST = do_PUT = do_DELETE = _handle

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}/api"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def _open_draft(self, version=None, created=JUST_NOW):
        # Like Zenodo, a new version starts without a version and a date, and with the previous version's files.
        draft_id = 300 + len(self.drafts)
        metadata = {
            "title": "Stepthrough", "upload_type": "software", "description": "<p>old note</p>",
            "creators": [{"name": "Jin"}], "doi": "10.5281/zenodo.200",
            "relations": {"version": [{"index": 1, "is_last": False}]},
        }
        if version:
            metadata["version"] = version
        self.drafts[draft_id] = {
            "metadata": metadata,
            "created": created,
            "files": {"old.zip": b"old bytes"},
            "submitted": False,
            "bucket": f"bucket-{draft_id}",
        }
        return draft_id

    def _deposition(self, draft_id):
        draft = self.drafts[draft_id]
        return {
            "id": draft_id,
            "conceptrecid": "100",
            "created": draft["created"],
            "submitted": draft["submitted"],
            "doi": draft["metadata"].get("prereserve_doi", {}).get("doi") if draft["submitted"] else "",
            "metadata": draft["metadata"],
            "links": {
                "bucket": f"{self.base}/files/{draft['bucket']}",
                "html": f"http://zenodo.test/deposit/{draft_id}",
                "latest_draft": f"{self.base}/deposit/depositions/{draft_id}",
                "latest_draft_html": f"http://zenodo.test/deposit/{draft_id}",
            },
        }

    def route(self, method, path, data, headers):
        if m := re.fullmatch(r"/api/records/(\d+)/versions/latest", path):
            return 302, None, {"Location": f"{self.base}/records/{self.latest}"}
        if m := re.fullmatch(r"/api/records/(\d+)", path):
            record = int(m[1])
            return 200, {"id": record, "conceptrecid": "100", "metadata": self.records[record]}, None
        if path.startswith("/api/deposit/depositions?"):
            if not self.can_list:
                return 500, {"message": "listing is down"}, None
            query = dict(item.split("=", 1) for item in path.split("?", 1)[1].split("&"))
            listed = [self._deposition(i) for i, d in self.drafts.items() if not d["submitted"]]
            if self.foreign:
                listed.insert(0, self.foreign)
            if query.get("status") != "draft":
                listed += [{"id": i, "conceptrecid": "100", "submitted": True} for i in self.records]
            return 200, listed, None
        if m := re.fullmatch(r"/api/deposit/depositions/(\d+)/actions/newversion", path):
            if int(m[1]) != self.latest:
                return 400, {"message": "not the latest version"}, None
            if any(not d["submitted"] for d in self.drafts.values()):  # as Zenodo does, instead of handing it back
                return 400, {"message": "A validation error occurred.", "errors": [
                    {"field": "files.enabled", "messages": ["Please remove all files first."]}]}, None
            draft_id = self._open_draft()
            return 201, {"id": self.latest, "links": {"latest_draft": f"{self.base}/deposit/depositions/{draft_id}"}}, None
        if m := re.fullmatch(r"/api/deposit/depositions/(\d+)", path):
            draft_id = int(m[1])
            if method == "GET":
                return 200, self._deposition(draft_id), None
            body = json.loads(data)
            metadata = body["metadata"]
            missing = [k for k in ("title", "upload_type", "description", "creators") if not metadata.get(k)]
            if missing:
                return 400, {"message": "Validation error", "errors": [{"field": k, "message": "required"} for k in missing]}, None
            if "relations" in metadata:
                return 400, {"message": "Validation error", "errors": [{"field": "relations", "message": "read-only"}]}, None
            if metadata.get("prereserve_doi") is True:
                metadata["prereserve_doi"] = {"doi": f"10.5072/zenodo.{draft_id}", "recid": draft_id}
            self.drafts[draft_id]["metadata"] = metadata
            return 200, self._deposition(draft_id), None
        if m := re.fullmatch(r"/api/deposit/depositions/(\d+)/files", path):
            files = self.drafts[int(m[1])]["files"]
            return 200, [{"id": f"id-{name}", "filename": name} for name in files], None
        if m := re.fullmatch(r"/api/deposit/depositions/(\d+)/files/id-(.+)", path):
            del self.drafts[int(m[1])]["files"][m[2]]
            return 204, None, None
        if m := re.fullmatch(r"/api/files/bucket-(\d+)/(.+)", path):
            if headers.get("Content-Type") != "application/octet-stream":
                return 415, {"message": "wrong content type"}, None
            self.drafts[int(m[1])]["files"][m[2]] = data
            md5 = "0" * 32 if self.bad_checksum else hashlib.md5(data).hexdigest()
            return 201, {"key": m[2], "size": len(data), "checksum": f"md5:{md5}"}, None
        if m := re.fullmatch(r"/api/deposit/depositions/(\d+)/actions/publish", path):
            draft_id = int(m[1])
            self.drafts[draft_id]["submitted"] = True
            self.records[draft_id] = {"version": self.drafts[draft_id]["metadata"]["version"]}
            self.latest = draft_id
            return 202, self._deposition(draft_id), None
        return 404, {"message": f"no route {method} {path}"}, None


def make_repo(root: Path) -> Path:
    repo = root / "repo"
    repo.mkdir()

    def git(*args):
        subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)

    git("init", "-q")
    git("config", "user.name", "Test")
    git("config", "user.email", "test@example.invalid")
    (repo / "README.md").write_text("hello\n")
    (repo / "tool.sh").write_text("#!/bin/sh\necho hi\n")
    (repo / "tool.sh").chmod(0o755)
    git("add", ".")
    git("commit", "-q", "-m", "first")
    git("tag", "v1.5.5")
    return repo


class ArchiveTests(unittest.TestCase):
    def test_same_tag_and_options_give_the_same_bytes_with_a_checked_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = make_repo(Path(tmp))
            validation = {"release_build": "https://example.invalid/run/1"}
            one = build_archive(repo, "v1.5.5", Path(tmp) / "a", prepared_on=TODAY, validation=validation,
                                doi="10.5072/zenodo.301")
            two = build_archive(repo, "v1.5.5", Path(tmp) / "b", prepared_on=TODAY, validation=validation,
                                doi="10.5072/zenodo.301")
            self.assertEqual(one.sha256, two.sha256)
            self.assertEqual(one.name, "stepthrough-1.5.5-source.zip")
            with zipfile.ZipFile(io.BytesIO(one.path.read_bytes())) as archive:
                names = archive.namelist()
                self.assertEqual(names, sorted(names, key=str.encode))
                self.assertTrue(all(name.startswith("Stepthrough-1.5.5/") for name in names))
                info = json.loads(archive.read("Stepthrough-1.5.5/ARCHIVE_INFO.json"))
                self.assertEqual(info["doi"], "10.5072/zenodo.301")
                self.assertEqual(info["validation_before_packaging"], validation)
                self.assertEqual(info["source_file_count"], 2)
                for line in archive.read("Stepthrough-1.5.5/SHA256SUMS").decode().splitlines():
                    digest, path = line.split("  ", 1)
                    self.assertEqual(hashlib.sha256(archive.read(f"Stepthrough-1.5.5/{path}")).hexdigest(), digest)
                mode = archive.getinfo("Stepthrough-1.5.5/tool.sh").external_attr >> 16
                self.assertEqual(mode & 0o777, 0o755)
            self.assertEqual((Path(tmp) / "a" / f"{one.name}.sha256").read_text(), f"{one.sha256}  {one.name}\n")

    def test_without_a_doi_the_archive_names_none(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = make_repo(Path(tmp))
            archive = build_archive(repo, "v1.5.5", Path(tmp), prepared_on=TODAY, validation={})
            with zipfile.ZipFile(archive.path) as z:
                self.assertNotIn("doi", json.loads(z.read("Stepthrough-1.5.5/ARCHIVE_INFO.json")))


class DepositTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = make_repo(Path(self.tmp.name))
        self.built_with: list = []
        self.said: list[str] = []

    def tearDown(self):
        self.tmp.cleanup()

    def build(self, doi):
        self.built_with.append(doi)
        return build_archive(self.repo, "v1.5.5", Path(self.tmp.name) / "out", prepared_on=TODAY,
                             validation={}, doi=doi)

    def run_deposit(self, fake, publish=False, version="1.5.5"):
        return dep.deposit(dep.Api(fake.base, TOKEN), record="100", version=version, build=self.build,
                           note="<p>note</p>", today=TODAY, publish=publish, say=self.said.append, now=NOW)

    def test_a_draft_of_the_new_version_with_its_doi_inside_and_only_the_new_file(self):
        fake = FakeZenodo()
        try:
            result = self.run_deposit(fake)
        finally:
            fake.close()
        draft = fake.drafts[result.draft_id]
        self.assertFalse(result.published)
        self.assertFalse(draft["submitted"])
        self.assertEqual(result.doi, f"10.5072/zenodo.{result.draft_id}")
        self.assertEqual(self.built_with, [result.doi])
        self.assertEqual(draft["metadata"]["version"], "1.5.5")
        self.assertEqual(draft["metadata"]["publication_date"], "2026-12-12")
        self.assertEqual(draft["metadata"]["description"], "<p>note</p>")
        self.assertNotIn("doi", draft["metadata"], "the previous version's DOI must not be sent back")
        self.assertEqual(list(draft["files"]), ["stepthrough-1.5.5-source.zip"])
        self.assertEqual(draft["files"]["stepthrough-1.5.5-source.zip"], result.archive.path.read_bytes())
        self.assertNotIn(("POST", f"/api/deposit/depositions/{result.draft_id}/actions/publish"), fake.calls)
        self.assertEqual(result.url, f"http://zenodo.test/deposit/{result.draft_id}")

    def test_publishes_only_when_asked(self):
        fake = FakeZenodo()
        try:
            result = self.run_deposit(fake, publish=True)
        finally:
            fake.close()
        self.assertTrue(result.published)
        self.assertTrue(fake.drafts[result.draft_id]["submitted"])
        self.assertEqual(fake.records[fake.latest]["version"], "1.5.5")

    def test_a_second_run_carries_on_with_its_own_draft(self):
        fake = FakeZenodo()
        try:
            first = self.run_deposit(fake)
            second = self.run_deposit(fake)
        finally:
            fake.close()
        self.assertEqual(first.draft_id, second.draft_id)
        self.assertEqual(first.doi, second.doi)
        self.assertEqual(list(fake.drafts[second.draft_id]["files"]), ["stepthrough-1.5.5-source.zip"])

    def test_stops_when_the_version_is_already_published(self):
        fake = FakeZenodo(latest_version="1.5.5")
        try:
            with self.assertRaises(dep.Stop):
                self.run_deposit(fake)
        finally:
            fake.close()
        self.assertFalse(any("newversion" in path for _method, path in fake.calls))
        self.assertEqual(self.built_with, [])

    def test_leaves_a_draft_of_another_version_alone(self):
        fake = FakeZenodo(open_draft=("1.5.3", JUST_NOW))
        try:
            with self.assertRaises(dep.Stop):
                self.run_deposit(fake)
        finally:
            fake.close()
        draft = next(iter(fake.drafts.values()))
        self.assertEqual(draft["metadata"]["version"], "1.5.3")
        self.assertEqual(list(draft["files"]), ["old.zip"])
        self.assertFalse(any(method == "PUT" for method, _path in fake.calls))

    def test_an_open_draft_is_found_and_other_records_drafts_are_left_alone(self):
        fake = FakeZenodo(open_draft=(None, JUST_NOW), other_drafts=True)
        try:
            result = self.run_deposit(fake)
        finally:
            fake.close()
        self.assertEqual(result.draft_id, 300)
        self.assertFalse(any("newversion" in path for _method, path in fake.calls))
        self.assertFalse(any("/900" in path for _method, path in fake.calls))

    def test_without_the_list_of_drafts_it_opens_a_new_version(self):
        fake = FakeZenodo(can_list=False)
        try:
            result = self.run_deposit(fake)
        finally:
            fake.close()
        self.assertEqual(fake.drafts[result.draft_id]["metadata"]["version"], "1.5.5")
        self.assertTrue(any("could not list the open drafts" in line for line in self.said))

    def test_a_draft_left_without_a_version_for_days_is_left_alone(self):
        fake = FakeZenodo(open_draft=(None, "2026-12-01T09:00:00+00:00"))
        try:
            with self.assertRaises(dep.Stop) as caught:
                self.run_deposit(fake)
        finally:
            fake.close()
        self.assertIn("2026-12-01", str(caught.exception))
        self.assertFalse(any(method == "PUT" for method, _path in fake.calls))

    def test_a_fresh_draft_without_a_version_is_the_one_just_opened(self):
        fake = FakeZenodo(open_draft=(None, JUST_NOW))
        try:
            result = self.run_deposit(fake)
        finally:
            fake.close()
        self.assertEqual(result.draft_id, 300)
        self.assertEqual(fake.drafts[300]["metadata"]["version"], "1.5.5")

    def test_a_file_zenodo_did_not_receive_whole_stops_before_publishing(self):
        fake = FakeZenodo(bad_checksum=True)
        try:
            with self.assertRaises(dep.ApiError):
                self.run_deposit(fake, publish=True)
        finally:
            fake.close()
        self.assertFalse(any(path.endswith("/actions/publish") for _method, path in fake.calls))

    def test_a_refusal_names_zenodos_reason_and_never_the_token(self):
        fake = FakeZenodo()
        try:
            api = dep.Api(fake.base, "wrong-token")
            with self.assertRaises(dep.ApiError) as caught:
                api.call("GET", "records/100/versions/latest")
        finally:
            fake.close()
        self.assertIn("401 no token", str(caught.exception))
        self.assertNotIn("wrong-token", str(caught.exception))


class NoteAndLogTests(unittest.TestCase):
    BODY = (
        "Stepthrough 1.5.5 keeps the workspace open while you pick videos and runs, gives the start screens an "
        "animated ASCII backdrop, and puts the **Stepthrough logo** in the [navigator](https://example.invalid).\n\n"
        "## For researchers\n\n- **The workspace stays open:** ...\n"
    )

    def test_the_note_starts_from_the_release_notes_first_sentence(self):
        note = dep.version_note("1.5.5", self.BODY)
        self.assertTrue(note.startswith("<p>Version 1.5.5 keeps the workspace open"))
        self.assertIn("puts the Stepthrough logo in the navigator.", note)
        self.assertIn("README_IF_DOWNLOADED_FROM_ZENODO.md", note)
        self.assertNotIn("**", note)
        self.assertNotIn("For researchers", note)
        self.assertTrue(note.endswith("archived version.</p>"))

    def test_a_note_given_by_hand_replaces_it_and_is_escaped(self):
        self.assertEqual(dep.version_note("1.5.5", self.BODY, "Fixes <b> & more"), "<p>Fixes &lt;b&gt; &amp; more</p>")

    def test_without_release_notes_the_note_still_says_what_it_is(self):
        self.assertTrue(dep.version_note("1.5.5", "").startswith("<p>Version 1.5.5 of Stepthrough. This deposit"))

    def test_test_results_are_read_from_the_release_build_log(self):
        log = (
            "2026-12-11T23:49:01.1Z #28 1.105 # tests 163\n"
            "2026-12-11T23:49:01.1Z #28 1.105 # pass 163\n"
            "2026-12-11T23:49:01.1Z #28 1.105 # fail 0\n"
            "2026-12-11T23:53:40.2Z 421 passed, 3 skipped, 4 warnings in 254.39s (0:04:14)\n"
            "2026-12-11T23:55:02.9Z all checks passed\n"
        )
        found = dep.parse_test_log(log)
        self.assertEqual(found, {
            "backend_docker": {"passed": 421, "skipped": 3},
            "frontend_tests": {"passed": 163},
            "smoke_test": "passed",
        })
        validation = dep.validation_from("https://example.invalid/run/9", found, "v1.5.5")
        self.assertEqual(validation["release_build"], "https://example.invalid/run/9")
        self.assertIn("(421 passed, 3 skipped)", validation["notes"])
        self.assertIn("smoke test", validation["notes"])

    def test_a_log_without_results_still_records_the_build(self):
        self.assertEqual(dep.parse_test_log("nothing here\n"), {})
        validation = dep.validation_from("https://example.invalid/run/9", {}, "v1.5.5")
        self.assertEqual(validation["notes"],
                         "The linked workflow records, for v1.5.5, the publication of the multi-architecture release images.")

    def test_only_a_passing_build_of_the_tagged_commit_counts(self):
        runs = [
            {"id": 1, "head_sha": "abc", "conclusion": "failure", "run_started_at": "2026-12-11T23:00:00Z"},
            {"id": 2, "head_sha": "abc", "conclusion": "success", "run_started_at": "2026-12-11T23:10:00Z"},
            {"id": 3, "head_sha": "def", "conclusion": "success", "run_started_at": "2026-12-11T23:20:00Z"},
            {"id": 4, "head_sha": "abc", "conclusion": "success", "run_started_at": "2026-12-11T23:30:00Z"},
        ]
        self.assertEqual(dep.pick_release_run(runs, "abc")["id"], 4)
        self.assertIsNone(dep.pick_release_run(runs[:1], "abc"))


class ReleaseTestsTests(unittest.TestCase):
    """Where the test results come from: the release build, or main's build of the same commit."""

    LOG = "x 583 passed, 4 skipped, 4 warnings in 250.16s (0:04:10)\nx all checks passed\n"

    def validation(self, builds: dict[str, list[dict]]) -> dict:
        """``builds``: for each branch or tag its runs, each with the conclusion of its test job."""
        github = dep.GitHub("someone/something", None)
        runs = {run["id"]: run for found in builds.values() for run in found}

        def call(method, path, **_):
            if "/workflows/" in path:
                query = dict(urllib.parse.parse_qsl(path.partition("?")[2]))
                self.assertEqual((query["event"], query["head_sha"]), ("push", "abc"))
                return {"workflow_runs": builds.get(query["branch"], [])}
            number = int(path.split("/")[-2])
            if path.endswith("/logs"):
                return {"location": f"https://logs.invalid/{number}"}
            return {"jobs": [{"id": number, "name": dep.RELEASE_TEST_JOB, "conclusion": runs[number]["tests"]}]}

        with mock.patch.object(dep.Api, "call", lambda api, method, path, **options:
                               self.LOG if path.startswith("https://logs.invalid/") else call(method, path, **options)):
            return github.validation("v1.5.11", "abc")

    @staticmethod
    def run_of(number: int, tests: str, conclusion: str = "success") -> dict:
        return {"id": number, "head_sha": "abc", "conclusion": conclusion, "tests": tests,
                "html_url": f"https://example.invalid/run/{number}"}

    def test_from_the_release_build_when_it_ran_them(self):
        found = self.validation({"v1.5.11": [self.run_of(1, "success")], "main": [self.run_of(2, "success")]})
        self.assertEqual(found["release_build"], "https://example.invalid/run/1")
        self.assertEqual(found["backend_docker"], {"passed": 583, "skipped": 4})
        self.assertNotIn("tests", found)
        self.assertIn("The linked workflow records", found["notes"])

    def test_from_mains_build_when_the_release_build_relied_on_it(self):
        found = self.validation({"v1.5.11": [self.run_of(1, "skipped")], "main": [self.run_of(2, "success")]})
        self.assertEqual(found["release_build"], "https://example.invalid/run/1")
        self.assertEqual(found["tests"], "https://example.invalid/run/2")
        self.assertEqual(found["backend_docker"], {"passed": 583, "skipped": 4})
        self.assertIn("The linked workflows record", found["notes"])

    def test_without_either_only_the_release_build_is_named(self):
        for main in ([], [self.run_of(2, "success", "failure")]):
            found = self.validation({"v1.5.11": [self.run_of(1, "skipped")], "main": main})
            self.assertEqual(sorted(found), ["notes", "release_build"])


if __name__ == "__main__":
    unittest.main()
