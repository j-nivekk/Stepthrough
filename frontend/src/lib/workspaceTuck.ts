// When the workspace (videos, parameters and tasks) tucks away by itself: only once someone has scrolled past it, down
// into the review of a finished run. Clicking a video or a run never does it.

/** The page must have been still this long (ms): tucking away moves the scroll position, which would fight a scroll. */
export const TUCK_IDLE_MS = 160;
/** At the end of a page too short to scroll past the workspace, it may still hold this share of the window. */
export const TUCK_END_SHARE = 1 / 3;
/** The review starts above this share of the window: below it, something else is looked at, such as the preview. */
export const TUCK_REVIEW_SHARE = 1 / 2;

export interface TuckPosition {
  /** Bottom edge of the workspace and top edge of the review, from the top of the window (px). */
  workspaceBottom: number;
  reviewTop: number;
  windowHeight: number;
  /** The page cannot be scrolled further down. */
  atEnd: boolean;
  /** The workspace was in the window since it was opened: opened from further down, it waits until it was seen. */
  seen: boolean;
}

/** The review has the window and the workspace is all above it (or, at the end of a short page, all but its last part). */
export function scrolledIntoReview({ workspaceBottom, reviewTop, windowHeight, atEnd, seen }: TuckPosition): boolean {
  if (!seen || reviewTop > windowHeight * TUCK_REVIEW_SHARE) return false;
  return workspaceBottom <= (atEnd ? windowHeight * TUCK_END_SHARE : 0);
}
