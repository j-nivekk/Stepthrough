"""A synthetic short-video feed session with an exact answer key, for ``feedscore.py``.

Like the real thing, and unlike ``feed_card_swap`` in ``scenarios.py``, the screen never stands still: every item is a
full-screen video that keeps moving (shapes drifting, the camera panning, cuts inside some videos), under a name and
caption strip that is anchored to the item and moves only when the item does. The tabs at the top and the bar at the
bottom stay put. A swipe pushes the old item up and out while the new one follows it in.

The session holds what makes feeds hard to split into items:

    quick skips      three items on screen for less than a second
    cuts             three videos cut to another scene halfway, with the same name and caption
    the same name    two items in a row from the same account, with different captions
    a slow swipe     dragged up halfway, held, then let go
    a detour         a comment drawer opened on one item, read and scrolled, then closed again: the item goes on
    a card           a suggested-account card between two items, which is not an item

The answer key comes from the generator: every frame is labelled as it is drawn with what is at least half way in,
and a stretch starts at the first frame of its label (see ``feedscore.py`` for the form of the key).

Usage (from backend/)::

    python -m tests.eval.feedsession OUT_DIR        # writes feed_session.avi and answer-key.csv
    python -m tests.eval.feedscore OUT_DIR/answer-key.csv --video OUT_DIR/feed_session.avi
"""

from __future__ import annotations

import argparse
import math
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np

from . import rendering as r
from .feedscore import Stretch, write_key

WIDTH, HEIGHT = 540, 1170  # a phone in portrait, at 19.5 by 9
FPS = 30
VIDEO_BOTTOM = 0.925  # the feed (video and strip) ends here; the tab bar is below
FONT = cv2.FONT_HERSHEY_SIMPLEX


@dataclass(frozen=True)
class Item:
    """One stretch of the session: an item of the feed, or a card when ``card`` is set."""

    name: str
    caption: tuple[str, ...]
    seconds: float  # time on screen, detours not counted
    hue: int  # OpenCV hue, 0 to 179
    cut_at: float | None = None  # the video cuts to another scene this many seconds in
    drawer_at: float | None = None  # a comment drawer opens this many seconds in...
    drawer_for: float = 0.0  # ...and stays open this long
    slow_swipe: bool = False  # the swipe into this item is dragged halfway and held
    sound: bool = True
    card: bool = False


SESSION: tuple[Item, ...] = (
    Item("pebble.studio", ("morning light on the canal", "#slowliving #film"), 3.2, 12),
    Item("Orbit Kitchen", ("three-minute noodles, done properly ... more",), 2.6, 100, cut_at=1.2),
    Item("night_bus_42", ("route 42 after midnight",), 0.7, 150),
    Item("Moss & Fern", ("repotting the big one", "#plants #houseplants"), 4.0, 60, cut_at=1.8),
    Item("lumen.clips", ("wait for it",), 0.8, 165, sound=False),
    Item("", (), 1.6, 95, card=True),
    Item("harbour_walks", ("fog over the harbour this morning,", "the ferries kept going ... more"), 5.5, 108,
         drawer_at=1.5, drawer_for=2.5),
    Item("Tiny Atlas", ("part 1: maps of places that never were",), 2.2, 28),
    Item("Tiny Atlas", ("part 2: the islands", "#maps #worldbuilding"), 2.8, 34, cut_at=1.0),
    Item("quiet.keys", ("#piano",), 0.6, 140, sound=False),
    Item("paper_comet", ("folding a comet out of one sheet", "#origami #paper"), 3.5, 125, slow_swipe=True),
    Item("Fennel Daily", ("what I eat in a day, budget edition",), 2.4, 75),
    Item("violet.loops", ("loop pedal, take 12",), 3.0, 150),
)

COMMENTS = (
    ("ella_m", "the light at 0:04 though"),
    ("the.bike.guy", "where is this?"),
    ("noor", "I walk past here every day"),
    ("sam_k", "need part 2"),
    ("dottie", "how long did this take"),
    ("fern and co", "the sound is perfect"),
    ("kit", "saved for later"),
    ("marlo", "first time seeing this one"),
    ("june.b", "this is so calm"),
)


@dataclass
class FeedSession:
    video_path: Path
    stretches: list[Stretch]
    duration: float
    fps: float
    width: int
    height: int
    hard: dict[str, list[int]] = field(default_factory=dict)  # which items are which hard case


def _hsv(h: float, s: float, v: float) -> tuple[int, int, int]:
    px = cv2.cvtColor(np.uint8([[[int(h) % 180, int(s), int(v)]]]), cv2.COLOR_HSV2BGR)[0, 0]
    return int(px[0]), int(px[1]), int(px[2])


def _put(img: np.ndarray, label: str, x: int, y: int, scale: float, color, thickness: int = 1) -> None:
    cv2.putText(img, label, (x, y), FONT, scale, color, thickness, cv2.LINE_AA)


def _centred(img: np.ndarray, label: str, cx: int, y: int, scale: float, color, thickness: int = 1) -> None:
    (w, _), _ = cv2.getTextSize(label, FONT, scale, thickness)
    _put(img, label, cx - w // 2, y, scale, color, thickness)


# ---------------------------------------------------------------------------
# What is drawn
# ---------------------------------------------------------------------------


class Video:
    """The moving picture of an item: a panning, shaking backdrop with shapes drifting over it, and a figure that
    sways. After ``cut_at`` it is another scene."""

    PAD = 40

    def __init__(self, item: Item, seed: int, w: int, h: int) -> None:
        self.w, self.h, self.cut_at = w, h, item.cut_at
        self.scenes = [self._scene(item.hue, seed, w, h), self._scene(item.hue + 55, seed + 1000, w, h)]

    def _scene(self, hue: int, seed: int, w: int, h: int) -> dict:
        rng = np.random.default_rng(seed)
        pad = self.PAD
        hh, ww = h + 2 * pad, w + 2 * pad
        top, bottom = np.array(_hsv(hue, 90, 70), np.float32), np.array(_hsv(hue + 12, 170, 200), np.float32)
        ramp = np.linspace(0, 1, hh, dtype=np.float32)[:, None, None]
        base = (top * (1 - ramp) + bottom * ramp).repeat(ww, axis=1).astype(np.uint8)
        stripe = tuple(max(0, c - 28) for c in _hsv(hue + 6, 150, 160))
        for o in range(-hh, ww, 34):
            cv2.line(base, (o, 0), (o + hh, hh), stripe, 2, cv2.LINE_AA)
        blobs = [
            dict(color=_hsv(hue + rng.integers(20, 160), rng.integers(80, 220), rng.integers(120, 250)),
                 r=int(rng.integers(30, 95)), fx=float(rng.uniform(0.12, 0.45)), fy=float(rng.uniform(0.1, 0.4)),
                 px=float(rng.uniform(0, 6.3)), py=float(rng.uniform(0, 6.3)))
            for _ in range(4)
        ]
        figure = dict(skin=_hsv(rng.integers(5, 20), rng.integers(60, 140), rng.integers(150, 230)),
                      cloth=_hsv(hue + rng.integers(40, 140), rng.integers(100, 220), rng.integers(80, 200)),
                      sway=float(rng.uniform(0.4, 0.9)))
        return dict(base=base, blobs=blobs, figure=figure)

    def at(self, t: float) -> np.ndarray:
        scene = self.scenes[1 if self.cut_at is not None and t >= self.cut_at else 0]
        pad, w, h = self.PAD, self.w, self.h
        dx = pad + round(0.6 * pad * math.sin(2 * math.pi * 0.21 * t))
        dy = pad + round(0.6 * pad * math.cos(2 * math.pi * 0.13 * t))
        img = scene["base"][dy:dy + h, dx:dx + w].copy()
        for b in scene["blobs"]:
            cx = int(w * (0.5 + 0.38 * math.sin(2 * math.pi * b["fx"] * t + b["px"])))
            cy = int(h * (0.42 + 0.3 * math.sin(2 * math.pi * b["fy"] * t + b["py"])))
            cv2.circle(img, (cx, cy), b["r"], b["color"], -1, cv2.LINE_AA)
        f = scene["figure"]
        fx = int(w * 0.46 + 0.05 * w * math.sin(2 * math.pi * f["sway"] * t))
        cv2.ellipse(img, (fx, int(h * 0.62)), (int(w * 0.24), int(h * 0.2)), 0, 180, 360, f["cloth"], -1, cv2.LINE_AA)
        cv2.rectangle(img, (fx - int(w * 0.24), int(h * 0.62)), (fx + int(w * 0.24), h), f["cloth"], -1)
        cv2.circle(img, (fx, int(h * 0.33)), int(w * 0.13), f["skin"], -1, cv2.LINE_AA)
        return img


def _strip(item: Item, w: int, h: int, height: int) -> tuple[np.ndarray, np.ndarray]:
    """What lies over an item's video and moves with it: the darker band at the bottom, the name and caption strip,
    the buttons on the right. As a picture and its opacity."""
    color = np.zeros((h, w, 3), np.uint8)
    alpha = np.zeros((h, w), np.float32)
    shade = np.clip((np.arange(h, dtype=np.float32) - 0.58 * h) / (0.42 * h), 0, 1) ** 1.4 * 0.6
    alpha[:] = shade[:, None]
    ink = np.zeros((h, w), np.uint8)
    white = (255, 255, 255)
    x = round(0.035 * w)
    y = round(0.902 * height)
    if item.sound:
        cv2.circle(color, (x + 6, y - 6), 6, white, -1, cv2.LINE_AA)
        cv2.circle(ink, (x + 6, y - 6), 6, 255, -1, cv2.LINE_AA)
        for target in (color, ink):
            _put(target, f"original sound - {item.name}", x + 20, y, 0.5, white if target is color else 255, 1)
        y -= 36
    for line in reversed(item.caption):
        for target in (color, ink):
            _put(target, line, x, y, 0.58, white if target is color else 255, 1)
        y -= 34
    y -= 6
    for target in (color, ink):
        _put(target, item.name, x, y, 0.76, white if target is color else 255, 2)
    # buttons on the right
    cx = round(0.915 * w)
    rng = np.random.default_rng(len(item.name) * 31 + item.hue)
    counts = [f"{rng.integers(2, 990)}.{rng.integers(0, 9)}K", f"{rng.integers(12, 980)}", f"{rng.integers(3, 900)}", f"{rng.integers(2, 400)}"]
    cv2.circle(color, (cx, round(0.50 * height)), 26, _hsv(item.hue + 90, 120, 200), -1, cv2.LINE_AA)
    cv2.circle(ink, (cx, round(0.50 * height)), 26, 255, -1, cv2.LINE_AA)
    cv2.circle(color, (cx, round(0.50 * height) + 27), 10, (80, 60, 250), -1, cv2.LINE_AA)
    cv2.circle(ink, (cx, round(0.50 * height) + 27), 10, 255, -1, cv2.LINE_AA)
    for k, count in enumerate(counts):
        cy = round((0.59 + 0.075 * k) * height)
        for target, c in ((color, (235, 235, 235)), (ink, 255)):
            cv2.circle(target, (cx, cy), 17, c, -1, cv2.LINE_AA)
            _centred(target, count, cx, cy + 38, 0.42, white if target is color else 255, 1)
    alpha = np.maximum(alpha, ink.astype(np.float32) / 255)
    return color, alpha[:, :, None]


def _chrome(w: int, height: int) -> tuple[np.ndarray, np.ndarray, int]:
    """What stays put over the feed: status bar and tabs at the top. As a picture, its opacity, and its height."""
    top = round(0.1 * height)
    color = np.zeros((top, w, 3), np.uint8)
    ink = np.zeros((top, w), np.uint8)
    for target, c in ((color, (255, 255, 255)), (ink, 255)):
        _put(target, "12:30", round(0.07 * w), round(0.03 * height), 0.55, c, 2)
        cv2.rectangle(target, (w - 70, round(0.014 * height)), (w - 36, round(0.03 * height)), c, 2)
        _put(target, "LIVE", 16, round(0.072 * height), 0.45, c, 1)
        _put(target, "Following", round(0.27 * w), round(0.072 * height), 0.6, c, 1)
        _put(target, "For You", round(0.53 * w), round(0.072 * height), 0.62, c, 2)
        cv2.line(target, (round(0.56 * w), round(0.084 * height)), (round(0.66 * w), round(0.084 * height)), c, 3)
        cv2.circle(target, (w - 34, round(0.066 * height)), 11, c, 2, cv2.LINE_AA)
    return color, ink.astype(np.float32)[:, :, None] / 255, top


def _tab_bar(w: int, h: int) -> np.ndarray:
    bar = r.solid(w, h, r.BLACK)
    labels = ["Home", "Friends", "", "Inbox", "Profile"]
    for k, label in enumerate(labels):
        cx = round((k + 0.5) * w / len(labels))
        if label:
            cv2.circle(bar, (cx, round(0.32 * h)), 11, (235, 235, 235), 2, cv2.LINE_AA)
            _centred(bar, label, cx, round(0.82 * h), 0.42, (235, 235, 235))
        else:
            r.rect(bar, cx - 26, round(0.18 * h), 52, round(0.42 * h), r.WHITE, radius=10)
            _centred(bar, "+", cx, round(0.52 * h), 0.8, r.BLACK, 2)
    return bar


def _card(item: Item, w: int, h: int, height: int) -> np.ndarray:
    """A suggested account between two items: no video, nothing moving. Laid out as the real one: a panel with the
    picture and the name, and the two buttons under it, where the caption strip of an item would be."""
    top, bottom = np.array(_hsv(item.hue, 80, 60), np.float32), np.array(_hsv(item.hue, 60, 12), np.float32)
    ramp = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    img = (top * (1 - ramp) + bottom * ramp).repeat(w, axis=1).astype(np.uint8)
    y = lambda share: round(share * height)  # noqa: E731
    r.rect(img, round(0.08 * w), y(0.27), round(0.84 * w), y(0.68) - y(0.27), (70, 78, 66), radius=22)
    cv2.circle(img, (w // 2, y(0.42)), round(0.16 * w), (150, 170, 190), -1, cv2.LINE_AA)
    _centred(img, "jun.p", w // 2, y(0.56), 0.75, (240, 240, 240), 2)
    _centred(img, "People you may know", w // 2, y(0.595), 0.5, (190, 190, 190))
    bw = round(0.4 * w)
    r.rect(img, round(0.07 * w), y(0.715), bw, 50, (90, 90, 90), radius=24)
    _centred(img, "Not interested", round(0.07 * w) + bw // 2, y(0.715) + 32, 0.52, (240, 240, 240))
    r.rect(img, round(0.53 * w), y(0.715), bw, 50, (110, 100, 220), radius=24)
    _centred(img, "Follow back", round(0.53 * w) + bw // 2, y(0.715) + 32, 0.52, (255, 255, 255))
    cx, cy = w // 2, y(0.875)
    for d in (0, 12):
        cv2.polylines(img, [np.array([(cx - 12, cy - d + 8), (cx, cy - d), (cx + 12, cy - d + 8)])], False, (200, 200, 200), 2, cv2.LINE_AA)
    return img


def _drawer(w: int, h: int) -> tuple[np.ndarray, int]:
    """A comment drawer's sheet with its heading, and where its list of comments starts."""
    sheet = r.solid(w, h, (250, 250, 250))
    _centred(sheet, "214 comments", w // 2, 44, 0.55, (40, 40, 40), 1)
    _put(sheet, "x", w - 40, 46, 0.7, (60, 60, 60), 2)
    return sheet, 72


def _comment_list(w: int) -> np.ndarray:
    """The comments, longer than the drawer shows, so that they can be scrolled."""
    rows = r.solid(w, 92 * len(COMMENTS), (250, 250, 250))
    for k, (who, said) in enumerate(COMMENTS):
        y = 92 * k
        cv2.circle(rows, (36, y + 30), 19, _hsv(k * 23, 90, 200), -1, cv2.LINE_AA)
        _put(rows, who, 68, y + 22, 0.45, (130, 130, 130))
        _put(rows, said, 68, y + 50, 0.52, (25, 25, 25))
        _put(rows, "Reply", 68, y + 76, 0.4, (150, 150, 150))
    return rows


# ---------------------------------------------------------------------------
# Timing
# ---------------------------------------------------------------------------


def _ease(x: float) -> float:
    return 1 - (1 - x) ** 3


def swipe_profile(fps: float, slow: bool = False) -> list[float]:
    """How far the new item is in, frame by frame, during a swipe (the last frame is 1)."""
    if not slow:
        n = max(3, round(0.2 * fps))
        return [_ease(k / n) for k in range(1, n + 1)]
    drag, hold, release = round(0.3 * fps), round(0.12 * fps), max(3, round(0.18 * fps))
    return ([0.4 * k / drag for k in range(1, drag + 1)] + [0.4] * hold
            + [0.4 + 0.6 * _ease(k / release) for k in range(1, release + 1)])


def drawer_profile(fps: float, opening: bool) -> list[float]:
    n = max(3, round((0.25 if opening else 0.2) * fps))
    return [_ease(k / n) if opening else 1 - _ease(k / n) for k in range(1, n + 1)]


# ---------------------------------------------------------------------------
# The session
# ---------------------------------------------------------------------------


def feed_session(output_dir: Path, fps: float = FPS, width: int = WIDTH, height: int = HEIGHT,
                 script: tuple[Item, ...] = SESSION) -> FeedSession:
    """Draw the session into ``output_dir/feed_session.avi`` and write its answer key next to it."""
    output_dir.mkdir(parents=True, exist_ok=True)
    path = output_dir / "feed_session.avi"
    writer = r.create_writer(path, width, height, fps)
    vh = round(VIDEO_BOTTOM * height)
    chrome, chrome_alpha, chrome_h = _chrome(width, height)
    bar = _tab_bar(width, height - vh)
    sheet, list_top = _drawer(width, height)
    comments = _comment_list(width)
    sheet_top = round(0.32 * height)

    numbers: list[int | None] = []
    n = 0
    for it in script:
        if it.card:
            numbers.append(None)
        else:
            n += 1
            numbers.append(n)
    videos = [None if it.card else Video(it, 7 + 13 * k, width, vh) for k, it in enumerate(script)]
    strips = [None if it.card else _strip(it, width, vh, height) for it in script]
    cards = [_card(it, width, vh, height) if it.card else None for it in script]
    top_row = round(0.4 * vh)  # nothing of the strip lies above this

    def layer(k: int, t: float) -> np.ndarray:
        """Item ``k`` of the script, ``t`` seconds after it came in."""
        if script[k].card:
            return cards[k].copy()
        img = videos[k].at(t)
        color, alpha = strips[k]
        part = img[top_row:].astype(np.float32)
        img[top_row:] = (part * (1 - alpha[top_row:]) + color[top_row:] * alpha[top_row:]).astype(np.uint8)
        # what keeps changing in the strip: the spinning record and the bar of how far the video has played
        cx, cy = round(0.915 * width), round(0.88 * height)
        cv2.circle(img, (cx, cy), 20, (40, 40, 40), -1, cv2.LINE_AA)
        a = 2 * math.pi * 0.5 * t
        cv2.line(img, (cx, cy), (cx + round(16 * math.cos(a)), cy + round(16 * math.sin(a))), (200, 200, 200), 3, cv2.LINE_AA)
        played = (t % 8.0) / 8.0
        cv2.line(img, (0, vh - 3), (round(played * width), vh - 3), (210, 210, 210), 3)
        return img

    labels: list[tuple[str, int | None]] = []

    def emit(feed: np.ndarray, label: tuple[str, int | None], drawer: float = 0.0, scroll: int = 0) -> None:
        frame = np.empty((height, width, 3), np.uint8)
        frame[:vh] = feed
        frame[vh:] = bar
        part = frame[:chrome_h].astype(np.float32)
        frame[:chrome_h] = (part * (1 - chrome_alpha) + chrome * chrome_alpha).astype(np.uint8)
        if drawer > 0:
            top = height - round(drawer * (height - sheet_top))
            full = sheet.copy()
            view = full[list_top:height - sheet_top - 70]
            view[:] = comments[scroll:scroll + view.shape[0]]
            r.rect(full, 0, height - sheet_top - 70, width, 70, (238, 238, 238))
            _put(full, "Add comment...", 24, height - sheet_top - 28, 0.52, (140, 140, 140))
            frame[top:] = full[:height - top]
        writer.write(frame)
        labels.append(label)

    def label_of(k: int) -> tuple[str, int | None]:
        return ("card", None) if script[k].card else ("item", numbers[k])

    clock = [0.0] * len(script)  # seconds each item has played
    dt = 1.0 / fps

    def tick(k: int) -> float:
        t = clock[k]
        clock[k] += dt
        return t

    for k, it in enumerate(script):
        own = label_of(k)
        on = 0  # frames of this item that count as on screen
        if k > 0:
            for p in swipe_profile(fps, it.slow_swipe):
                prev = layer(k - 1, tick(k - 1))
                emit(r.push_vertical(prev, layer(k, tick(k)), p), own if p >= 0.5 else label_of(k - 1))
                on += p >= 0.5
        nxt = swipe_profile(fps, script[k + 1].slow_swipe) if k + 1 < len(script) else []
        before_next = sum(p < 0.5 for p in nxt)
        total = round(it.seconds * fps) - before_next
        if it.drawer_at is not None:
            until = round(it.drawer_at * fps)
            while on < until:
                emit(layer(k, tick(k)), own)
                on += 1
            opening, closing = drawer_profile(fps, True), drawer_profile(fps, False)
            for q in opening:
                emit(layer(k, tick(k)), ("detour", numbers[k]) if q >= 0.5 else own, drawer=q)
                on += q < 0.5
            hold = round(it.drawer_for * fps) - sum(q >= 0.5 for q in opening) - sum(q >= 0.5 for q in closing)
            for j in range(max(0, hold)):
                s = j / fps
                scroll = round(150 * _ease(min(1.0, max(0.0, (s - 1.0) / 0.4))))
                emit(layer(k, tick(k)), ("detour", numbers[k]), drawer=1.0, scroll=scroll)
            for q in closing:
                emit(layer(k, tick(k)), ("detour", numbers[k]) if q >= 0.5 else own, drawer=q, scroll=150)
                on += q < 0.5
        while on < total:
            emit(layer(k, tick(k)), own)
            on += 1
    writer.release()

    stretches: list[Stretch] = []
    names = {numbers[k]: it.name for k, it in enumerate(script) if not it.card}
    start = 0
    for i in range(1, len(labels) + 1):
        if i == len(labels) or labels[i] != labels[start]:
            kind, number = labels[start]
            stretches.append(Stretch(round(start / fps, 3), round(i / fps, 3), kind, number, names.get(number, "") if kind == "item" else ""))
            start = i
    write_key(output_dir / "answer-key.csv", stretches)

    hard = {
        "quick_skip": [numbers[k] for k, it in enumerate(script) if not it.card and it.seconds < 1.0],
        "cut_inside": [numbers[k] for k, it in enumerate(script) if it.cut_at is not None],
        "same_name_as_previous": [numbers[k] for k in range(1, len(script))
                                  if not script[k].card and script[k].name == script[k - 1].name],
        "slow_swipe": [numbers[k] for k, it in enumerate(script) if it.slow_swipe],
        "detour": [numbers[k] for k, it in enumerate(script) if it.drawer_at is not None],
    }
    return FeedSession(path, stretches, round(len(labels) / fps, 3), fps, width, height, hard)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("out", type=Path)
    parser.add_argument("--fps", type=float, default=FPS)
    args = parser.parse_args()
    session = feed_session(args.out, fps=args.fps)
    items = sum(s.kind == "item" for s in session.stretches)
    print(f"{session.video_path} ({session.duration:.1f} s, {items} item rows, {len(session.stretches)} stretches)")
    for s in session.stretches:
        print(f"  {s.start:6.2f} {s.end:6.2f} {s.kind:6} {'' if s.item is None else s.item:>3} {s.name}")


if __name__ == "__main__":
    main()
