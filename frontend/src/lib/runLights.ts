import type { RunSummary } from '../types';

export type RunLight = 'off' | 'done' | 'working' | 'waiting' | 'failed';

/** The kinds of work in an analysis, in order, and the progress each begins at (SCAN_RANGE and EXTRACT_RANGE in
 *  backend/app/services/stable_detection.py). Progress stays where it was when a run fails, its phase does not. */
const RUN_STAGES = [
  { from: 0, work: 'preparing the video' },
  { from: 0.1, work: 'looking for still screens' },
  { from: 0.48, work: 'taking the screenshots' },
  { from: 0.92, work: 'comparing the screens' },
];

/** The lights beside a run that waits, works or went wrong, one for each kind of work, and what they say in words. A
 *  run that is done or was ended has none. */
export function runLights(run: Pick<RunSummary, 'status' | 'progress'>): { label: string; lights: RunLight[] } | null {
  if (run.status === 'completed' || run.status === 'cancelled') return null;
  if (run.status === 'queued') {
    return { label: 'waiting for its turn', lights: RUN_STAGES.map((_, index) => (index === 0 ? 'waiting' : 'off')) };
  }
  const current = RUN_STAGES.filter((stage) => run.progress >= stage.from).length - 1;
  const failed = run.status === 'failed';
  const { work } = RUN_STAGES[current];
  return {
    label: failed ? `failed while ${work}` : work,
    lights: RUN_STAGES.map((_, index) => {
      if (index === current) return failed ? 'failed' : 'working';
      return index < current ? 'done' : 'off';
    }),
  };
}
