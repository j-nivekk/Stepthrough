"""Coding schemes per run: which scheme a run uses, the tags its steps show, copies of runs and project files."""

from __future__ import annotations

import io
import json
import zipfile

from fastapi.testclient import TestClient

from app import coding, database, repository
from app.database import LOCAL_USER_ID
from app.models import RunSettings


def ok(response):
    assert response.status_code in (200, 204), response.text
    return response.json() if response.status_code == 200 else None


def a_recording(client: TestClient, video_factory, name: str = "Schemes") -> tuple[str, str]:
    project_id = ok(client.post("/projects", json={"name": name}))["id"]
    video = video_factory(f"{name.lower().replace(' ', '-')}.mp4", ["red", "blue", "green"], 0.6)
    recording_id = ok(
        client.post(
            "/recordings/import", data={"project_id": project_id}, files={"file": (video.name, video.read_bytes(), "video/mp4")}
        )
    )["id"]
    return project_id, recording_id


def a_run(client: TestClient, recording_id: str, steps: int = 2) -> tuple[str, list[str]]:
    run_id = ok(client.post(f"/recordings/{recording_id}/runs/manual"))["id"]
    step_ids = [
        ok(client.post(f"/runs/{run_id}/candidates/manual", json={"timestamp_ms": 300 + 600 * i}))["id"] for i in range(steps)
    ]
    return run_id, step_ids


def a_dimension(
    client: TestClient, project_id: str, name: str = "Type", tags: tuple[str, ...] = ("reel", "story")
) -> dict[str, str]:
    """A dimension in the project's first scheme, through today's route (it makes the scheme when there is none);
    returns its tag ids by name."""
    scheme = ok(
        client.post(f"/projects/{project_id}/coding-scheme/dimensions", json={"name": name, "multiple": True, "tags": list(tags)})
    )
    dimension = next(dim for dim in scheme["dimensions"] if dim["name"] == name)
    return {tag["name"]: tag["id"] for tag in dimension["tags"]}


def a_second_scheme(project_id: str, name: str = "Second") -> tuple[str, dict[str, str]]:
    """Another scheme of the project, with a dimension "Mood"; returns its id and the tag ids by name."""
    scheme_id = coding.create_scheme(project_id, name=name)["id"]
    scheme = coding.create_dimension(project_id, scheme_id=scheme_id, name="Mood", tags=["calm", "busy"])
    assert scheme["id"] == scheme_id
    return scheme_id, {tag["name"]: tag["id"] for tag in scheme["dimensions"][0]["tags"]}


def scheme_of(run_id: str) -> str | None:
    return repository.get_run(run_id)["coding_scheme_id"]


def shown_tags(client: TestClient, run_id: str) -> list[list[str]]:
    return [step["tags"] for step in ok(client.get(f"/runs/{run_id}"))["candidates"]]


def tag_names(client: TestClient, run_id: str) -> list[list[str]]:
    """The tags each step of the run shows, as "dimension: tag", in step order."""
    names = {
        tag["id"]: f"{dim['name']}: {tag['name']}"
        for dim in coding.get_scheme_for_run(run_id)["dimensions"]
        for tag in dim["tags"]
    }
    return [[names[tag_id] for tag_id in tags] for tags in shown_tags(client, run_id)]


def runs_of(project_id: str) -> list[str]:
    """Every run of the project, oldest recording first, each recording's runs as numbered."""
    run_ids = []
    for recording in sorted(repository.list_recordings(project_id), key=lambda row: row["created_at"]):
        runs = repository.list_runs(recording["id"])
        run_ids += [run["id"] for run in sorted(runs, key=lambda run: run["run_number"])]
    return run_ids


def download(client: TestClient, project_id: str) -> bytes:
    response = client.get(f"/projects/{project_id}/project-file")
    assert response.status_code == 200, response.text
    return response.content


def manifest_of(data: bytes) -> dict:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return json.loads(archive.read("project.json"))


def bring_in(client: TestClient, project_id: str, data: bytes) -> None:
    ok(client.post(f"/projects/{project_id}/project-file", files={"file": ("p.stepthrough.zip", data, "application/zip")}))


def new_project_from(client: TestClient, data: bytes) -> str:
    return ok(client.post("/projects/project-file", files={"file": ("p.stepthrough.zip", data, "application/zip")}))["id"]


def test_a_new_run_takes_the_projects_first_scheme(client: TestClient, video_factory) -> None:
    project_id, recording_id = a_recording(client, video_factory)
    early, _ = a_run(client, recording_id, steps=0)
    assert scheme_of(early) is None  # the project has no scheme yet
    assert repository.get_run(early)["coding_scheme_name"] is None

    # the project's first dimension makes its scheme, and the run that was there takes it
    a_dimension(client, project_id)
    schemes = coding.list_schemes(project_id)
    assert [scheme["name"] for scheme in schemes] == [coding.DEFAULT_SCHEME_NAME]
    first = schemes[0]["id"]
    assert scheme_of(early) == first
    assert repository.get_run(early)["coding_scheme_name"] == coding.DEFAULT_SCHEME_NAME
    with database.connect() as conn:
        assert coding.first_scheme_id(conn, project_id) == first

    later, _ = a_run(client, recording_id, steps=0)
    assert scheme_of(later) == first
    assert next(run for run in repository.list_runs(recording_id) if run["id"] == later)["coding_scheme_name"] == (
        coding.DEFAULT_SCHEME_NAME
    )

    # a second scheme changes nothing for new runs, unless one asks for it
    second, _tags = a_second_scheme(project_id)
    assert scheme_of(a_run(client, recording_id, steps=0)[0]) == first
    asked = repository.create_run(recording_id, RunSettings(), coding_scheme_id=second)
    assert (asked["coding_scheme_id"], asked["coding_scheme_name"]) == (second, "Second")

    # a scheme of another project is not taken: the run gets its own project's first
    elsewhere_project = ok(client.post("/projects", json={"name": "Elsewhere"}))["id"]
    elsewhere = coding.create_scheme(elsewhere_project, name="Elsewhere")["id"]
    assert repository.create_run(recording_id, RunSettings(), coding_scheme_id=elsewhere)["coding_scheme_id"] == first

    # a project still without a scheme gives its runs none
    _plain_project, plain_recording = a_recording(client, video_factory, "Plain")
    assert scheme_of(a_run(client, plain_recording, steps=0)[0]) is None


def test_a_scheme_made_first_gives_every_run_of_the_project_its_scheme(client: TestClient, video_factory) -> None:
    project_id, recording_id = a_recording(client, video_factory, "Made first")
    runs = [a_run(client, recording_id, steps=0)[0] for _ in range(2)]
    assert [scheme_of(run_id) for run_id in runs] == [None, None]

    scheme_id = coding.create_scheme(project_id, name="Platform features")["id"]
    assert [scheme_of(run_id) for run_id in runs] == [scheme_id, scheme_id]
    assert [scheme["run_count"] for scheme in coding.list_schemes(project_id)] == [2]


def test_a_copied_run_keeps_its_sources_scheme(client: TestClient, video_factory) -> None:
    project_id, recording_id = a_recording(client, video_factory, "Copies")
    run_id, (s1, s2) = a_run(client, recording_id)
    first_tags = a_dimension(client, project_id)
    first = scheme_of(run_id)
    ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [first_tags["reel"]]}))

    copy = ok(client.post(f"/runs/{run_id}/duplicate"))["id"]
    assert scheme_of(copy) == first
    assert shown_tags(client, copy) == [[first_tags["reel"]], []]

    # a run on a scheme that is not the project's first: the copy stays on that one, hidden tags and all
    second, second_tags = a_second_scheme(project_id)
    coding.switch_run_scheme(project_id, run_id, second)
    coding.apply_step_tags(project_id, run_id, candidate_ids=[s2], add=[second_tags["calm"]], remove=[], user_id=LOCAL_USER_ID)
    copy = ok(client.post(f"/runs/{run_id}/duplicate"))["id"]
    assert scheme_of(copy) == second
    assert repository.get_run(copy)["coding_scheme_name"] == "Second"
    assert shown_tags(client, copy) == [[], [second_tags["calm"]]]
    coding.switch_run_scheme(project_id, copy, first)
    assert shown_tags(client, copy) == [[first_tags["reel"]], []]


def test_steps_show_only_the_tags_of_their_runs_scheme(client: TestClient, video_factory) -> None:
    project_id, recording_id = a_recording(client, video_factory, "Switch")
    run_id, (s1, s2) = a_run(client, recording_id)
    other_run, (o1, _o2) = a_run(client, recording_id)
    first_tags = a_dimension(client, project_id)
    first = scheme_of(run_id)
    ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1, s2], "add": [first_tags["reel"]]}))
    ok(client.post(f"/runs/{other_run}/tags", json={"candidate_ids": [o1], "add": [first_tags["story"]]}))
    second, second_tags = a_second_scheme(project_id)
    calm = second_tags["calm"]

    coding.switch_run_scheme(project_id, run_id, second)
    assert scheme_of(run_id) == second and repository.get_run(run_id)["coding_scheme_name"] == "Second"
    assert [step["tags"] for step in repository.list_candidates(run_id)] == [[], []]
    assert repository.get_candidate(s1)["tags"] == []
    assert shown_tags(client, run_id) == [[], []]
    with database.connect() as conn:  # hidden, not gone
        assert conn.execute("SELECT COUNT(*) FROM step_tags WHERE step_id IN (?, ?)", (s1, s2)).fetchone()[0] == 2
    assert shown_tags(client, other_run)[0] == [first_tags["story"]]  # still on the first scheme

    coding.apply_step_tags(project_id, run_id, candidate_ids=[s1], add=[calm], remove=[], user_id=LOCAL_USER_ID)
    assert repository.get_candidate(s1)["tags"] == [calm]
    assert shown_tags(client, run_id) == [[calm], []]
    # a step changed through its own route answers with the tags of its run's scheme too
    assert ok(client.patch(f"/candidates/{s1}", json={"title": "home"}))["tags"] == [calm]

    coding.switch_run_scheme(project_id, run_id, first)
    assert shown_tags(client, run_id) == [[first_tags["reel"]], [first_tags["reel"]]]
    assert repository.get_candidate(s1)["tags"] == [first_tags["reel"]]

    # the plain setter moves the run as it is, as review-from does
    repository.set_run_coding_scheme(run_id, second)
    assert scheme_of(run_id) == second
    assert shown_tags(client, run_id) == [[calm], []]


def test_a_project_file_keeps_every_tag_and_puts_every_run_on_a_scheme(client: TestClient, video_factory) -> None:
    project_id, recording_id = a_recording(client, video_factory, "Source")
    run_a, (a1, a2) = a_run(client, recording_id)
    run_b, (b1, _b2) = a_run(client, recording_id)
    tags = a_dimension(client, project_id)
    gesture = a_dimension(client, project_id, "Gesture", ("tap", "swipe"))
    ok(client.post(f"/runs/{run_a}/tags", json={"candidate_ids": [a1], "add": [tags["reel"], tags["story"], gesture["tap"]]}))
    ok(client.post(f"/runs/{run_a}/tags", json={"candidate_ids": [a2], "add": [gesture["swipe"]]}))
    ok(client.post(f"/runs/{run_b}/tags", json={"candidate_ids": [b1], "add": [tags["story"]]}))
    expected = [tag_names(client, run_a), tag_names(client, run_b)]
    assert expected == [[["Type: reel", "Type: story", "Gesture: tap"], ["Gesture: swipe"]], [["Type: story"], []]]

    data = download(client, project_id)
    manifest = manifest_of(data)
    assert manifest["format_version"] == 2  # still today's format
    assert [dim["name"] for dim in manifest["coding_scheme"]] == ["Type", "Gesture"]

    # into a new project: the file's scheme becomes its first, and every run uses it
    fresh = new_project_from(client, data)
    [fresh_scheme] = coding.list_schemes(fresh)
    assert fresh_scheme["name"] == coding.DEFAULT_SCHEME_NAME and fresh_scheme["run_count"] == 2
    fresh_runs = runs_of(fresh)
    assert [scheme_of(run_id) for run_id in fresh_runs] == [fresh_scheme["id"]] * 2
    assert [tag_names(client, run_id) for run_id in fresh_runs] == expected

    # into a project with schemes of its own: the file joins its first one, matching dimensions by name there only
    target, target_recording = a_recording(client, video_factory, "Target")
    own_run, (own_step, _) = a_run(client, target_recording)
    own_tags = a_dimension(client, target, "TYPE", ("REEL",))
    ok(client.post(f"/runs/{own_run}/tags", json={"candidate_ids": [own_step], "add": [own_tags["REEL"]]}))
    target_first = scheme_of(own_run)
    elsewhere = coding.create_scheme(target, name="Elsewhere")["id"]
    coding.create_dimension(target, scheme_id=elsewhere, name="Type", tags=["reel"])
    bring_in(client, target, data)

    merged = coding.get_scheme(target)
    assert merged["id"] == target_first
    assert [(dim["name"], [tag["name"] for tag in dim["tags"]]) for dim in merged["dimensions"]] == [
        ("TYPE", ["REEL", "story"]),
        ("Gesture", ["tap", "swipe"]),
    ]
    other = coding.get_scheme(target, scheme_id=elsewhere)
    assert [(dim["name"], [tag["name"] for tag in dim["tags"]]) for dim in other["dimensions"]] == [("Type", ["reel"])]
    target_runs = runs_of(target)
    assert len(target_runs) == 3 and target_runs[0] == own_run
    assert [scheme_of(run_id) for run_id in target_runs] == [target_first] * 3
    assert tag_names(client, own_run) == [["TYPE: REEL"], []]
    assert [tag_names(client, run_id) for run_id in target_runs[1:]] == [
        [["TYPE: REEL", "TYPE: story", "Gesture: tap"], ["Gesture: swipe"]],
        [["TYPE: story"], []],
    ]
    with database.connect() as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM tag_dimensions WHERE project_id = ? AND scheme_id IS NULL", (target,)
        ).fetchone()[0] == 0


def test_a_project_file_without_a_scheme_puts_its_runs_on_the_projects_first(client: TestClient, video_factory) -> None:
    plain, plain_recording = a_recording(client, video_factory, "Plain source")
    a_run(client, plain_recording, steps=1)
    data = download(client, plain)
    assert manifest_of(data)["format_version"] == 1

    # a project without a scheme: none for the runs, and none made
    fresh = new_project_from(client, data)
    assert coding.list_schemes(fresh) == []
    assert [scheme_of(run_id) for run_id in runs_of(fresh)] == [None]

    # a project with one: its first
    target, _recording = a_recording(client, video_factory, "Coded target")
    a_dimension(client, target)
    first = coding.list_schemes(target)[0]["id"]
    coding.create_scheme(target, name="Later")
    bring_in(client, target, data)
    assert [scheme_of(run_id) for run_id in runs_of(target)] == [first]


def test_a_project_file_holds_the_first_schemes_tags_of_a_run_on_another(client: TestClient, video_factory) -> None:
    """Format 2 has one scheme: a run on another scheme takes its tags in the first one along (hidden at home), and
    shows them after the import, where every run is on that scheme; its tags of the other scheme stay behind."""
    project_id, recording_id = a_recording(client, video_factory, "Two schemes")
    run_id, (s1, s2) = a_run(client, recording_id)
    tags = a_dimension(client, project_id)
    ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tags["reel"]]}))
    second, second_tags = a_second_scheme(project_id)
    coding.switch_run_scheme(project_id, run_id, second)
    coding.apply_step_tags(project_id, run_id, candidate_ids=[s2], add=[second_tags["busy"]], remove=[], user_id=LOCAL_USER_ID)

    manifest = manifest_of(data := download(client, project_id))
    assert [dim["name"] for dim in manifest["coding_scheme"]] == ["Type"]
    assert [step["tags"] for step in manifest["recordings"][0]["runs"][0]["steps"]] == [[tags["reel"]], []]

    fresh = new_project_from(client, data)
    [fresh_run] = runs_of(fresh)
    assert tag_names(client, fresh_run) == [["Type: reel"], []]
