"""The feed scorer (``feedscore.py``), the synthetic feed session (``feedsession.py``) and a regression gate for the
stable-screen engine on that session.

The gate holds the engine at what it does today on a feed (engine 1.2.0, with ignore areas that leave only the caption
strip). Feed segmentation (M3) is to reach 95 % of items found, 90 % of swipes within 0.25 s and a median error in
time on screen of at most 0.2 s; raise the floors below when it does.
"""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from .feedscore import Stretch, from_candidates, load_key, score, starts_of, strip_only
from .feedsession import feed_session

ITEM = "item"


def _items(*bounds: float) -> list[Stretch]:
    return [Stretch(a, b, ITEM, n + 1) for n, (a, b) in enumerate(zip(bounds, bounds[1:]))]


def test_a_key_scores_perfectly_against_itself() -> None:
    key = _items(0, 3, 5.5, 6.2, 10)
    result = score(key, key)
    assert (result.found, result.items, result.extras) == (4, 4, 0)
    assert (result.swipes_found, result.swipes) == (3, 3)
    assert result.error_median == 0 and result.error_p90 == 0


def test_a_missed_swipe_merges_two_items() -> None:
    key = _items(0, 3, 6, 9)
    found = [Stretch(0, 3), Stretch(3, 9)]
    result = score(key, found)
    assert result.found == 2 and result.extras == 0
    assert (result.swipes_found, result.swipes) == (1, 2)
    assert sorted(result.errors) == [0, 3]  # the merged one is twice as long as the item it found


def test_a_split_item_gives_an_extra_on_part_of_an_item() -> None:
    key = _items(0, 4, 8)
    found = [Stretch(0, 2), Stretch(2, 4.1), Stretch(4.1, 8)]
    result = score(key, found)
    assert result.found == 2
    assert result.extras_on == {"item": 1}
    assert result.swipes_found == 1 and result.swipe_median == pytest.approx(0.1)


def test_swipes_count_within_the_tolerance_only() -> None:
    key = _items(0, 2, 4)
    assert score(key, _items(0, 2.24, 4)).swipes_found == 1
    assert score(key, _items(0, 2.26, 4)).swipes_found == 0


def test_a_detour_is_left_out_of_time_on_screen_and_its_return_is_no_swipe() -> None:
    key = [Stretch(0, 2, ITEM, 1), Stretch(2, 5, ITEM, 2), Stretch(5, 8, "detour", 2), Stretch(8, 9, ITEM, 2), Stretch(9, 10, "card"),
           Stretch(10, 12, ITEM, 3)]
    assert starts_of(key) == [2, 9, 10]
    # what the stable-screen engine gives: the drawer and the return are steps of their own
    found = [Stretch(0, 2), Stretch(2, 5), Stretch(5, 8), Stretch(8, 9), Stretch(9, 10), Stretch(10, 12)]
    result = score(key, found)
    assert result.found == 3
    assert result.extras_on == {"card": 1, "detour": 1, "item": 1}
    assert result.errors == [0, 1, 0]  # item 2 was on screen 4 s, the step found for it lasts 3 s
    # a run that keeps the detour inside the item
    whole = score(key, [Stretch(0, 2), Stretch(2, 9), Stretch(9, 10, "card"), Stretch(10, 12)])
    assert whole.found == 3 and whole.extras == 0 and whole.errors == [0, 3, 0]


def test_names_agree_despite_case_symbols_and_slips() -> None:
    key = [Stretch(0, 2, ITEM, 1, "harbour_walks"), Stretch(2, 4, ITEM, 2, "Tiny Atlas"), Stretch(4, 6, ITEM, 3, "quiet.keys")]
    found = [Stretch(0, 2, ITEM, None, "harbour walks"), Stretch(2, 4, ITEM, None, "tiny atlas ⋆☆"), Stretch(4, 6, ITEM, None, "Moss & Fern")]
    result = score(key, found)
    assert (result.names_agree, result.names_compared) == (2, 3)


def test_a_key_with_a_short_row_is_refused(tmp_path: Path) -> None:
    key = tmp_path / "key.csv"
    key.write_text("start,end,kind,item,display_name,link,note\n0,2,other,,,,another tab\n2,5,item,1,a,,\n", encoding="utf-8")
    assert [(s.kind, s.item) for s in load_key(key)] == [("other", None), ("item", 1)]
    key.write_text("start,end,kind,item,display_name,link,note\n0,2,other,,,another tab\n2,5,item,1,a,,\n", encoding="utf-8")
    with pytest.raises(ValueError, match="line 2: 6 fields where the header has 7"):
        load_key(key)


def test_engine_steps_start_where_their_change_began() -> None:
    steps = [
        {"detector_index": 0, "timestamp_ms": 200, "score_breakdown": {"event_start_ms": 0}},
        {"detector_index": 1, "timestamp_ms": 3600, "score_breakdown": {"event_start_ms": 3100}},
        {"detector_index": 2, "timestamp_ms": 7000},
    ]
    assert [(s.start, s.end) for s in from_candidates(steps, 9.0)] == [(0, 3.1), (3.1, 7.0), (7.0, 9.0)]
    assert [s.start for s in from_candidates(steps, 9.0, at="screenshot")] == [0.2, 3.6, 7.0]


def test_strip_only_leaves_the_caption_strip() -> None:
    boxes = strip_only(0.7, 0.92)
    assert {"x": 0.0, "y": 0.0, "width": 1.0, "height": 0.7} in boxes
    assert {"x": 0.88, "y": 0.7, "width": pytest.approx(0.12), "height": pytest.approx(0.22)} in boxes
    assert len(boxes) == 3


@pytest.fixture(scope="module")
def session(tmp_path_factory: pytest.TempPathFactory):
    return feed_session(tmp_path_factory.mktemp("feed"))


def test_the_session_holds_what_makes_feeds_hard(session) -> None:
    key = load_key(session.video_path.parent / "answer-key.csv")
    assert key == session.stretches
    items = [s for s in key if s.kind == "item"]
    numbers = sorted({s.item for s in items})
    assert numbers == list(range(1, len(numbers) + 1)) and len(numbers) == 12
    # quick skips under a second
    assert len(session.hard["quick_skip"]) == 3
    assert all(s.length < 1.0 for s in items if s.item in session.hard["quick_skip"])
    # a comment drawer that returns to its item
    detour = next(s for s in key if s.kind == "detour")
    before, after = key[key.index(detour) - 1], key[key.index(detour) + 1]
    assert before.item == detour.item == after.item and before.kind == after.kind == "item"
    # one card, between two items, and two items in a row with one name
    assert sum(s.kind == "card" for s in key) == 1
    assert session.hard["same_name_as_previous"] and session.hard["cut_inside"] and session.hard["slow_swipe"]
    # the stretches follow one another without gaps, over the whole video
    assert key[0].start == 0 and key[-1].end == session.duration
    assert all(a.end == b.start for a, b in zip(key, key[1:]))
    assert len(starts_of(key)) == 12  # eleven items after the first, and the card


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is required")
def test_engine_on_the_feed_session_does_not_get_worse(session, tmp_path: Path) -> None:
    from .feedscore import engine_run

    steps, duration = engine_run(session.video_path, tmp_path, ignore_regions=strip_only(0.70, 0.92))
    result = score(session.stretches, from_candidates(steps, duration))
    assert result.found >= FLOOR_FOUND, result.totals()
    assert result.swipes_found >= FLOOR_SWIPES, result.totals()


FLOOR_FOUND = 5  # of 12
FLOOR_SWIPES = 2  # of 12
