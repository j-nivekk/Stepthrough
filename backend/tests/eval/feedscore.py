"""How well a run finds the items of a short-video feed (TikTok, Reels, Shorts), measured against an answer key.

An answer key is a CSV file with one row per stretch on screen, in order:

    start, end      seconds from the start of the recording. A stretch starts at the first frame in which it is at
                    least half way in (for a swipe, when the new item covers half the screen; for a drawer, when it
                    is half way up; after a cut, its first frame) and ends where the next one starts.
    kind            item (a video or post of the feed), detour (away from an item and back to it: a comment drawer,
                    a profile), card (in the feed but not an item: a suggestion, an advert slot) or other (anything
                    else: another tab, a loading screen)
    item            for items and detours, the number of the item. An item left for a detour has a row before the
                    detour and one after it, with the same number.
    display_name    the name shown on the item, if any
    (any other column, such as link or note, is ignored)

What a run found can be a CSV file of the same form, a JSON list of rows with start and end (and kind, name or item
when it has them; a "video" counts as an item), or a JSON list of the stable-screen engine's steps: each step is then
one item, from where its change began (``score_breakdown.event_start_ms``, or with ``--at screenshot`` the moment of
its screenshot, ``timestamp_ms``) until the next step.

What is reported:

    items found     items of the key that one found item covers for at least half of their time on screen, one to
                    one (a found item that spans two items finds only one of them)
    extra items     found items that find none, and what lies under most of each: part of an item (an item cut in
                    two), a detour, a card or something else
    swipes          starts of items and cards (not the very start of the recording, not a return from a detour) with
                    a found start within 0.25 s, one to one, and the median of those differences
    time on screen  for each item found, the difference between its time on screen and the found one's, detours left
                    out of both: median and 90th percentile
    names           of the items found where both sides have a name, the share that agree

Usage (from backend/)::

    python -m tests.eval.feedscore KEY.csv RUN.json                       # score what a run found
    python -m tests.eval.feedscore KEY.csv --video REC.mp4                # run the stable-screen engine and score it
    python -m tests.eval.feedscore KEY.csv --video REC.mp4 --strip 0.70,0.92    # ignoring all but the caption strip
    python -m tests.eval.feedscore --synthetic                            # the synthetic session (feedsession.py)
    python -m tests.eval.feedscore KEY.csv RUN.json --items               # every item, and what was found for it

Names are only printed with ``--names``, so that the output can be shared.
"""

from __future__ import annotations

import argparse
import csv
import json
import tempfile
from collections import Counter
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Iterable

import numpy as np

KINDS = ("item", "detour", "card", "other")
ALIASES = {"video": "item", "post": "item", "reel": "item", "suggestion": "card", "suggestion card": "card"}
TOLERANCE_S = 0.25  # a swipe is found when a found start is this close
MIN_COVER = 0.5  # a found item finds an item when it covers this share of the item's time on screen
OPENING_S = 0.05  # starts before this are the start of the recording, not a swipe
SAME_NAME = 0.8  # names agree at this similarity (letters and digits, case ignored)
STRIP_X = 0.88  # the caption strip ends here, before the column of buttons on the right


@dataclass(frozen=True)
class Stretch:
    """One stretch on screen: an item, a detour, a card or anything else, from ``start`` to ``end`` seconds."""

    start: float
    end: float
    kind: str = "item"
    item: int | None = None
    name: str = ""

    @property
    def length(self) -> float:
        return max(0.0, self.end - self.start)


def _kind(value: str | None) -> str:
    kind = (value or "item").strip().lower()
    kind = ALIASES.get(kind, kind)
    if kind not in KINDS:
        raise ValueError(f"unknown kind {value!r}: one of {', '.join(KINDS)}")
    return kind


def _number(value: Any) -> int | None:
    if value is None or str(value).strip() == "":
        return None
    return int(float(value))


def stretch(row: dict[str, Any]) -> Stretch:
    """A stretch from a row of a CSV file or JSON list (``start``/``end`` in seconds)."""
    name = row.get("display_name", row.get("name")) or ""
    return Stretch(float(row["start"]), float(row["end"]), _kind(row.get("kind")), _number(row.get("item")), str(name).strip())


def load_key(path: Path) -> list[Stretch]:
    """Read an answer key. A row with more or fewer fields than the header is refused, as its columns would shift
    (a note read as a link, say)."""
    rows = []
    with open(path, newline="", encoding="utf-8-sig") as reader:
        lines = csv.reader(reader)
        header = [column.strip() for column in next(lines)]
        for fields in lines:
            if not any(field.strip() for field in fields):
                continue
            if len(fields) != len(header):
                raise ValueError(f"{path}, line {lines.line_num}: {len(fields)} fields where the header has {len(header)}")
            rows.append(stretch(dict(zip(header, fields))))
    return sorted(rows, key=lambda s: s.start)


def write_key(path: Path, stretches: Iterable[Stretch]) -> None:
    """Write stretches as an answer key (or as what a run found, in the same form)."""
    with open(path, "w", newline="", encoding="utf-8") as writer:
        out = csv.writer(writer)
        out.writerow(["start", "end", "kind", "item", "display_name"])
        for s in stretches:
            out.writerow([f"{s.start:.3f}", f"{s.end:.3f}", s.kind, "" if s.item is None else s.item, s.name])


def from_steps(times_s: Iterable[float], duration_s: float) -> list[Stretch]:
    """Steps as stretches: each one an item, on screen until the next step (the last until the end)."""
    times = sorted({round(t, 3) for t in times_s if 0 <= t < duration_s})
    return [Stretch(t, end, "item") for t, end in zip(times, times[1:] + [duration_s])]


def step_time(candidate: dict[str, Any], at: str = "change") -> float:
    """When a step of the stable-screen engine starts, in seconds: where its change began, or its screenshot."""
    if at == "change":
        begun = (candidate.get("score_breakdown") or {}).get("event_start_ms")
        if begun is not None and (begun > 0 or candidate.get("detector_index", 1) == 0):
            return begun / 1000
    return candidate["timestamp_ms"] / 1000


def from_candidates(candidates: list[dict[str, Any]], duration_s: float, at: str = "change") -> list[Stretch]:
    return from_steps((step_time(c, at) for c in candidates), duration_s)


def load_run(path: Path, duration_s: float | None = None, at: str = "change") -> list[Stretch]:
    """What a run found: a CSV file in the form of an answer key, a JSON list of rows, or a JSON list of steps."""
    if path.suffix.lower() == ".csv":
        return load_key(path)
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, dict):
        data = next((data[k] for k in ("items", "rows", "stretches", "steps", "candidates") if k in data), [])
    if data and "timestamp_ms" in data[0]:
        if duration_s is None:
            raise ValueError("steps need the length of the recording (--duration)")
        return from_candidates(data, duration_s, at)
    return sorted((stretch(row) for row in data), key=lambda s: s.start)


# ---------------------------------------------------------------------------
# Scoring
# ---------------------------------------------------------------------------


def items_of(stretches: list[Stretch]) -> list[list[Stretch]]:
    """The items, each as its rows of kind item: rows that share a number are one item, a row without one is its own."""
    groups: dict[Any, list[Stretch]] = {}
    for i, s in enumerate(stretches):
        if s.kind == "item":
            groups.setdefault(("n", s.item) if s.item is not None else ("row", i), []).append(s)
    return list(groups.values())


def starts_of(stretches: list[Stretch]) -> list[float]:
    """Where items and cards start: the first row of every item and every card, after the opening."""
    out, seen = [], set()
    for i, s in enumerate(stretches):
        if s.kind == "card":
            first = True
        elif s.kind == "item":
            key = ("n", s.item) if s.item is not None else ("row", i)
            first = key not in seen
            seen.add(key)
        else:
            continue
        if first and s.start > OPENING_S:
            out.append(s.start)
    return out


def overlap(a: list[Stretch], b: list[Stretch]) -> float:
    return sum(max(0.0, min(x.end, y.end) - max(x.start, y.start)) for x in a for y in b)


def on_screen(rows: list[Stretch]) -> float:
    return sum(s.length for s in rows)


def _plain(name: str) -> str:
    return "".join(ch for ch in name.casefold() if ch.isalnum())


def same_name(a: str, b: str) -> bool:
    a, b = _plain(a), _plain(b)
    return bool(a and b) and (a == b or SequenceMatcher(None, a, b).ratio() >= SAME_NAME)


def _percentile(values: list[float], q: float) -> float | None:
    return float(np.percentile(values, q)) if values else None


@dataclass
class ItemResult:
    """An item of the key and what was found for it."""

    number: int
    start: float
    end: float
    on_screen: float
    name: str = ""
    found_start: float | None = None
    found_end: float | None = None
    found_on_screen: float | None = None
    found_name: str = ""

    @property
    def found(self) -> bool:
        return self.found_on_screen is not None

    @property
    def error(self) -> float | None:
        return None if self.found_on_screen is None else abs(self.found_on_screen - self.on_screen)


@dataclass
class FeedScore:
    items: int = 0
    found: int = 0
    found_items: int = 0  # how many items the run gave
    extras: int = 0
    extras_on: dict[str, int] = field(default_factory=dict)
    swipes: int = 0
    swipes_found: int = 0
    swipe_errors: list[float] = field(default_factory=list)
    errors: list[float] = field(default_factory=list)  # time on screen, of the items found
    names_compared: int = 0
    names_agree: int = 0
    per_item: list[ItemResult] = field(default_factory=list)

    @property
    def recall(self) -> float:
        return self.found / self.items if self.items else 0.0

    @property
    def swipe_share(self) -> float:
        return self.swipes_found / self.swipes if self.swipes else 0.0

    @property
    def swipe_median(self) -> float | None:
        return _percentile(self.swipe_errors, 50)

    @property
    def error_median(self) -> float | None:
        return _percentile(self.errors, 50)

    @property
    def error_p90(self) -> float | None:
        return _percentile(self.errors, 90)

    def totals(self) -> dict[str, Any]:
        """The numbers without anything read from the screen (no names)."""
        return {
            "items": self.items,
            "found": self.found,
            "recall": round(self.recall, 4),
            "found_items": self.found_items,
            "extras": self.extras,
            "extras_on": self.extras_on,
            "swipes": self.swipes,
            "swipes_found": self.swipes_found,
            "swipe_share": round(self.swipe_share, 4),
            "swipe_median_s": None if self.swipe_median is None else round(self.swipe_median, 3),
            "time_on_screen_median_error_s": None if self.error_median is None else round(self.error_median, 3),
            "time_on_screen_p90_error_s": None if self.error_p90 is None else round(self.error_p90, 3),
            "names_compared": self.names_compared,
            "names_agree": self.names_agree,
        }


def score(truth: list[Stretch], found: list[Stretch], *, tolerance: float = TOLERANCE_S, min_cover: float = MIN_COVER) -> FeedScore:
    """Score what a run found against an answer key (both as stretches)."""
    true_items, found_items = items_of(truth), items_of(found)
    result = FeedScore(items=len(true_items), found_items=len(found_items))

    # items: one to one, the pairs that overlap most first
    pairs = []
    for i, t in enumerate(true_items):
        need = min_cover * on_screen(t)
        for j, f in enumerate(found_items):
            o = overlap(t, f)
            if o > 0 and o >= need:
                pairs.append((-o, abs(f[0].start - t[0].start), i, j))
    match: dict[int, int] = {}
    used: set[int] = set()
    for _, _, i, j in sorted(pairs):
        if i not in match and j not in used:
            match[i] = j
            used.add(j)
    for i, t in enumerate(true_items):
        number = t[0].item if t[0].item is not None else i + 1
        row = ItemResult(number, t[0].start, t[-1].end, on_screen(t), t[0].name)
        if i in match:
            f = found_items[match[i]]
            row.found_start, row.found_end, row.found_on_screen, row.found_name = f[0].start, f[-1].end, on_screen(f), f[0].name
            result.errors.append(row.error)
            if row.name and row.found_name:
                result.names_compared += 1
                result.names_agree += same_name(row.name, row.found_name)
        result.per_item.append(row)
    result.found = len(match)

    # extra items, by what lies under most of each
    where: Counter[str] = Counter()
    for j, f in enumerate(found_items):
        if j in used:
            continue
        under = Counter()
        for s in truth:
            under[s.kind] += overlap([s], f)
        where[under.most_common(1)[0][0] if under and max(under.values()) > 0 else "other"] += 1
    result.extras = sum(where.values())
    result.extras_on = dict(sorted(where.items()))

    # swipes: one to one, the closest pairs first
    true_starts, found_starts = starts_of(truth), starts_of(found)
    result.swipes = len(true_starts)
    close = sorted((abs(f - t), i, j) for i, t in enumerate(true_starts) for j, f in enumerate(found_starts) if abs(f - t) <= tolerance)
    hit_t: set[int] = set()
    hit_f: set[int] = set()
    for d, i, j in close:
        if i not in hit_t and j not in hit_f:
            hit_t.add(i)
            hit_f.add(j)
            result.swipe_errors.append(d)
    result.swipes_found = len(hit_t)
    return result


# ---------------------------------------------------------------------------
# Running the stable-screen engine
# ---------------------------------------------------------------------------


def strip_only(y0: float, y1: float, x1: float = STRIP_X) -> list[dict[str, float]]:
    """Ignore areas that leave only the caption strip: from ``y0`` to ``y1`` of the height, and up to ``x1`` of the
    width (the buttons on the right are left out)."""
    boxes = [{"x": 0.0, "y": 0.0, "width": 1.0, "height": y0}]
    if y1 < 1.0:
        boxes.append({"x": 0.0, "y": y1, "width": 1.0, "height": 1.0 - y1})
    if x1 < 1.0:
        boxes.append({"x": x1, "y": y0, "width": 1.0 - x1, "height": y1 - y0})
    return boxes


def engine_run(video: Path, work: Path, *, recording_type: str = "phone", **settings: Any) -> tuple[list[dict[str, Any]], float]:
    """Run the stable-screen engine as the app does (working copy first). Returns its steps and the length of the
    recording in seconds."""
    from app.models import RunSettings, StableSettings
    from app.services.ingest import build_working_copy
    from app.services.stable_detection import detect_candidates_stable
    from app.services.video import probe_video

    working = work / "working.mp4"
    if not working.exists():
        build_working_copy(video, working)
    info = probe_video(working)
    frames = work / "frames"
    frames.mkdir(parents=True, exist_ok=True)
    candidates = detect_candidates_stable(
        video_path=working, frames_dir=frames, duration_ms=info.duration_ms, fps=info.fps,
        settings=RunSettings(analysis_engine="stable_v3", stable=StableSettings(recording_type=recording_type, **settings)),
        width=info.width, height=info.height,
    )
    return candidates, info.duration_ms / 1000


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------


def _s(value: float | None) -> str:
    return "-" if value is None else f"{value:.2f} s"


UNDER = {"item": "part of an item", "detour": "a detour", "card": "a card", "other": "something else"}


def report(name: str, result: FeedScore, tolerance: float = TOLERANCE_S) -> None:
    extras = ", ".join(f"{n} on {UNDER[k]}" for k, n in result.extras_on.items())
    print(f"\n{name}")
    print(f"  items found      {result.found}/{result.items} ({result.recall:.0%}), of {result.found_items} found")
    print(f"  extra items      {result.extras}" + (f" ({extras})" if extras else ""))
    print(f"  swipes ≤{tolerance:.2f} s     {result.swipes_found}/{result.swipes} ({result.swipe_share:.0%}), median {_s(result.swipe_median)}")
    print(f"  time on screen   median error {_s(result.error_median)}, 90th percentile {_s(result.error_p90)} ({len(result.errors)} items)")
    if result.names_compared:
        print(f"  names            {result.names_agree}/{result.names_compared} agree")


def report_items(result: FeedScore, *, names: bool) -> None:
    print(f"  {'item':>4} {'start':>7} {'end':>7} {'on screen':>9}   {'found':>7} {'end':>7} {'on screen':>9} {'error':>6}")
    for r in result.per_item:
        found = (f"{r.found_start:7.2f} {r.found_end:7.2f} {r.found_on_screen:9.2f} {r.error:6.2f}" if r.found else f"{'missed':>7}")
        line = f"  {r.number:>4} {r.start:7.2f} {r.end:7.2f} {r.on_screen:9.2f}   {found}"
        if names:
            line += f"   {r.name!r} / {r.found_name!r}" if r.found else f"   {r.name!r}"
        print(line)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("key", nargs="?", type=Path, help="the answer key (CSV)")
    parser.add_argument("run", nargs="?", type=Path, help="what a run found (CSV or JSON)")
    parser.add_argument("--video", type=Path, help="run the stable-screen engine on this recording instead")
    parser.add_argument("--synthetic", action="store_true", help="make the synthetic session and run the engine on it")
    parser.add_argument("--strip", help="ignore all but the caption strip: y0,y1[,x1] as shares of the height (width)")
    parser.add_argument("--recording-type", default="phone")
    parser.add_argument("--duration", type=float, help="length of the recording in seconds, for steps without one")
    parser.add_argument("--at", choices=("change", "screenshot"), default="change", help="where an engine step starts")
    parser.add_argument("--save-steps", type=Path, help="with --video, also write the engine's steps to this JSON file")
    parser.add_argument("--tolerance", type=float, default=TOLERANCE_S)
    parser.add_argument("--work", type=Path, help="with --video, keep the working copy in this folder (and use it again)")
    parser.add_argument("--save", type=Path, help="write what was found to this CSV file")
    parser.add_argument("--json", type=Path, help="write the totals to this JSON file")
    parser.add_argument("--items", action="store_true", help="every item and what was found for it")
    parser.add_argument("--names", action="store_true", help="with --items, also the names")
    args = parser.parse_args()

    settings: dict[str, Any] = {}
    if args.strip:
        y0, y1, *rest = (float(v) for v in args.strip.split(","))
        settings["ignore_regions"] = strip_only(y0, y1, *rest)

    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        if args.work and not args.synthetic:
            work = args.work
            work.mkdir(parents=True, exist_ok=True)
        if args.synthetic:
            from .feedsession import feed_session

            session = feed_session(work)
            truth, video = session.stretches, session.video_path
        else:
            if args.key is None:
                parser.error("an answer key is needed (or --synthetic)")
            truth, video = load_key(args.key), args.video
        if video is not None:
            candidates, duration = engine_run(video, work, recording_type=args.recording_type, **settings)
            found = from_candidates(candidates, duration, args.at)
            if args.save_steps:
                keep = ("detector_index", "timestamp_ms", "score_breakdown")
                args.save_steps.write_text(json.dumps([{k: c[k] for k in keep} for c in candidates], indent=1), encoding="utf-8")
            label = f"stable-screen engine{' (caption strip only)' if args.strip else ''} on {video.name}"
        else:
            if args.run is None:
                parser.error("what a run found is needed (or --video)")
            duration = args.duration if args.duration is not None else max(s.end for s in truth)
            found, label = load_run(args.run, duration, args.at), str(args.run.name)

    result = score(truth, found, tolerance=args.tolerance)
    report(label, result, args.tolerance)
    if args.items:
        report_items(result, names=args.names)
    if args.save:
        write_key(args.save, found)
    if args.json:
        args.json.write_text(json.dumps(result.totals(), indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
