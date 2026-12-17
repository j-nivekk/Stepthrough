type Progress = number | null | undefined; // from 0 to 1, nothing yet before the first part has gone

const percentOf = (progress: Progress) => Math.round((progress ?? 0) * 100);

/** The line of a running analysis, for a file on its way in. */
export function UploadBar({ progress }: { progress: Progress }) {
  const percent = percentOf(progress);
  return (
    <span
      aria-label={`uploading, ${percent} percent`}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={percent}
      className="analysis-task-bar"
      role="progressbar"
    >
      <span className="analysis-task-bar-fill" style={{ width: `${percent}%` }} />
    </span>
  );
}

/** What stands beside the line: a file that has arrived still has to be read. */
export function uploadLabel(progress: Progress, arrived = 'processing…'): string {
  const percent = percentOf(progress);
  return percent >= 100 ? arrived : `${percent}%`;
}
