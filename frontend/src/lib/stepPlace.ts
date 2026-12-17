/** The page as it is now: where the window is, and how far it can go. */
export interface PageMeasure {
  /** The scroll position at which the bar over the steps just sticks; above it the run's header would come back. */
  startY: number;
  /** The furthest the page scrolls. */
  endY: number;
}

/** The step to go on from after the steps shown changed, in the order of the run: the step that was on top or the
 *  first one shown after it, or else the last one shown before it. */
export function stepToGoOnFrom<T extends { id: string }>(run: T[], shown: T[], fromId: string): T | null {
  const from = run.findIndex((step) => step.id === fromId);
  const ids = new Set(shown.map((step) => step.id));
  return run.find((step, at) => at >= from && ids.has(step.id)) ?? shown[shown.length - 1] ?? null;
}

/** Where to scroll to, to have a step where the last one was: never back up into the run's header, and not past the
 *  end of the steps while there are enough of them to fill the window. */
export function scrollToGoOn(wantedY: number, { startY, endY }: PageMeasure): number {
  return Math.max(startY, Math.min(wantedY, endY));
}
