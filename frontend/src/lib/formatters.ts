import type { Project, RecordingSummary, RunPhase, RunSummary } from '../types';
import { describeSharing } from './sharedMark';

const phaseLabels: Record<RunPhase, string> = {
  queued: 'queued',
  probing: 'preparing',
  primary_scan: 'scanning scene changes',
  primary_extract: 'extracting candidate screenshots',
  awaiting_fallback: 'awaiting fallback',
  fallback_scan: 'fallback scan',
  fallback_extract: 'fallback extract',
  exporting: 'exporting assets',
  completed: 'completed',
  failed: 'failed',
  cancelled: 'aborted',
};

function formatLowercaseLocaleText(value: string): string {
  return value.toLocaleLowerCase();
}

/** Lower-case an interface error message while preserving the exact case of anything quoted between “ and ”,
 *  such as a user's own typed text or an item name quoted by the server. */
export function lowerOutsideQuotes(value: string): string {
  if (!value.includes('“')) return value.toLocaleLowerCase();
  let result = '';
  let plainStart = 0;
  let depth = 0;
  for (let index = 0; index < value.length; index += 1) {
    const ch = value[index];
    if (ch === '“') {
      if (depth === 0) {
        if (index > plainStart) result += value.slice(plainStart, index).toLocaleLowerCase();
        plainStart = index;
      }
      depth += 1;
    } else if (ch === '”' && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        result += value.slice(plainStart, index + 1);
        plainStart = index + 1;
      }
    }
  }
  if (plainStart < value.length) {
    result += depth === 0 ? value.slice(plainStart).toLocaleLowerCase() : value.slice(plainStart);
  }
  return result;
}

const commonAspectRatios = [
  { height: 9, label: '16:9', width: 16 },
  { height: 16, label: '9:16', width: 9 },
  { height: 3, label: '4:3', width: 4 },
  { height: 4, label: '3:4', width: 3 },
  { height: 2, label: '3:2', width: 3 },
  { height: 3, label: '2:3', width: 2 },
  { height: 1, label: '1:1', width: 1 },
  { height: 9, label: '19.5:9', width: 19.5 },
  { height: 19.5, label: '9:19.5', width: 9 },
  { height: 9, label: '18:9', width: 18 },
  { height: 18, label: '9:18', width: 9 },
  { height: 4, label: '5:4', width: 5 },
  { height: 5, label: '4:5', width: 4 },
];

export function formatPercent(progress: number): string {
  return `${Math.round(progress * 100)}%`;
}

/** A wait the server estimated, in words as rough as it is: "about 20 s", "about 3 min". */
export function formatWait(seconds: number): string {
  if (seconds < 10) return 'a few seconds';
  if (seconds < 50) return `about ${Math.round(seconds / 10) * 10} s`;
  if (seconds < 90) return 'about a minute';
  if (seconds < 3570) return `about ${Math.round(seconds / 60)} min`;
  const hours = Math.round(seconds / 1800) / 2;
  return `about ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/** What an analysis that waits or runs is expected to take, or null when the server cannot say. */
export function formatAnalysisWait(run: Pick<RunSummary, 'status' | 'seconds_to_start' | 'seconds_left'>): string | null {
  if (run.seconds_left == null) return null;
  const ready = `ready in ${formatWait(run.seconds_left)}`;
  if (run.status === 'queued' && run.seconds_to_start != null && run.seconds_to_start >= 10) {
    return `${ready}, starts in ${formatWait(run.seconds_to_start)}`;
  }
  return ready;
}

export function formatPhase(phase: RunPhase): string {
  return phaseLabels[phase] ?? phase;
}

/** When a run finished, stopped or started, written the way the task list writes run times. */
export function formatRunTiming(run: RunSummary): string {
  if (run.status === 'completed' && run.completed_at) {
    return `finished ${formatRunShortTimestamp(run.completed_at)}`;
  }
  if (run.status === 'cancelled' && run.completed_at) {
    return `aborted ${formatRunShortTimestamp(run.completed_at)}`;
  }
  if (run.status === 'failed' && run.completed_at) {
    return `failed ${formatRunShortTimestamp(run.completed_at)}`;
  }
  if (run.started_at) {
    return `started ${formatRunShortTimestamp(run.started_at)}`;
  }
  return `created ${formatRunShortTimestamp(run.created_at)}`;
}

function formatProjectActivity(lastActivityAt: string): string {
  const timestamp = new Date(lastActivityAt).getTime();
  if (Number.isNaN(timestamp)) {
    return lastActivityAt;
  }

  const diffMs = Date.now() - timestamp;
  const hourMs = 60 * 60 * 1000;
  const dayMs = 24 * hourMs;
  const monthMs = 30 * dayMs;

  if (diffMs <= 0) {
    return 'now';
  }
  if (diffMs < hourMs) {
    return '<1h';
  }
  if (diffMs < dayMs) {
    return `${Math.floor(diffMs / hourMs)}h`;
  }
  if (diffMs < monthMs) {
    return `${Math.max(1, Math.floor(diffMs / dayMs))}d`;
  }
  if (diffMs < 6 * monthMs) {
    return `${Math.max(1, Math.floor(diffMs / monthMs))}mo`;
  }
  return new Date(timestamp).toISOString().slice(0, 10);
}

/** When something was last changed, as a phrase: `just now`, `3h ago`, `on 2026-01-02`. */
export function formatChangedAgo(changedAt: string, now = Date.now()): string {
  const timestamp = new Date(changedAt).getTime();
  if (Number.isNaN(timestamp)) return changedAt;
  const minutes = Math.floor((now - timestamp) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const age = formatProjectActivity(changedAt);
  return /^\d{4}-/.test(age) ? `on ${age}` : `${age} ago`;
}

/** Who last changed something and when: `changed 3h ago by Ada`, or without a name where none is known. */
export function formatLastChange(changedAt: string, by?: string | null): string {
  return `changed ${formatChangedAgo(changedAt)}${by ? ` by ${by}` : ''}`;
}

export function formatProjectContents(project: Project): string {
  const videoLabel = `${project.recording_count} ${project.recording_count === 1 ? 'video' : 'videos'}`;
  const runLabel = `${project.run_count} ${project.run_count === 1 ? 'run' : 'runs'}`;
  return `${videoLabel} and ${runLabel}`;
}

export function formatProjectSummary(project: Project): string {
  const parts = [formatProjectContents(project)];
  const shared = describeSharing(project);
  if (shared) parts.push(shared);
  parts.push(formatLastChange(project.modified_at ?? project.last_activity_at, project.modified_by_name));
  return parts.join(', ');
}

/** A run's number as the app shows it, `run #3`; it stays the same when the run is renamed. */
export function formatRunNumber(run: Pick<RunSummary, 'run_number'>, fallback?: number): string {
  return `run #${run.run_number ?? fallback ?? '?'}`;
}

/** What a run is called: the name someone gave it, or else its number. */
export function formatRunTitle(run: Pick<RunSummary, 'name' | 'run_number'>, fallback?: number): string {
  return run.name?.trim() || formatRunNumber(run, fallback);
}

export function formatProjectCounts(project: Project): string {
  const videoLabel = `${project.recording_count} ${project.recording_count === 1 ? 'video' : 'videos'}`;
  const runLabel = `${project.run_count} ${project.run_count === 1 ? 'run' : 'runs'}`;
  return `${videoLabel} • ${runLabel}`;
}

function greatestCommonDivisor(left: number, right: number): number {
  let a = Math.abs(Math.round(left));
  let b = Math.abs(Math.round(right));
  while (b !== 0) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a || 1;
}

export function formatAspectRatio(width: number, height: number): string {
  if (!width || !height) {
    return 'unknown';
  }

  const normalizedRatio = width / height;
  const closestCommonRatio = commonAspectRatios.find(
    (ratio) => Math.abs(normalizedRatio - ratio.width / ratio.height) <= 0.03,
  );
  if (closestCommonRatio) {
    return closestCommonRatio.label;
  }

  const divisor = greatestCommonDivisor(width, height);
  return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
}

export function formatRecordingContextBadge(recording: RecordingSummary): string {
  return `${recording.width}×${recording.height} · ${formatAspectRatio(recording.width, recording.height)}`;
}

export function formatRunShortTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return timestamp;
  }

  const now = new Date();
  const includeYear = date.getFullYear() !== now.getFullYear();
  return formatLowercaseLocaleText(
    date.toLocaleString([], {
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      month: 'short',
      ...(includeYear ? { year: 'numeric' as const } : {}),
    }),
  );
}

export function formatRelativeTime(timestamp: string, nowMs: number): string {
  const parsedTimestamp = new Date(timestamp).getTime();
  if (Number.isNaN(parsedTimestamp)) {
    return timestamp;
  }

  const deltaMs = Math.max(0, nowMs - parsedTimestamp);
  const minuteMs = 60 * 1000;
  const hourMs = 60 * minuteMs;
  const dayMs = 24 * hourMs;

  if (deltaMs < minuteMs) {
    return 'just now';
  }
  if (deltaMs < hourMs) {
    return `${Math.floor(deltaMs / minuteMs)}m ago`;
  }
  if (deltaMs < dayMs) {
    return `${Math.floor(deltaMs / hourMs)}h ago`;
  }
  if (deltaMs < 7 * dayMs) {
    return `${Math.floor(deltaMs / dayMs)}d ago`;
  }
  return formatRunShortTimestamp(timestamp);
}

/** A calendar date (YYYY-MM-DD) as `1 feb 2027`. */
export function formatCalendarDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  if (!year || !month || !day) {
    return isoDate;
  }
  return formatLowercaseLocaleText(
    new Date(year, month - 1, day).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }),
  );
}
