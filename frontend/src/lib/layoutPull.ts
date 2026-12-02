// Overscroll-at-top physics for sliding the top layout switcher from "review" into "workspace".
//
// In review mode, scrolling up past the top of the page moves the white switcher thumb toward "workspace" with
// progressive friction up to a detent (PRE_SNAP_MAX). It switches only for a deliberate pull: far enough
// (PULL_THRESHOLD), long enough (MIN_PULL_MS), and steady (what is built up leaks away between scattered ticks, and
// coasting inertia counts for little). Stopping early lets the thumb spring back to review. A settle guard keeps a
// fast upward fling from deep in the page from opening workspace through leftover trackpad inertia.

/** Normalized upward wheel travel (px) required to break past the detent into workspace: about ten wheel notches. */
export const PULL_THRESHOLD = 520;
/** Cap on one wheel event, so each notched wheel tick or trackpad pulse moves with weight but none jumps ahead. */
export const PULL_EVENT_MAX = 52;
/** A pull must go on this long before it can switch: a quick burst never does. */
export const MIN_PULL_MS = 300;
/** Gaps between ticks up to this long keep what was pulled; longer ones let it leak away... */
export const LEAK_GRACE_MS = 80;
/** ...halving every this many ms beyond the grace, so scattered extra notches after reaching the top fade out. */
export const LEAK_HALF_MS = 200;
/** Upward deltas that keep getting smaller for this many ticks are coasting inertia, not a hand... */
export const COAST_AFTER = 3;
/** ...and count for this share of their travel. */
export const COAST_SHARE = 0.25;
/** Maximum visual travel (0..1) before breaking past the detent, so the thumb never looks seated before snapping. */
export const PRE_SNAP_MAX = 0.74;
/** Quiet gap (ms) after hitting y=0 before residual fling inertia is considered finished. */
export const SETTLE_IDLE_MS = 280;
/** Quiet gap (ms) after the last upward pull tick before the thumb springs back to review. */
export const RELEASE_IDLE_MS = 220;
/** Upward delta jump (px) that signals a deliberate fresh push while settling, disarming the fling guard early. */
export const MOMENTUM_SPIKE_PX = 18;

export interface PullState {
  pull: number;
  lastScrollY: number;
  settling: boolean;
  lastEventAt: number;
  lastUpwardDelta: number;
  /** When the current pull began (0: none). */
  startedAt: number;
  /** Ticks in a row whose upward delta was smaller than the one before, and the last one's size before capping. */
  decaying: number;
  lastRawDelta: number;
}

export interface PullStepResult {
  state: PullState;
  /** Friction-curved visual travel (0..PRE_SNAP_MAX) from review toward workspace. */
  visual: number;
  /** True the instant the pull crosses PULL_THRESHOLD and should snap to workspace. */
  triggered: boolean;
  /** True when the wheel event was absorbed by the pull (caller may preventDefault). */
  consume: boolean;
}

export function createPullState(scrollY = 0): PullState {
  return {
    pull: 0,
    lastScrollY: scrollY,
    settling: false,
    lastEventAt: 0,
    lastUpwardDelta: 0,
    startedAt: 0,
    decaying: 0,
    lastRawDelta: 0,
  };
}

/** A WheelEvent's upward deltaY in pixels (lines and pages converted), before any cap. */
export function rawUpwardDelta(deltaY: number, deltaMode: number): number {
  if (deltaY >= 0) return 0;
  const scale = deltaMode === 1 ? 28 : deltaMode === 2 ? 240 : 1;
  return -deltaY * scale;
}

/** Convert a WheelEvent's deltaY into pixels, clamping one event so the slider always moves visibly. */
export function normalizeUpwardDelta(deltaY: number, deltaMode: number): number {
  return Math.min(PULL_EVENT_MAX, rawUpwardDelta(deltaY, deltaMode));
}

/** Rubber-band friction curve: weighted from the start, heavier near the detent, capped at PRE_SNAP_MAX. */
export function pullVisualProgress(pull: number, threshold = PULL_THRESHOLD): number {
  if (pull <= 0 || threshold <= 0) return 0;
  const raw = Math.min(1, pull / threshold);
  return PRE_SNAP_MAX * (1 - Math.pow(1 - raw, 1.35));
}

/** What is left of a pull after a gap between ticks: all of it within the grace, then halving. */
export function leakedPull(pull: number, gapMs: number): number {
  if (pull <= 0 || gapMs <= LEAK_GRACE_MS) return pull;
  return pull * Math.pow(0.5, (gapMs - LEAK_GRACE_MS) / LEAK_HALF_MS);
}

/** Update state when the window scrolls; reaching y=0 from below arms the fling-inertia guard. */
export function onScrollPosition(state: PullState, scrollY: number, nowMs: number): PullState {
  const atTop = scrollY <= 1;
  const wasBelow = state.lastScrollY > 1;
  if (!atTop) {
    return { ...createPullState(scrollY), lastEventAt: nowMs };
  }
  if (wasBelow) {
    return { ...createPullState(scrollY), settling: true, lastEventAt: nowMs };
  }
  return { ...state, lastScrollY: scrollY };
}

/** Feed a vertical wheel event while at the top of the page in review mode. */
export function onWheelPull(
  state: PullState,
  event: { deltaY: number; deltaMode: number; scrollY: number; nowMs: number },
): PullStepResult {
  const { deltaY, deltaMode, scrollY, nowMs } = event;

  // Not at the top of the page: never interfere with normal scrolling.
  if (scrollY > 1) {
    const next = onScrollPosition(state, scrollY, nowMs);
    return { state: next, visual: 0, triggered: false, consume: false };
  }

  // If a wheel event arrives at y=0 before the matching scroll event fired,
  // arm the fling-inertia guard unless the user has already paused since scrolling.
  const current =
    state.lastScrollY > 1 && (state.lastEventAt === 0 || nowMs - state.lastEventAt < SETTLE_IDLE_MS)
      ? onScrollPosition(state, scrollY, nowMs)
      : state.lastScrollY > 1
        ? { ...state, lastScrollY: scrollY }
        : state;

  // Scrolling down immediately releases any partial pull and scrolls normally.
  if (deltaY > 0) {
    return {
      state: { ...current, pull: 0, settling: false, lastEventAt: nowMs, lastUpwardDelta: 0, startedAt: 0, decaying: 0, lastRawDelta: 0 },
      visual: 0,
      triggered: false,
      consume: false,
    };
  }

  const upward = normalizeUpwardDelta(deltaY, deltaMode);
  if (upward <= 0) {
    return { state: current, visual: pullVisualProgress(current.pull), triggered: false, consume: false };
  }

  // Guard against residual trackpad momentum right after arriving at y=0 from below.
  if (current.settling) {
    const quietGap = nowMs - current.lastEventAt >= SETTLE_IDLE_MS;
    const deliberatePush = current.lastUpwardDelta > 0 && upward > current.lastUpwardDelta + MOMENTUM_SPIKE_PX;
    if (!quietGap && !deliberatePush) {
      return {
        state: { ...current, lastEventAt: nowMs, lastUpwardDelta: upward },
        visual: 0,
        triggered: false,
        consume: false,
      };
    }
  }

  // What is left of the pull so far, after the gap since the last tick; a pull that leaked away starts again.
  const kept = current.lastEventAt > 0 ? leakedPull(current.pull, nowMs - current.lastEventAt) : current.pull;
  const fresh = kept < 1;
  // Deltas that keep shrinking are inertia coasting on, not a hand pulling: they count for little. Told from the
  // deltas before the cap, which a hard flick stays above for a while.
  const raw = rawUpwardDelta(deltaY, deltaMode);
  const decaying = !fresh && current.lastRawDelta > 0 && raw < current.lastRawDelta ? current.decaying + 1 : 0;
  const coasting = decaying >= COAST_AFTER;
  const travel = coasting ? upward * COAST_SHARE : upward;
  const startedAt = fresh ? nowMs : current.startedAt;
  const nextPull = (fresh ? 0 : kept) + travel;

  // only a hand switches: never a coasting tick, however far the pull has come
  if (nextPull >= PULL_THRESHOLD && nowMs - startedAt >= MIN_PULL_MS && !coasting) {
    return {
      state: { ...createPullState(scrollY), lastEventAt: nowMs },
      visual: 1,
      triggered: true,
      consume: true,
    };
  }

  // Far enough but too soon, or coasting: held at the detent until a hand has pulled long enough.
  const held = Math.min(nextPull, PULL_THRESHOLD - 1);
  return {
    state: {
      pull: held,
      lastScrollY: scrollY,
      settling: false,
      lastEventAt: nowMs,
      lastUpwardDelta: upward,
      startedAt,
      decaying,
      lastRawDelta: raw,
    },
    visual: pullVisualProgress(held),
    triggered: false,
    consume: true,
  };
}

/** Spring back to 0 when the user stops pulling before crossing the threshold. */
export function onPullRelease(state: PullState): PullState {
  return { ...state, pull: 0, lastUpwardDelta: 0, startedAt: 0, decaying: 0, lastRawDelta: 0 };
}
