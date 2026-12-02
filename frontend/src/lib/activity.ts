// Whether someone is using this page, for the usage report (backend/app/usage.py): a click, a key, scrolling, the
// pointer moving, a video playing or an upload going in the last five minutes, while the page is in front. Every
// request says so (X-Stepthrough-Activity), so that what the page asks by itself (the live feed of a shared account,
// checks on a running analysis) does not count as being in the app when nobody is there, all night in a forgotten tab.

export const ACTIVITY_HEADER = 'X-Stepthrough-Activity';
/** How long after the last sign of someone the page still counts as in use: one slot of the usage report. */
export const ACTIVE_MS = 5 * 60_000;

export type Activity = 'active' | 'idle' | 'hidden';

let lastSign = Date.now();

/** Someone did something now (or the page did on their behalf: a video playing, an upload going). */
export function markActive(at: number = Date.now()): void {
  if (at > lastSign) lastSign = at;
}

/** What a request says: in use, in front but unused for a slot, or not in front. */
export function activityAt(now: number, last: number, hidden: boolean): Activity {
  if (hidden) return 'hidden';
  return now - last <= ACTIVE_MS ? 'active' : 'idle';
}

export function currentActivity(): Activity {
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  return activityAt(Date.now(), lastSign, hidden);
}

const SIGNS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;

/** Listen for signs of someone, on the whole page; returns how to stop. Media events do not bubble: caught on the way
 *  down, so that a video playing anywhere counts. */
export function watchActivity(target: Document = document): () => void {
  const sign = () => markActive();
  const shown = () => {
    if (target.visibilityState === 'visible') markActive();
  };
  for (const name of SIGNS) target.addEventListener(name, sign, { capture: true, passive: true });
  target.addEventListener('timeupdate', sign, { capture: true, passive: true });
  target.addEventListener('visibilitychange', shown);
  return () => {
    for (const name of SIGNS) target.removeEventListener(name, sign, { capture: true });
    target.removeEventListener('timeupdate', sign, { capture: true });
    target.removeEventListener('visibilitychange', shown);
  };
}
