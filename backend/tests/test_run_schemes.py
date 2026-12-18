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
    assert manifest["format_version"] == 2  # one scheme, so a file servers before 1.5.12 still read
    assert [dim["name"] for dim in manifest["coding_scheme"]] == ["Type", "Gesture"]

    # into a new project: the file's scheme becomes its first, and every run uses it
    fresh = new_project_from(client, data)
    [fresh_scheme] = coding.list_schemes(fresh)
    assert fresh_scheme["name"] == coding.DEFAULT_SCHEME_NAME and fresh_scheme["run_count"] == 2
    fresh_runs = runs_of(fresh)
    assert [scheme_of(run_id) for run_id in fresh_runs] == [fresh_scheme["id"]] * 2
    assert [tag_names(client, run_id) for run_id in fresh_runs] == expected

    # into a project with schemes of its own: the file joins its scheme of the same name (Coding scheme, its first
    # here), matching dimensions by name there only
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


def scheme_shapes(project_id: str) -> list[tuple[str, list[tuple[str, list[str]]]]]:
    """Each scheme of the project with its dimensions and their tags, by name."""
    return [
        (scheme["name"], [(dim["name"], [tag["name"] for tag in dim["tags"]]) for dim in scheme["dimensions"]])
        for scheme in coding.get_schemes(project_id)
    ]


def with_manifest(data: bytes, change) -> bytes:
    """The project file with its project.json changed by ``change`` (the other files stay as they are)."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as source, zipfile.ZipFile(out, "w") as target:
        for info in source.infolist():
            if info.filename == "project.json":
                manifest = json.loads(source.read(info))
                change(manifest)
                target.writestr("project.json", json.dumps(manifest))
            else:
                target.writestr(info, source.read(info))
    return out.getvalue()


def test_a_project_file_with_several_schemes_keeps_each_runs_scheme_and_its_hidden_tags(
    client: TestClient, video_factory
) -> None:
    """Format 3 holds every scheme, each run's scheme, and the tags steps have in a scheme their run no longer uses,
    which stay out of sight after the import as they do at home."""
    project_id, recording_id = a_recording(client, video_factory, "Two schemes")
    run_id, (s1, s2) = a_run(client, recording_id)
    stays, _ = a_run(client, recording_id)
    tags = a_dimension(client, project_id)
    first = coding.list_schemes(project_id)[0]["id"]
    ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tags["reel"]]}))
    second, second_tags = a_second_scheme(project_id)
    coding.update_scheme(project_id, second, description="a second look")
    coding.switch_run_scheme(project_id, run_id, second)
    coding.apply_step_tags(project_id, run_id, candidate_ids=[s2], add=[second_tags["busy"]], remove=[], user_id=LOCAL_USER_ID)

    manifest = manifest_of(data := download(client, project_id))
    assert manifest["format_version"] == 3
    assert "coding_scheme" not in manifest and "coding_scheme_name" not in manifest
    assert [
        (scheme["id"], scheme["name"], scheme["description"], [dim["name"] for dim in scheme["dimensions"]])
        for scheme in manifest["coding_schemes"]
    ] == [(first, coding.DEFAULT_SCHEME_NAME, None, ["Type"]), (second, "Second", "a second look", ["Mood"])]
    runs = manifest["recordings"][0]["runs"]
    assert [run["coding_scheme"] for run in runs] == [second, first]
    assert [step["tags"] for step in runs[0]["steps"]] == [[tags["reel"]], [second_tags["busy"]]]

    # into a new project: the same schemes, each run on its own, and the hidden tags still hidden
    fresh = new_project_from(client, data)
    fresh_schemes = coding.list_schemes(fresh)
    assert [(scheme["name"], scheme["description"], scheme["run_count"]) for scheme in fresh_schemes] == [
        (coding.DEFAULT_SCHEME_NAME, None, 1),
        ("Second", "a second look", 1),
    ]
    fresh_run, fresh_stays = runs_of(fresh)
    assert [scheme_of(fresh_run), scheme_of(fresh_stays)] == [fresh_schemes[1]["id"], fresh_schemes[0]["id"]]
    assert tag_names(client, fresh_run) == [[], ["Mood: busy"]]
    assert [(hidden["scheme_name"], hidden["step_count"]) for hidden in coding.hidden_tags(fresh_run)] == [
        (coding.DEFAULT_SCHEME_NAME, 1)
    ]
    coding.switch_run_scheme(fresh, fresh_run, fresh_schemes[0]["id"])
    assert tag_names(client, fresh_run) == [["Type: reel"], []]

    # into a project with schemes of its own: a scheme of the same name, case ignored, takes in the file's
    # dimensions and tags by name, and the runs use it
    target, target_recording = a_recording(client, video_factory, "Target")
    own_run, _ = a_run(client, target_recording)
    a_dimension(client, target, "Gesture", ("tap",))
    target_first = scheme_of(own_run)
    own_second = coding.create_scheme(target, name="SECOND")["id"]
    coding.create_dimension(target, scheme_id=own_second, name="mood", tags=["Busy"])
    bring_in(client, target, data)
    assert scheme_shapes(target) == [
        (coding.DEFAULT_SCHEME_NAME, [("Gesture", ["tap"]), ("Type", ["reel", "story"])]),
        ("SECOND", [("mood", ["Busy", "calm"])]),
    ]
    assert coding.get_scheme(target, scheme_id=own_second)["description"] is None  # its own stays
    own, brought, brought_stays = runs_of(target)
    assert [scheme_of(own), scheme_of(brought), scheme_of(brought_stays)] == [target_first, own_second, target_first]
    assert tag_names(client, brought) == [[], ["mood: Busy"]]

    # a scheme the project has no name for is added at the end of its list
    other, _recording = a_recording(client, video_factory, "Other")
    a_dimension(client, other, "Type", ("reel",))
    coding.update_scheme(other, coding.list_schemes(other)[0]["id"], name="Renamed")
    bring_in(client, other, data)
    assert [name for name, _dims in scheme_shapes(other)] == ["Renamed", coding.DEFAULT_SCHEME_NAME, "Second"]
    assert scheme_shapes(other)[0] == ("Renamed", [("Type", ["reel"])])


def test_a_project_file_with_one_scheme_stays_format_2_and_keeps_its_name(client: TestClient, video_factory) -> None:
    """Servers before 1.5.12 read a format 2 file as they always have and pass over the scheme's name; 1.5.12 keeps
    it. A format 2 file from before 1.5.12 has no name, and its scheme counts as Coding scheme."""
    project_id, recording_id = a_recording(client, video_factory, "One scheme")
    run_id, (s1, _s2) = a_run(client, recording_id)
    tags = a_dimension(client, project_id)
    scheme_id = coding.list_schemes(project_id)[0]["id"]
    coding.update_scheme(project_id, scheme_id, name="Feed codes", description="for the feed study")
    ok(client.post(f"/runs/{run_id}/tags", json={"candidate_ids": [s1], "add": [tags["reel"]]}))

    manifest = manifest_of(data := download(client, project_id))
    assert manifest["format_version"] == 2
    assert (manifest["coding_scheme_name"], manifest["coding_scheme_description"]) == ("Feed codes", "for the feed study")
    # what a server before 1.5.12 reads: the dimensions with their tags, and each step's tag ids, as before
    assert "coding_schemes" not in manifest
    assert [set(dim) for dim in manifest["coding_scheme"]] == [{"id", "name", "description", "multiple", "tags"}]
    run = manifest["recordings"][0]["runs"][0]
    assert "coding_scheme" not in run
    assert [step["tags"] for step in run["steps"]] == [[tags["reel"]], []]

    fresh = new_project_from(client, data)
    assert [(scheme["name"], scheme["description"], scheme["run_count"]) for scheme in coding.list_schemes(fresh)] == [
        ("Feed codes", "for the feed study", 1)
    ]
    assert tag_names(client, runs_of(fresh)[0]) == [["Type: reel"], []]

    # brought back into its own project, it joins Feed codes; without its name, as before 1.5.12, it is Coding scheme
    bring_in(client, project_id, data)
    assert scheme_shapes(project_id) == [("Feed codes", [("Type", ["reel", "story"])])]
    older = with_manifest(data, lambda manifest: [manifest.pop(key) for key in ("coding_scheme_name", "coding_scheme_description")])
    bring_in(client, project_id, older)
    assert scheme_shapes(project_id) == [
        ("Feed codes", [("Type", ["reel", "story"])]),
        (coding.DEFAULT_SCHEME_NAME, [("Type", ["reel", "story"])]),
    ]
    *_, older_run = runs_of(project_id)
    assert coding.get_scheme_for_run(older_run)["name"] == coding.DEFAULT_SCHEME_NAME
    assert tag_names(client, older_run) == [["Type: reel"], []]


def test_a_format_3_file_that_does_not_add_up_is_refused_and_leaves_nothing_behind(
    client: TestClient, video_factory
) -> None:
    project_id, recording_id = a_recording(client, video_factory, "Source")
    run_id, (s1, _s2) = a_run(client, recording_id)
    a_dimension(client, project_id)
    second, second_tags = a_second_scheme(project_id)
    coding.switch_run_scheme(project_id, run_id, second)
    coding.apply_step_tags(project_id, run_id, candidate_ids=[s1], add=[second_tags["calm"]], remove=[], user_id=LOCAL_USER_ID)
    data = download(client, project_id)
    assert manifest_of(data)["format_version"] == 3

    target, _recording = a_recording(client, video_factory, "Target")

    def refused(changed: bytes, words: str) -> None:
        response = client.post(
            f"/projects/{target}/project-file", files={"file": ("p.stepthrough.zip", changed, "application/zip")}
        )
        assert response.status_code == 400 and words in response.json()["detail"], response.text
        assert coding.list_schemes(target) == [] and runs_of(target) == []

    def unknown_scheme(manifest: dict) -> None:
        manifest["recordings"][0]["runs"][0]["coding_scheme"] = "no such scheme"

    def same_names(manifest: dict) -> None:
        manifest["coding_schemes"][1]["name"] = manifest["coding_schemes"][0]["name"].upper()

    def unknown_tag(manifest: dict) -> None:
        manifest["recordings"][0]["runs"][0]["steps"][0]["tags"] = ["no such tag"]

    def same_tag_ids(manifest: dict) -> None:
        manifest["coding_schemes"][1]["dimensions"][0]["tags"][0]["id"] = manifest["coding_schemes"][0]["dimensions"][0]["tags"][0]["id"]

    def no_list(manifest: dict) -> None:
        manifest["coding_schemes"] = {"not": "a list"}

    def scheme_not_a_name(manifest: dict) -> None:
        manifest["recordings"][0]["runs"][0]["coding_scheme"] = ["a", "list"]

    for change in (unknown_scheme, same_names, unknown_tag, same_tag_ids, no_list, scheme_not_a_name):
        refused(with_manifest(data, change), "damaged")

    # a project that would hold more schemes than it may takes none of them
    for number in range(coding.MAX_SCHEMES_PER_PROJECT - 1):
        coding.create_scheme(target, name=f"Own {number}")
    response = client.post(f"/projects/{target}/project-file", files={"file": ("p.stepthrough.zip", data, "application/zip")})
    assert response.status_code == 400 and "limit of 20 coding schemes" in response.json()["detail"]
    assert len(coding.list_schemes(target)) == coding.MAX_SCHEMES_PER_PROJECT - 1 and runs_of(target) == []


def test_a_format_2_file_comes_up_as_one_named_scheme_that_every_run_uses() -> None:
    from app import project_file

    v2 = {
        "format": "stepthrough-project",
        "format_version": 2,
        "coding_scheme": [{"id": "d", "name": "Type", "description": None, "multiple": True, "tags": []}],
        "recordings": [{"runs": [{"steps": []}, {"steps": []}]}, {"runs": []}],
    }
    upgraded = project_file.UPGRADES[2](v2)
    assert upgraded["coding_schemes"] == [
        {"id": "coding-scheme", "name": coding.DEFAULT_SCHEME_NAME, "description": None, "dimensions": v2["coding_scheme"]}
    ]
    assert "coding_scheme" not in upgraded
    assert [run["coding_scheme"] for run in upgraded["recordings"][0]["runs"]] == ["coding-scheme"] * 2
    named = project_file.UPGRADES[2]({**v2, "coding_scheme_name": "Feed codes", "coding_scheme_description": "why"})
    assert [(scheme["name"], scheme["description"]) for scheme in named["coding_schemes"]] == [("Feed codes", "why")]
    empty = project_file.UPGRADES[2]({**v2, "coding_scheme": []})
    assert empty["coding_schemes"] == []
    assert [run["coding_scheme"] for run in empty["recordings"][0]["runs"]] == [None, None]
