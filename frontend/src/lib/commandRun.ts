import type { ConfirmRequest } from '../components/ConfirmDialog';

/** While the bar runs a command, questions are asked in the bar instead of in a dialog over the page. */
export type Asker = (request: ConfirmRequest) => Promise<boolean>;

let activeAsker: Asker | null = null;
let instantFrom = 0;
let instantUntil = 0;

export function setCommandAsker(asker: Asker | null): void {
  activeAsker = asker;
}

export function commandAsker(): Asker | null {
  return activeAsker;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/** A command moves at once: no smooth scrolling and no view transitions for what it does in the next moment. */
export function moveAtOnce(ms = 600): void {
  if (ms <= 0) {
    instantFrom = 0;
    instantUntil = 0;
    return;
  }
  const now = Date.now();
  const stillActive = now >= instantFrom && now < instantUntil;
  instantFrom = now;
  instantUntil = stillActive ? Math.max(instantUntil, now + ms) : now + ms;
}

export function movesAtOnce(): boolean {
  if (prefersReducedMotion()) return true;
  const now = Date.now();
  return now >= instantFrom && now < instantUntil;
}

export function scrollMotion(): ScrollBehavior {
  return movesAtOnce() ? 'instant' : 'smooth';
}
